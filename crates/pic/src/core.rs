//! The device: data memory, instruction execution, interrupts, sleep and
//! watchdog, and the run loop. Peripherals are in [`crate::periph`], pins
//! in [`crate::io`].
//!
//! Time: `cycle` counts instruction cycles (4 oscillator periods) since
//! reset. An instruction starting in cycle c that takes k cycles occupies
//! c..c+k-1; peripherals advance cycle by cycle after it. Pin events carry
//! oscillator periods (Tosc) for sub-cycle PWM and serial edges.

use crate::device::{Device, Field};
use crate::devices::DeviceData;
use crate::io::Drive;
use crate::periph::Periph;
use std::sync::Arc;

pub(crate) const INDF: u16 = 0x00;
pub(crate) const TMR0: u16 = 0x01;
pub(crate) const PCL: u16 = 0x02;
pub(crate) const STATUS: u16 = 0x03;
pub(crate) const FSR: u16 = 0x04;
pub(crate) const PCLATH: u16 = 0x0A;
pub(crate) const INTCON: u16 = 0x0B;
pub(crate) const OPTION: u16 = 0x81;

const C: u8 = 0x01;
const DC: u8 = 0x02;
const Z: u8 = 0x04;
const PD: u8 = 0x08;
const TO: u8 = 0x10;

/// Timing and model parameters.
#[derive(Clone, Debug)]
pub struct Params {
    /// Watchdog period without prescaler (s).
    pub wdt_period: f64,
    /// Data EEPROM write time (s).
    pub eeprom_write: f64,
    /// ADC internal RC clock period (s).
    pub adc_frc: f64,
}

impl Default for Params {
    fn default() -> Self {
        // Datasheet typical values: WDT 18 ms, EEPROM write 4 ms, FRC 4 µs.
        Self {
            wdt_period: 18e-3,
            eeprom_write: 4e-3,
            adc_frc: 4e-6,
        }
    }
}

/// Why a run stopped with an error.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SimError {
    /// PC outside program memory (cannot happen: PC wraps) or a bad image.
    Other(String),
}

impl std::fmt::Display for SimError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SimError::Other(s) => f.write_str(s),
        }
    }
}

/// A change of what a pin drives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PinEvent {
    /// Time in oscillator periods since reset.
    pub time: u64,
    /// Pin index (see [`Device::pins`]).
    pub pin: usize,
    /// What it drives.
    pub drive: Drive,
}

/// Fixed fields the core and peripherals use (resolved once per device).
#[derive(Clone, Debug, Default)]
pub(crate) struct Fields {
    /// (flag, enable, gated by PEIE) for every interrupt source outside INTCON<2:0>.
    pub irqs: Vec<(Field, Field, bool)>,
    /// Software watchdog enable (WDTCON), on parts that have it.
    pub swdten: Option<Field>,
}

/// A PIC midrange microcontroller.
#[derive(Clone, Debug)]
pub struct Pic {
    pub(crate) device: Arc<Device>,
    /// Model parameters (set before running).
    pub params: Params,
    /// Oscillator frequency (Hz).
    pub fosc: f64,
    prog: Arc<[u16]>,
    pub(crate) config: u16,
    /// Data EEPROM.
    pub eeprom: Vec<u8>,
    /// Data memory by canonical address (mirrors folded).
    pub(crate) ram: Vec<u8>,
    pub(crate) map: &'static [u16],
    /// Write, clear-only and set-only masks by canonical address.
    pub(crate) masks: Vec<(u8, u8, u8)>,
    pub(crate) w: u8,
    pc: u16,
    stack: [u16; 8],
    sp: usize,
    pub(crate) cycle: u64,
    sleeping: bool,
    pc_written: bool,
    /// Cycle in which a pending enabled interrupt is recognized.
    irq_at: Option<u64>,
    wdt: u64,
    pub(crate) fields: Fields,
    pub(crate) periph: Periph,
    /// Pin events since the last [`Pic::take_events`].
    pub(crate) events: Vec<PinEvent>,
    /// Warnings (cycle, message), each message once.
    pub warnings: Vec<(u64, String)>,
    /// Instructions executed.
    pub instructions: u64,
    /// Return from [`Pic::run`] after an ADC sample (see [`Pic::take_sample_stop`]).
    pub stop_on_sample: bool,
    pub(crate) sample_hit: bool,
}

/// Program words, configuration word and EEPROM bytes of an INHX32 image.
pub type Image = (Vec<(u16, u16)>, Option<u16>, Vec<(u16, u8)>);

/// The configuration words at 0x2007 and 0x2008 of an Intel HEX image, if
/// it has them (CONFIG2 only exists on some devices, e.g. the PIC16F887).
pub fn config_words(text: &str) -> Result<[Option<u16>; 2], String> {
    let mut out = [None; 2];
    for (addr, data) in ihex::parse(text).map_err(|e| e.to_string())? {
        for (i, &b) in data.iter().enumerate() {
            let a = addr + i as u32;
            if let Some(w) = (a / 2)
                .checked_sub(0x2007)
                .and_then(|k| out.get_mut(k as usize))
            {
                let w = w.get_or_insert(0);
                *w |= u16::from(b) << (8 * (a & 1));
            }
        }
    }
    Ok(out.map(|w| w.map(|w| w & 0x3FFF)))
}

/// Parse an Intel HEX image (byte address = 2 × word address; config at
/// 0x2007, data EEPROM at 0x2100).
pub fn parse_hex(text: &str) -> Result<Image, String> {
    let mut bytes = std::collections::BTreeMap::new();
    for (addr, data) in ihex::parse(text).map_err(|e| e.to_string())? {
        bytes.extend(data.into_iter().zip(0..).map(|(b, i)| (addr + i, b)));
    }
    let mut words = std::collections::BTreeMap::new();
    for (&a, &v) in &bytes {
        let e: &mut u16 = words.entry(a / 2).or_insert(0);
        *e |= u16::from(v) << (8 * (a & 1));
    }
    let config = words.get(&0x2007).map(|w| w & 0x3FFF);
    let ee = words
        .iter()
        .filter(|(&a, _)| (0x2100..0x2200).contains(&a))
        .map(|(&a, &w)| ((a - 0x2100) as u16, w as u8))
        .collect();
    let prog = words
        .into_iter()
        .filter(|(a, _)| *a < 0x2000)
        .map(|(a, w)| (a as u16, w & 0x3FFF))
        .collect();
    Ok((prog, config, ee))
}

impl Pic {
    /// A device running `image` with oscillator `fosc` (Hz).
    pub fn new(data: &'static DeviceData, image: &Image, fosc: f64) -> Self {
        let device = Arc::new(Device::new(data));
        let n = usize::from(data.code_words);
        let mut prog = vec![0x3FFFu16; n];
        for &(a, w) in &image.0 {
            if usize::from(a) < n {
                prog[usize::from(a)] = w;
            }
        }
        // Factory oscillator calibration (RETLW at the last word) when the image has none.
        if device.sfr("OSCCAL").is_some() && !image.0.iter().any(|&(a, _)| usize::from(a) == n - 1)
        {
            prog[n - 1] = 0x3480;
        }
        let mut eeprom = vec![0xFFu8; usize::from(data.eeprom)];
        for &(a, v) in &image.2 {
            if let Some(e) = eeprom.get_mut(usize::from(a)) {
                *e = v;
            }
        }
        let mut masks = vec![(0xFF, 0, 0); data.map.len()];
        for s in data.sfrs {
            masks[usize::from(s.0)] = (s.2, s.3, s.4);
        }
        let mut pic = Self {
            params: Params::default(),
            fosc,
            prog: prog.into(),
            config: image.1.unwrap_or(0x3FFF),
            eeprom,
            ram: vec![0; data.map.len()],
            map: data.map,
            masks,
            w: 0,
            pc: 0,
            stack: [0; 8],
            sp: 0,
            cycle: 0,
            sleeping: false,
            pc_written: false,
            irq_at: None,
            wdt: 0,
            fields: Fields::default(),
            periph: Periph::new(&device, data.map.len()),
            events: Vec::new(),
            warnings: Vec::new(),
            instructions: 0,
            stop_on_sample: false,
            sample_hit: false,
            device,
        };
        pic.fields = pic.resolve_fields();
        pic.power_on();
        pic
    }

    fn resolve_fields(&self) -> Fields {
        let d = &self.device;
        let mut irqs = Vec::new();
        for &(name, addr, bit, width) in d.data.fields {
            if width != 1 || addr == INTCON || !name.ends_with("IF") {
                continue;
            }
            let en = format!("{}IE", &name[..name.len() - 2]);
            if let Some(e) = d.field(&[&en]) {
                irqs.push((Field { addr, bit, width }, e, e.addr != INTCON));
            }
        }
        Fields {
            irqs,
            swdten: d.field(&["SWDTEN"]),
        }
    }

    /// The device.
    pub fn device(&self) -> &Device {
        &self.device
    }

    /// Current instruction cycle.
    pub fn cycle(&self) -> u64 {
        self.cycle
    }

    /// Program counter.
    pub fn pc(&self) -> u16 {
        self.pc
    }

    /// W register.
    pub fn w(&self) -> u8 {
        self.w
    }

    /// Data memory at `addr` (any bank address; unimplemented reads 0).
    pub fn peek(&self, addr: u16) -> u8 {
        match self.map.get(usize::from(addr)) {
            Some(&c) if c != 0xFFFF => match self.device.ports.iter().position(|p| p.port == c) {
                Some(k) => self.read_port(k),
                None => self.ram[usize::from(c)],
            },
            _ => 0,
        }
    }

    /// Instruction cycle frequency (Hz).
    pub fn fcy(&self) -> f64 {
        self.fosc / 4.0
    }

    /// Pin events since the last call.
    pub fn take_events(&mut self) -> Vec<PinEvent> {
        std::mem::take(&mut self.events)
    }

    pub(crate) fn warn(&mut self, msg: String) {
        if !self.warnings.iter().any(|w| w.1 == msg) {
            self.warnings.push((self.cycle, msg));
        }
    }

    /// Power-on reset.
    pub fn power_on(&mut self) {
        for s in self.device.data.sfrs {
            self.ram[usize::from(s.0)] = s.5;
        }
        self.reset_common();
    }

    /// Reset (MCLR or watchdog): SFRs to their MCLR values except unchanged bits.
    pub fn reset(&mut self, watchdog: bool) {
        for s in self.device.data.sfrs {
            let r = &mut self.ram[usize::from(s.0)];
            *r = (*r & s.7) | (s.6 & !s.7);
        }
        if watchdog {
            self.ram[usize::from(STATUS)] &= !TO;
        }
        self.reset_common();
    }

    fn reset_common(&mut self) {
        self.pc = 0;
        self.sp = 0;
        self.sleeping = false;
        self.wdt = 0;
        self.periph.reset();
        self.update_pins();
    }

    // ------------------------------------------------------------ memory

    fn canon(&self, a: u16) -> Option<u16> {
        match self.map.get(usize::from(a)) {
            Some(&c) if c != 0xFFFF => Some(c),
            _ => None,
        }
    }

    /// Data address of file operand `f` in the current bank (INDF resolved).
    fn addr(&self, f: u8) -> u16 {
        let st = self.ram[usize::from(STATUS)];
        if f == 0 {
            u16::from(st >> 7 & 1) << 8 | u16::from(self.ram[usize::from(FSR)])
        } else {
            u16::from(st >> 5 & 3) << 7 | u16::from(f)
        }
    }

    pub(crate) fn read(&mut self, a: u16) -> u8 {
        let Some(c) = self.canon(a) else { return 0 };
        if c == INDF {
            return 0;
        }
        if self.periph.is_hooked(c) {
            return self.read_hook(c);
        }
        self.ram[usize::from(c)]
    }

    pub(crate) fn write(&mut self, a: u16, v: u8) {
        let Some(c) = self.canon(a) else { return };
        if c == INDF {
            return;
        }
        let i = usize::from(c);
        let old = self.ram[i];
        let (wm, cm, sm) = self.masks[i];
        let new = (old & !(wm | cm | sm)) | (v & wm) | (old & v & cm) | ((old | v) & sm);
        match c {
            PCL => {
                self.ram[i] = v;
                self.pc = u16::from(self.ram[usize::from(PCLATH)] & 0x1F) << 8 | u16::from(v);
                self.pc_written = true;
            }
            _ if self.periph.is_hooked(c) => self.write_hook(c, old, new, v),
            _ => self.ram[i] = new,
        }
    }

    // ------------------------------------------------------------ execution

    fn push(&mut self, v: u16) {
        self.stack[self.sp] = v;
        self.sp = (self.sp + 1) & 7;
    }

    fn pop(&mut self) -> u16 {
        self.sp = (self.sp + 7) & 7;
        self.stack[self.sp]
    }

    fn set_flags(&mut self, mask: u8, v: u8) {
        let s = &mut self.ram[usize::from(STATUS)];
        *s = (*s & !mask) | (v & mask);
    }

    fn zero_flag(v: u8) -> u8 {
        if v == 0 {
            Z
        } else {
            0
        }
    }

    /// Store `v` to W (d = 0) or f; `flags`/`fv`: STATUS bits set by the
    /// instruction (they win over a write of STATUS itself).
    fn store(&mut self, d: bool, a: u16, v: u8, flags: u8, fv: u8) {
        if d {
            self.write(a, v);
        } else {
            self.w = v;
        }
        self.set_flags(flags, fv);
    }

    fn add(&mut self, a: u8, b: u8, carry: u8) -> (u8, u8) {
        let r = u16::from(a) + u16::from(b) + u16::from(carry);
        let dc = if (a & 0xF) + (b & 0xF) + carry > 0xF {
            DC
        } else {
            0
        };
        let v = r as u8;
        (v, Self::zero_flag(v) | dc | if r > 0xFF { C } else { 0 })
    }

    /// Execute one instruction; returns its cycles.
    fn execute(&mut self) -> u64 {
        let op = self.prog[usize::from(self.pc) % self.prog.len()];
        let pc = self.pc;
        self.pc = (pc + 1) & 0x1FFF;
        // PCL reads as the address of the next instruction (computed gotos).
        self.ram[usize::from(PCL)] = self.pc as u8;
        self.pc_written = false;
        self.instructions += 1;
        let file = (op & 0x7F) as u8;
        let to_file = op & 0x80 != 0;
        let address = self.addr(file);
        let literal = op as u8;
        let mut cycles = 1;
        match op >> 12 {
            0 => {
                let sub = op >> 8 & 0xF;
                match sub {
                    0 => match op {
                        0x0008 => {
                            self.pc = self.pop();
                            cycles = 2;
                        }
                        0x0009 => {
                            self.pc = self.pop();
                            self.ram[usize::from(INTCON)] |= 0x80;
                            cycles = 2;
                        }
                        0x0062 => {
                            let w_before = self.w;
                            self.write(OPTION, w_before);
                        }
                        0x0063 => self.sleep(),
                        0x0064 => {
                            self.clear_wdt();
                            self.set_flags(TO | PD, TO | PD);
                        }
                        0x0065..=0x0067 => {
                            let port = op & 7;
                            let w_before = self.w;
                            self.write(port | 0x80, w_before);
                        }
                        _ if op & 0x80 != 0 => {
                            let w_before = self.w;
                            self.write(address, w_before);
                        }
                        _ => {}
                    },
                    1 => {
                        if to_file {
                            self.write(address, 0);
                        } else {
                            self.w = 0;
                        }
                        self.set_flags(Z, Z);
                    }
                    _ => {
                        let value = self.read(address);
                        let w_before = self.w;
                        let c = self.ram[usize::from(STATUS)] & C;
                        match sub {
                            0x2 => {
                                let (result, flags) = self.add(value, !w_before, 1);
                                self.store(to_file, address, result, Z | DC | C, flags);
                            }
                            0x3 => self.store(
                                to_file,
                                address,
                                value.wrapping_sub(1),
                                Z,
                                Self::zero_flag(value.wrapping_sub(1)),
                            ),
                            0x4 => self.store(
                                to_file,
                                address,
                                value | w_before,
                                Z,
                                Self::zero_flag(value | w_before),
                            ),
                            0x5 => self.store(
                                to_file,
                                address,
                                value & w_before,
                                Z,
                                Self::zero_flag(value & w_before),
                            ),
                            0x6 => self.store(
                                to_file,
                                address,
                                value ^ w_before,
                                Z,
                                Self::zero_flag(value ^ w_before),
                            ),
                            0x7 => {
                                let (result, flags) = self.add(value, w_before, 0);
                                self.store(to_file, address, result, Z | DC | C, flags);
                            }
                            0x8 => self.store(to_file, address, value, Z, Self::zero_flag(value)),
                            0x9 => self.store(to_file, address, !value, Z, Self::zero_flag(!value)),
                            0xA => self.store(
                                to_file,
                                address,
                                value.wrapping_add(1),
                                Z,
                                Self::zero_flag(value.wrapping_add(1)),
                            ),
                            0xB | 0xF => {
                                let result = if sub == 0xB {
                                    value.wrapping_sub(1)
                                } else {
                                    value.wrapping_add(1)
                                };
                                self.store(to_file, address, result, 0, 0);
                                if result == 0 {
                                    self.pc = (self.pc + 1) & 0x1FFF;
                                    cycles = 2;
                                }
                            }
                            0xC => self.store(to_file, address, value >> 1 | c << 7, C, value & 1),
                            0xD => self.store(to_file, address, value << 1 | c, C, value >> 7),
                            _ => self.store(to_file, address, value.rotate_left(4), 0, 0),
                        }
                    }
                }
            }
            1 => {
                let bit = 1u8 << (op >> 7 & 7);
                match op >> 10 & 3 {
                    0 => {
                        let value = self.read(address);
                        self.write(address, value & !bit);
                    }
                    1 => {
                        let value = self.read(address);
                        self.write(address, value | bit);
                    }
                    s => {
                        let set = self.read(address) & bit != 0;
                        if set == (s == 3) {
                            self.pc = (self.pc + 1) & 0x1FFF;
                            cycles = 2;
                        }
                    }
                }
            }
            2 => {
                if op & 0x800 == 0 {
                    self.push(self.pc);
                }
                self.pc = u16::from(self.ram[usize::from(PCLATH)] & 0x18) << 8 | (op & 0x7FF);
                cycles = 2;
            }
            _ => {
                let w_before = self.w;
                match op >> 8 & 0xF {
                    0..=3 => self.w = literal,
                    4..=7 => {
                        self.w = literal;
                        self.pc = self.pop();
                        cycles = 2;
                    }
                    8 => {
                        self.w = w_before | literal;
                        self.set_flags(Z, Self::zero_flag(self.w));
                    }
                    9 => {
                        self.w = w_before & literal;
                        self.set_flags(Z, Self::zero_flag(self.w));
                    }
                    0xA => {
                        self.w = w_before ^ literal;
                        self.set_flags(Z, Self::zero_flag(self.w));
                    }
                    0xC | 0xD => {
                        let (result, flags) = self.add(literal, !w_before, 1);
                        self.w = result;
                        self.set_flags(Z | DC | C, flags);
                    }
                    0xE | 0xF => {
                        let (result, flags) = self.add(literal, w_before, 0);
                        self.w = result;
                        self.set_flags(Z | DC | C, flags);
                    }
                    _ => {}
                }
            }
        }
        if self.pc_written {
            cycles = 2;
        }
        self.ram[usize::from(PCL)] = self.pc as u8;
        cycles
    }

    fn sleep(&mut self) {
        self.clear_wdt();
        self.set_flags(TO | PD, TO);
        self.sleeping = true;
    }

    pub(crate) fn clear_wdt(&mut self) {
        self.wdt = 0;
        let opt = self.ram[usize::from(OPTION)];
        self.periph.clear_wdt_prescaler(opt);
    }

    fn wdt_enabled(&self) -> bool {
        let swdt = self
            .fields
            .swdten
            .is_some_and(|f| self.ram[usize::from(f.addr)] >> f.bit & 1 == 1);
        self.config >> self.device.data.wdte_bit & 1 == 1 || swdt
    }

    /// Watchdog period in cycles (with the prescaler when assigned to it).
    fn wdt_cycles(&self) -> u64 {
        let opt = self.ram[usize::from(OPTION)];
        let ps = if opt & 0x08 != 0 {
            1u64 << (opt & 7)
        } else {
            1
        };
        (self.params.wdt_period * self.fcy()).round().max(1.0) as u64 * ps
    }

    // ------------------------------------------------------------ interrupts

    /// An enabled interrupt is pending (GIE not considered).
    fn pending(&self) -> bool {
        let ic = self.ram[usize::from(INTCON)];
        if ic >> 3 & ic & 7 != 0 {
            return true;
        }
        let peie = ic & 0x40 != 0;
        self.fields.irqs.iter().any(|(fl, en, gated)| {
            (!gated || peie)
                && self.ram[usize::from(fl.addr)] >> fl.bit & 1 == 1
                && self.ram[usize::from(en.addr)] >> en.bit & 1 == 1
        })
    }

    // ------------------------------------------------------------ run loop

    /// Run until the first instruction boundary at or after cycle `until`.
    pub fn run(&mut self, until: u64) -> Result<u64, SimError> {
        self.run_steps(until, None, usize::MAX)
    }

    /// As [`Pic::run`], logging (start cycle, PC) of every instruction into
    /// `steps` and stopping after `max` of them.
    pub fn run_steps(
        &mut self,
        until: u64,
        mut steps: Option<&mut Vec<(u64, u16)>>,
        max: usize,
    ) -> Result<u64, SimError> {
        let full = |s: &Option<&mut Vec<(u64, u16)>>| s.as_ref().is_some_and(|v| v.len() >= max);
        while self.cycle < until && !full(&steps) {
            if self.sleeping {
                // Asleep: time passes until a wake-up source.
                self.tick(1);
                if self.pending() {
                    self.sleeping = false;
                    // The instruction after SLEEP executes first (pre-fetched).
                } else {
                    if self.sleeping && self.sleep_idle() {
                        self.skip_idle_sleep(until);
                    }
                    continue;
                }
            }
            let start = self.cycle;
            if let Some(s) = steps.as_deref_mut() {
                s.push((self.cycle, self.pc));
            }
            let n = self.execute();
            self.tick(n);
            // Interrupt entry, as the MPLAB simulator does it: recognized in
            // cycle R (the cycle after the flag is set with GIE on), the
            // vector is fetched in R+3. Recognized in the second cycle of a
            // two-cycle instruction, the already fetched next instruction
            // still executes, followed by one empty cycle.
            if let Some(r) = self.irq_at.filter(|&r| r < start + n) {
                if n == 2 && r == start + 1 {
                    if let Some(s) = steps.as_deref_mut() {
                        s.push((self.cycle, self.pc));
                    }
                    let m = self.execute();
                    self.tick(m + 1);
                } else if r + 3 > self.cycle {
                    self.tick(r + 3 - self.cycle);
                }
                let pc = self.pc;
                self.push(pc);
                self.ram[usize::from(INTCON)] &= !0x80;
                self.pc = 0x0004;
                self.ram[usize::from(PCL)] = 4;
                self.irq_at = None;
            }
            if self.sample_hit {
                break;
            }
        }
        Ok(self.cycle)
    }

    /// Asleep with nothing in flight: inputs only change between runs, so
    /// after one sleeping cycle every edge detector is settled and no cycle
    /// changes state until the watchdog times out. Jump to the cycle before
    /// that (or to `until`); `tick` runs the timeout itself.
    fn skip_idle_sleep(&mut self, until: u64) {
        let mut k = until.saturating_sub(self.cycle);
        if self.wdt_enabled() {
            k = k.min(self.wdt_cycles().saturating_sub(self.wdt + 1));
            self.wdt += k;
        }
        self.cycle += k;
    }

    /// Advance peripherals and the watchdog by `n` cycles.
    fn tick(&mut self, n: u64) {
        for _ in 0..n {
            self.periph_cycle(self.sleeping);
            if self.ram[usize::from(INTCON)] & 0x80 != 0 && self.pending() {
                self.irq_at.get_or_insert(self.cycle + 1);
            } else {
                self.irq_at = None;
            }
            self.cycle += 1;
            if self.wdt_enabled() {
                self.wdt += 1;
                if self.wdt >= self.wdt_cycles() {
                    self.wdt = 0;
                    if self.sleeping {
                        self.sleeping = false;
                        self.set_flags(TO | PD, 0);
                    } else {
                        self.warn("watchdog reset".into());
                        self.reset(true);
                    }
                }
            }
        }
    }

    /// The run stopped after an ADC sample; clears the flag.
    pub fn take_sample_stop(&mut self) -> bool {
        std::mem::take(&mut self.sample_hit)
    }

    /// Program word at `addr`.
    pub fn prog_word(&self, addr: u16) -> u16 {
        self.prog[usize::from(addr) % self.prog.len()]
    }

    /// What every pin drives now.
    pub fn drives(&self) -> &[Drive] {
        &self.periph.drives
    }

    /// Supply voltage (ADC reference when VDD is selected).
    pub fn set_vdd(&mut self, vdd: f64) {
        self.periph.vdd = vdd;
    }
}

#[cfg(test)]
mod tests {
    use super::parse_hex;

    #[test]
    fn malformed_hex_is_an_error() {
        for bad in [
            ":0é0000000",
            ":00000004FC",
            ":00000002FE",
            ":0200000001FD",
            ":00000001FE",
            ":00000001F",
        ] {
            assert!(parse_hex(bad).is_err(), "{bad}");
        }
    }
}
