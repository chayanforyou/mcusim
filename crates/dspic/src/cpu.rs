//! The device: memory, instruction execution, interrupts and traps, and the
//! run loop. Peripherals are in [`crate::periph`].
//!
//! Time: cycle n is the n-th Tcy since reset. An instruction that starts at
//! cycle c and takes k cycles occupies c..c+k-1; SFR writes it makes are
//! stamped c. A peripheral event "in cycle t" is applied at the first
//! instruction boundary after t.

use crate::decode::{decode_at, Form, Ins, Mode, Op};
use crate::device::Device;
use crate::hex::Words;
use crate::periph::{Adc, Nvm, Pwm, EE_BASE, EE_WORDS};
use crate::timers::{OutputCompare, Timer};
use crate::trace::{Kind, Record};
use std::sync::Arc;

/// Never.
pub(crate) const INF: u64 = u64::MAX;

// Word indices (byte address / 2) of registers the core uses directly.
pub(crate) const SPLIM: usize = 0x10;
pub(crate) const TBLPAG: usize = 0x19;
pub(crate) const PSVPAG: usize = 0x1A;
pub(crate) const RCOUNT: usize = 0x1B;
pub(crate) const SR: usize = 0x21;
pub(crate) const CORCON: usize = 0x22;
pub(crate) const DISICNT: usize = 0x29;
pub(crate) const INTCON1: usize = 0x40;
pub(crate) const INTCON2: usize = 0x41;
pub(crate) const IFS0: usize = 0x42;
pub(crate) const IFS2: usize = 0x44;
pub(crate) const IEC2: usize = 0x48;
pub(crate) const IEC0: usize = 0x46;
pub(crate) const IPC0: usize = 0x4A;

/// Timing parameters (defaults match the MPLAB X simulator where it was
/// measured; see the README of the original Python simulator).
#[derive(Clone, Debug)]
pub struct Params {
    /// Cycles from the accepting boundary to the first ISR instruction.
    pub int_entry_cycles: u64,
    /// A flag set in cycle t is recognised at the first boundary >= t + this.
    pub int_recognize_cycles: u64,
    /// mdb's pipeline rule: recognised 2 or 3 cycles after the flag, the
    /// instruction at the boundary still executes.
    pub int_mdb_pipeline: bool,
    /// After RETFIE, one instruction before the next interrupt.
    pub retfie_one_instr: bool,
    /// +1 cycle when an instruction uses as an address a W register the
    /// previous (sequential) instruction wrote.
    pub raw_stall: bool,
    /// Timer1 start relative to the cycle after the TON write.
    pub t1_start_delay: i64,
    /// Tad per conversion per channel.
    pub adc_conv_tad: u64,
    /// Cycles from SAMP clear to the first conversion.
    pub adc_start_delay: u64,
    /// ADC reference (volts).
    pub adc_vref: f64,
    /// Data EEPROM word/row write time (Tcy).
    pub nvm_write_cycles: u64,
    /// Data EEPROM erase time (Tcy).
    pub nvm_erase_cycles: u64,
    /// A word write can only clear bits (erase first).
    pub eeprom_write_and: bool,
    /// Cycles from the PTEN write to PTMR = 0 of the first period.
    pub pwm_start_delay: u64,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            int_entry_cycles: 3,
            int_recognize_cycles: 2,
            int_mdb_pipeline: true,
            retfie_one_instr: false,
            raw_stall: true,
            t1_start_delay: -1,
            adc_conv_tad: 12,
            adc_start_delay: 0,
            adc_vref: 5.0,
            nvm_write_cycles: 49_152,
            nvm_erase_cycles: 49_152,
            eeprom_write_and: true,
            pwm_start_delay: 0,
        }
    }
}

/// An analog input value.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Analog {
    /// Volts (converted against `adc_vref`).
    Volts(f64),
    /// A conversion code used as is.
    Code(u16),
}

/// Why a run stopped with an error.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SimError {
    /// An unknown opcode was executed.
    Unknown(u32, u32),
    /// An instruction that is decoded but not executed.
    Unsupported(u32, &'static str),
    /// BREAK executed.
    Halt(u32),
    /// Program counter outside program memory.
    BadPc(u32),
    /// A peripheral operation that is not modelled.
    Other(String),
}

impl std::fmt::Display for SimError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SimError::Unknown(pc, w) => write!(f, "unknown opcode 0x{w:06X} at PC 0x{pc:04X}"),
            SimError::Unsupported(pc, what) => {
                write!(f, "unsupported instruction {what} at PC 0x{pc:04X}")
            }
            SimError::Halt(pc) => write!(f, "BREAK executed at PC 0x{pc:04X}"),
            SimError::BadPc(pc) => write!(f, "execution outside program memory (PC 0x{pc:X})"),
            SimError::Other(s) => f.write_str(s),
        }
    }
}

/// A trap raised by an instruction.
#[derive(Clone, Copy, Debug)]
#[allow(clippy::enum_variant_names)]
pub(crate) enum TrapKind {
    AddrErr,
    StkErr,
    MathErr,
}

pub(crate) enum Exc {
    Trap(TrapKind, Option<u32>),
    Sim(SimError),
}

type R<T> = Result<T, Exc>;

fn trap<T>(k: TrapKind) -> R<T> {
    Err(Exc::Trap(k, None))
}

/// State of a DIV sequence (iterations done, operands).
#[derive(Clone, Copy, Debug, Default)]
struct Div {
    iteration: u32,
    dividend: i64,
    divisor: i64,
}

/// Static facts per SFR word.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SfrInfo {
    pub name: &'static str,
    pub wmask: u16,
    pub cmask: u16,
    /// Index into the device's ports when this is a TRIS/PORT/LAT register.
    pub port: Option<usize>,
    /// For PORTx: the LATx word index (writes go there).
    pub lat: Option<usize>,
    /// Writing it can change interrupt state or peripheral timing.
    pub resync: bool,
}

/// What one instruction did.
struct Step {
    next: u32,
    cycles: u64,
    /// Next instruction reached by falling through (read-after-write stall applies).
    fall: bool,
    /// Next execution is a REPEAT iteration.
    repeating: bool,
}

/// A dsPIC30F device.
#[derive(Clone, Debug)]
pub struct Dspic {
    pub(crate) device: &'static Device,
    /// Timing parameters (set before running).
    pub params: Params,
    /// Program words, decoded instructions and read-after-write stall
    /// flags per word (shared between clones).
    prog: Arc<[u32]>,
    code: Arc<[Result<Ins, u32>]>,
    stall: Arc<[bool]>,
    pub(crate) config: [u16; 8],
    /// Data EEPROM (512 words).
    pub eeprom: Vec<u16>,
    /// Data memory, 16-bit words (W0..W15 are words 0..15).
    pub memory: Vec<u16>,
    shadow: [u16; 5],
    division: Div,
    dv_stack: Vec<Div>,
    cycle: u64,
    pc: u32,
    repeating: bool,
    stall_next: bool,
    // per-instruction scratch
    extra_cycles: u64,
    resync: bool,
    pub(crate) disi_end: u64,
    no_int_until: u64,
    pub(crate) irq_hold: u64,
    pub(crate) irq_t: i64,
    pub(crate) pwmif_clear: i64,
    pub(crate) timers: [Timer; 5],
    pub(crate) oc: [OutputCompare; 4],
    pub(crate) adc: Adc,
    pub(crate) nvm: Nvm,
    pub(crate) pwm: Pwm,
    /// Last recorded level per port pin (`None` = input), per port.
    pub(crate) levels: Vec<[Option<Option<bool>>; 16]>,
    pub(crate) sinfo: Vec<Option<SfrInfo>>,
    /// FBORPOR HPOL / LPOL / PWMPIN.
    pub(crate) hpol: bool,
    pub(crate) lpol: bool,
    /// Trace records (when enabled with [`Dspic::set_trace`]).
    pub trace: Option<Vec<Record>>,
    /// Record SFR writes that leave the value unchanged.
    pub trace_sfr_unchanged: bool,
    /// PWM generator states (always kept: the PWM pins are derived from them).
    pub pwm_log: Vec<(u64, crate::trace::PwmState)>,
    /// Warnings (cycle, message).
    pub warnings: Vec<(u64, String)>,
    /// Analog inputs AN0..AN15 (sampled when a conversion starts).
    pub analog: [Analog; 16],
    /// Time-dependent analog inputs (tests): overrides `analog`.
    pub analog_fn: Option<fn(u8, u64) -> Analog>,
    /// Input levels per port (index into the device's ports), bit per pin.
    pub inputs: Vec<u16>,
    /// Output pin changes since the last [`Dspic::take_pin_events`].
    pub(crate) pin_events: Vec<PinEvent>,
    instr_count: u64,
    int_count: u64,
    /// Return from [`Dspic::run`] at the first instruction boundary after an
    /// ADC sample (see [`Dspic::take_sample_stop`]).
    pub stop_on_sample: bool,
    pub(crate) sample_hit: bool,
}

/// A change of what a port pin drives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PinEvent {
    /// Cycle of the change.
    pub cycle: u64,
    /// Port letter.
    pub port: char,
    /// Bit.
    pub bit: u8,
    /// Level driven; `None` = input.
    pub level: Option<bool>,
}

/// Interrupt / trap vector names by vector number.
pub const VEC_NAMES: [&str; 62] = [
    "ReservedTrap0",
    "OscillatorFail",
    "AddressError",
    "StackError",
    "MathError",
    "ReservedTrap5",
    "ReservedTrap6",
    "ReservedTrap7",
    "INT0",
    "IC1",
    "OC1",
    "T1",
    "IC2",
    "OC2",
    "T2",
    "T3",
    "SPI1",
    "U1RX",
    "U1TX",
    "ADC",
    "NVM",
    "SI2C",
    "MI2C",
    "CN",
    "INT1",
    "IC7",
    "IC8",
    "OC3",
    "OC4",
    "T4",
    "T5",
    "INT2",
    "U2RX",
    "U2TX",
    "SPI2",
    "C1",
    "IC3",
    "IC4",
    "IC5",
    "IC6",
    "OC5",
    "OC6",
    "OC7",
    "OC8",
    "INT3",
    "INT4",
    "C2",
    "PWM",
    "QEI",
    "DCI",
    "LVD",
    "FLTA",
    "FLTB",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
];

impl Dspic {
    /// A device running `words` (from [`crate::hex::parse`]); `eeprom`
    /// overrides the EEPROM contents in the image.
    pub fn new(device: &'static Device, words: &Words, eeprom: Option<&[u16]>) -> Self {
        let n = (device.prog_end / 2) as usize;
        let prog: Vec<u32> = (0..n)
            .map(|k| *words.get(&(2 * k as u32)).unwrap_or(&0xFF_FFFF))
            .collect();
        let mut config = [0xFFFFu16; 8];
        for (k, c) in config.iter_mut().enumerate() {
            if let Some(w) = words.get(&(0xF8_0000 + 2 * k as u32)) {
                *c = *w as u16;
            }
        }
        let mut ee = vec![0xFFFFu16; EE_WORDS];
        for (k, e) in ee.iter_mut().enumerate() {
            if let Some(w) = words.get(&(EE_BASE + 2 * k as u32)) {
                *e = *w as u16;
            }
        }
        if let Some(e) = eeprom {
            ee = e.iter().take(EE_WORDS).copied().collect();
            ee.resize(EE_WORDS, 0xFFFF);
        }
        let fbor = config[2];
        let word = |pc: u32| prog.get((pc / 2) as usize).copied().unwrap_or(0xFF_FFFF);
        let code: Vec<Result<Ins, u32>> = (0..n as u32)
            .map(|k| decode_at(word, 2 * k).map_err(|e| e.0))
            .collect();
        let mut d = Self {
            device,
            params: Params::default(),
            stall: find_stalls(&code).into(),
            prog: prog.into(),
            code: code.into(),
            config,
            eeprom: ee,
            memory: vec![0; usize::from(device.ram.1 / 2)],
            shadow: [0; 5],
            division: Div::default(),
            dv_stack: Vec::new(),
            cycle: 0,
            pc: 0,
            repeating: false,
            stall_next: false,
            extra_cycles: 0,
            resync: false,
            disi_end: 0,
            no_int_until: 0,
            irq_hold: 0,
            irq_t: -10,
            pwmif_clear: -1,
            timers: Default::default(),
            oc: Default::default(),
            adc: Adc::default(),
            nvm: Nvm::default(),
            pwm: Pwm::default(),
            levels: vec![[None; 16]; device.ports.len()],
            sinfo: Vec::new(),
            hpol: (fbor >> 9) & 1 == 1,
            lpol: (fbor >> 8) & 1 == 1,
            trace: None,
            trace_sfr_unchanged: true,
            pwm_log: Vec::new(),
            warnings: Vec::new(),
            analog: [Analog::Code(0); 16],
            analog_fn: None,
            inputs: vec![0; device.ports.len()],
            pin_events: Vec::new(),
            instr_count: 0,
            int_count: 0,
            stop_on_sample: false,
            sample_hit: false,
        };
        d.setup_sfrs();
        d.reset();
        d
    }

    /// Keep trace records from now on (`false`: stop and drop them).
    pub fn set_trace(&mut self, on: bool) {
        self.trace = on.then(Vec::new);
    }

    /// The device description.
    pub fn device(&self) -> &'static Device {
        self.device
    }

    /// Current cycle.
    pub fn cycle(&self) -> u64 {
        self.cycle
    }

    /// Current program counter.
    pub fn pc(&self) -> u32 {
        self.pc
    }

    /// Instructions and interrupts executed so far.
    pub fn stats(&self) -> (u64, u64) {
        (self.instr_count, self.int_count)
    }

    /// Output pin changes since the last call.
    pub fn take_pin_events(&mut self) -> Vec<PinEvent> {
        std::mem::take(&mut self.pin_events)
    }

    /// Program word at `pc` (0xFFFFFF outside the image).
    pub fn prog_word(&self, pc: u32) -> u32 {
        self.prog
            .get((pc / 2) as usize)
            .copied()
            .unwrap_or(0xFF_FFFF)
    }

    // ------------------------------------------------------------ setup

    fn ins_at(&self, pc: u32) -> Option<&Ins> {
        self.code
            .get((pc / 2) as usize)
            .and_then(|r| r.as_ref().ok())
    }

    fn size(&self, pc: u32) -> u32 {
        self.ins_at(pc).map_or(1, |i| u32::from(i.word_count))
    }

    fn setup_sfrs(&mut self) {
        let mut sinfo = vec![None; 0x400];
        let resync_names = [
            "IFS0", "IFS1", "IFS2", "IEC0", "IEC1", "IEC2", "IPC0", "IPC1", "IPC2", "IPC3", "IPC4",
            "IPC5", "IPC9", "IPC10", "SR", "CORCON", "INTCON1", "INTCON2", "DISICNT", "ADCON1",
            "NVMCON", "SPLIM",
        ];
        for &(addr, name, wm, cm, _) in self.device.sfrs {
            let i = (addr >> 1) as usize;
            if i < 0x10 {
                continue;
            }
            let mut port = None;
            let mut lat = None;
            for (k, p) in self.device.ports.iter().enumerate() {
                if addr == p.tris || addr == p.port || addr == p.lat {
                    port = Some(k);
                    if addr == p.port {
                        lat = Some((p.lat >> 1) as usize);
                    }
                }
            }
            let resync = resync_names.contains(&name) || self.has_write_hook(i);
            sinfo[i] = Some(SfrInfo {
                name,
                wmask: wm,
                cmask: cm,
                port,
                lat,
                resync,
            });
        }
        self.sinfo = sinfo;
    }

    /// Power-on reset (registers, peripherals, PC 0; EEPROM is kept).
    pub fn reset(&mut self) {
        self.memory.iter_mut().for_each(|w| *w = 0);
        for &(addr, _, _, _, por) in self.device.sfrs {
            self.memory[(addr >> 1) as usize] = por;
        }
        self.reset_pwm_pins();
        self.memory[15] = 0x0800;
        self.shadow = [0; 5];
        self.division = Div::default();
        self.dv_stack.clear();
        self.cycle = 0;
        self.pc = 0;
        self.repeating = false;
        self.stall_next = false;
        self.disi_end = 0;
        self.no_int_until = 0;
        self.irq_hold = 0;
        self.irq_t = -10;
        self.pwmif_clear = -1;
        self.timers = Default::default();
        self.oc = Default::default();
        self.adc = Adc::default();
        self.nvm = Nvm::default();
        self.pwm = Pwm::default();
        self.levels = vec![[None; 16]; self.device.ports.len()];
        for k in 0..self.device.ports.len() {
            self.update_port(k, 0);
        }
    }

    // ------------------------------------------------------------ trace helpers

    pub(crate) fn record(&mut self, cycle: u64, kind: Kind) {
        if let Some(t) = self.trace.as_mut() {
            t.push(Record { cycle, kind });
        }
    }

    /// Record a warning. `warnings` keeps each distinct message once (with
    /// its first cycle), so warnings raised on every register write stay
    /// bounded; the trace, when on, records every occurrence.
    pub(crate) fn warn(&mut self, c: u64, msg: impl AsRef<str> + Into<String>) {
        if self.trace.is_some() {
            self.record(c, Kind::Warn(msg.as_ref().into()));
        }
        if !self.warnings.iter().any(|w| w.1 == msg.as_ref()) {
            self.warnings.push((c, msg.into()));
        }
    }

    // ------------------------------------------------------------ memory

    fn is_ram(&self, a: u16) -> bool {
        self.device.ram.0 <= a && a < self.device.ram.1
    }

    /// Slow-path data read: SFR hooks, PSV, unimplemented memory, address error.
    fn rd_slow(&mut self, a: u16, c: u64, b: bool) -> R<u16> {
        if !b && a & 1 == 1 {
            return trap(TrapKind::AddrErr);
        }
        let sel = |v: u16| {
            if b {
                if a & 1 == 1 {
                    v >> 8
                } else {
                    v & 0xFF
                }
            } else {
                v
            }
        };
        if a < 0x800 {
            let i = (a >> 1) as usize;
            let v = if a < 0x20 || !self.has_read_hook(i) {
                self.memory[i]
            } else {
                self.read_hook(i, c)
            };
            return Ok(sel(v));
        }
        if a >= 0x8000 {
            if self.memory[CORCON] & 0x4 == 0 {
                return Ok(0);
            }
            let pc = u32::from(self.memory[PSVPAG]) << 15 | u32::from(a & 0x7FFE);
            let w = if pc < self.device.prog_end {
                self.prog_word(pc)
            } else {
                0
            };
            return Ok(if b {
                (if a & 1 == 1 {
                    (w >> 8) & 0xFF
                } else {
                    w & 0xFF
                }) as u16
            } else {
                w as u16
            });
        }
        if a < self.device.ram.1 {
            return Ok(sel(self.memory[(a >> 1) as usize]));
        }
        Ok(0)
    }

    /// Slow-path data write; sets `resync` when an SFR write needs it.
    fn wr_slow(&mut self, a: u16, v: u16, c: u64, b: bool) -> R<()> {
        if !b && a & 1 == 1 {
            return trap(TrapKind::AddrErr);
        }
        let i = (a >> 1) as usize;
        if a < 0x20 {
            self.memory[i] = merge(self.memory[i], v, a, b);
        } else if a < 0x800 {
            self.sfr_write(a, v, c, b);
        } else if a < self.device.ram.1 {
            self.memory[i] = merge(self.memory[i], v, a, b);
        }
        Ok(())
    }

    /// Read at a run-time address (indirect operand).
    fn rd_mem(&mut self, ea: u16, b: bool, c: u64) -> R<u16> {
        if self.is_ram(ea) && (b || ea & 1 == 0) {
            let w = self.memory[(ea >> 1) as usize];
            return Ok(if b {
                if ea & 1 == 1 {
                    w >> 8
                } else {
                    w & 0xFF
                }
            } else {
                w
            });
        }
        let v = self.rd_slow(ea, c, b)?;
        if ea & 0x8000 != 0 {
            self.extra_cycles += 1;
        }
        Ok(v)
    }

    fn wr_mem(&mut self, ea: u16, v: u16, b: bool, c: u64) -> R<()> {
        if self.is_ram(ea) && (b || ea & 1 == 0) {
            let i = (ea >> 1) as usize;
            self.memory[i] = merge(self.memory[i], v, ea, b);
            return Ok(());
        }
        self.wr_slow(ea, v, c, b)
    }

    /// Read file register `f` (direct address).
    fn f_read(&mut self, f: u16, b: bool, c: u64) -> R<u16> {
        let fw = f & !1;
        if !b && f & 1 == 1 {
            return self.rd_slow(f, c, false);
        }
        let i = (fw >> 1) as usize;
        let sel = |w: u16| {
            if b {
                if f & 1 == 1 {
                    w >> 8
                } else {
                    w & 0xFF
                }
            } else {
                w
            }
        };
        if fw < 0x20 || self.is_ram(fw) || (fw < 0x800 && !self.has_read_hook(i)) {
            Ok(sel(self.memory[i]))
        } else if fw < 0x800 {
            Ok(sel(self.read_hook(i, c)))
        } else if f >= 0x8000 {
            let v = self.rd_slow(f, c, b)?;
            self.extra_cycles += 1;
            Ok(v)
        } else {
            Ok(0)
        }
    }

    fn f_write(&mut self, f: u16, b: bool, v: u16, c: u64) -> R<()> {
        let fw = f & !1;
        if !b && f & 1 == 1 {
            return self.wr_slow(f, v, c, false);
        }
        if fw < 0x20 || self.is_ram(fw) {
            let i = (fw >> 1) as usize;
            self.memory[i] = merge(self.memory[i], v, f, b);
            Ok(())
        } else if fw < 0x800 {
            self.sfr_write(f, v, c, b);
            Ok(())
        } else {
            self.wr_slow(f, v, c, b)
        }
    }

    /// CPU write to an SFR (masks, clear-only bits, PORT -> LAT, hooks, trace).
    pub(crate) fn sfr_write(&mut self, a: u16, v: u16, c: u64, b: bool) {
        let i = (a >> 1) as usize;
        let Some(info) = self.sinfo.get(i).copied().flatten() else {
            self.warn(c, format!("write to unimplemented SFR address 0x{a:03X}"));
            return;
        };
        let old = self.memory[i];
        let v16 = merge(old, v, a, b);
        let new;
        if let Some(port) = info.port {
            if let Some(lat_i) = info.lat {
                let lold = self.memory[lat_i];
                let l16 = merge(lold, v, a, b);
                let lwm = self.sinfo[lat_i].map_or(0, |s| s.wmask);
                let lnew = (lold & !lwm) | (l16 & lwm);
                self.memory[lat_i] = lnew;
                new = old;
                if lnew != lold {
                    self.update_port(port, c);
                }
            } else {
                new = (old & !info.wmask) | (v16 & info.wmask);
                self.memory[i] = new;
                if new != old {
                    self.update_port(port, c);
                }
            }
        } else {
            let mut n =
                (old & !(info.wmask | info.cmask)) | (v16 & info.wmask) | (old & v16 & info.cmask);
            if self.has_write_hook(i) {
                n = self.write_hook(i, old, n, c);
            }
            self.memory[i] = n;
            new = n;
            self.check_unmodelled(info.name, new, c);
        }
        if self.trace.is_some() && (self.trace_sfr_unchanged || new != old || info.lat.is_some()) {
            self.record(c, Kind::Sfr(info.name, a, v, new, if b { 1 } else { 2 }));
        }
        if info.resync {
            self.resync = true;
        }
    }

    fn check_unmodelled(&mut self, name: &str, v: u16, c: u64) {
        let mask = match name {
            "U1MODE" | "SPI1STAT" | "I2CCON" => 0x8000,
            "QEICON" => 0x0700,
            "IC1CON" | "IC2CON" | "IC7CON" | "IC8CON" => 0x0007,
            "CNEN1" | "CNEN2" => 0xFFFF,
            _ => 0,
        };
        const WHAT: &str = " enables a peripheral that is not modelled";
        // Checked before formatting: this runs on every write to these SFRs.
        let known = || {
            self.warnings
                .iter()
                .any(|w| w.1.strip_prefix(name) == Some(WHAT))
        };
        if v & mask != 0 && (self.trace.is_some() || !known()) {
            self.warn(c, format!("{name}{WHAT}"));
        }
    }

    // ------------------------------------------------------------ operands

    /// Effective address with pointer update for a source operand.
    fn src_ea(&mut self, pm: Mode, s: u8, b: bool, wb: u8) -> u16 {
        let s = s as usize;
        let inc = if b { 1 } else { 2 };
        match pm {
            Mode::Direct | Mode::Ind => self.memory[s],
            Mode::PostInc => {
                let a = self.memory[s];
                self.memory[s] = a.wrapping_add(inc);
                a
            }
            Mode::PostDec => {
                let a = self.memory[s];
                self.memory[s] = a.wrapping_sub(inc);
                a
            }
            Mode::PreInc => {
                let a = self.memory[s].wrapping_add(inc);
                self.memory[s] = a;
                a
            }
            Mode::PreDec => {
                let a = self.memory[s].wrapping_sub(inc);
                self.memory[s] = a;
                a
            }
            Mode::Indexed => self.memory[s].wrapping_add(self.memory[wb as usize]),
        }
    }

    /// Fetch a source operand; returns (value, effective address).
    fn read_source(
        &mut self,
        mode: Mode,
        reg: u8,
        byte_mode: bool,
        offset_reg: u8,
        cycle: u64,
    ) -> R<(u16, u16)> {
        if mode == Mode::Direct {
            let value = self.memory[reg as usize];
            return Ok((if byte_mode { value & 0xFF } else { value }, 0));
        }
        let address = self.src_ea(mode, reg, byte_mode, offset_reg);
        Ok((self.rd_mem(address, byte_mode, cycle)?, address))
    }

    /// Destination address (with pointer update); `None` for register direct.
    fn dst_ea(&mut self, qm: Mode, d: u8, b: bool, wb: u8, pc: u32) -> R<Option<u16>> {
        if qm == Mode::Direct {
            return Ok(None);
        }
        let a = self.src_ea(qm, d, b, wb);
        if qm == Mode::PostInc && d == 15 {
            self.stack_check(pc)?;
        }
        Ok(Some(a))
    }

    fn stack_check(&self, pc: u32) -> R<()> {
        let lim = self.memory[SPLIM];
        if lim != 0 && self.memory[15] > lim {
            return Err(Exc::Trap(TrapKind::StkErr, Some(pc + 2)));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn write_dest(
        &mut self,
        mode: Mode,
        reg: u8,
        byte_mode: bool,
        value: u16,
        offset_reg: u8,
        cycle: u64,
        pc: u32,
    ) -> R<()> {
        match self.dst_ea(mode, reg, byte_mode, offset_reg, pc)? {
            None => {
                let i = reg as usize;
                self.memory[i] = if byte_mode {
                    (self.memory[i] & 0xFF00) | (value & 0xFF)
                } else {
                    value
                };
                Ok(())
            }
            Some(a) => self.wr_mem(a, value, byte_mode, cycle),
        }
    }

    fn push(&mut self, v: u16, c: u64, pc: u32) -> R<()> {
        self.write_dest(Mode::PostInc, 15, false, v, 0, c, pc)
    }

    fn pop(&mut self, c: u64) -> R<u16> {
        Ok(self.read_source(Mode::PreDec, 15, false, 0, c)?.0)
    }

    // ------------------------------------------------------------ flags

    fn sr(&self) -> u16 {
        self.memory[SR]
    }

    fn flags_add(&mut self, b: bool, a: u32, bb: u32, r: u32, sticky: bool) -> u16 {
        let s = u32::from(self.memory[SR]);
        let (res, n_c, dc, n, ov) = if b {
            let res = r & 0xFF;
            (
                res,
                r >> 8,
                ((a ^ bb ^ r) & 0x10) << 4,
                (res >> 4) & 8,
                ((!(a ^ bb) & (a ^ r)) >> 5) & 4,
            )
        } else {
            let res = r & 0xFFFF;
            (
                res,
                r >> 16,
                (a ^ bb ^ r) & 0x100,
                (res >> 12) & 8,
                ((!(a ^ bb) & (a ^ r)) >> 13) & 4,
            )
        };
        let z = if sticky {
            if res == 0 {
                s & 2
            } else {
                0
            }
        } else if res == 0 {
            2
        } else {
            0
        };
        self.memory[SR] = ((s & 0xFEF0) | (n_c & 1) | dc | n | ov | z) as u16;
        res as u16
    }

    fn flags_nz(&mut self, b: bool, v: u16) {
        let n = if b { (v >> 4) & 8 } else { (v >> 12) & 8 };
        self.memory[SR] = (self.memory[SR] & 0xFFF5) | n | if v == 0 { 2 } else { 0 };
    }

    fn flags_nzc(&mut self, b: bool, v: u16, cf: u16) {
        let n = if b { (v >> 4) & 8 } else { (v >> 12) & 8 };
        self.memory[SR] = (self.memory[SR] & 0xFFF4) | n | if v == 0 { 2 } else { 0 } | (cf & 1);
    }

    fn alu(&mut self, op: Op, byte_mode: bool, a: u16, b: u16) -> u16 {
        let mask: u32 = if byte_mode { 0xFF } else { 0xFFFF };
        let (a, b) = (u32::from(a), u32::from(b));
        let carry = u32::from(self.memory[SR] & 1);
        match op {
            Op::Add => self.flags_add(byte_mode, a, b, a + b, false),
            Op::Addc => self.flags_add(byte_mode, a, b, a + b + carry, true),
            Op::Sub | Op::Subb | Op::Subr | Op::Subbr => {
                let (x, y) = if matches!(op, Op::Subr | Op::Subbr) {
                    (b, a)
                } else {
                    (a, b)
                };
                let inverted_b = y ^ mask;
                let carry_in = if matches!(op, Op::Sub | Op::Subr) {
                    1
                } else {
                    carry
                };
                self.flags_add(
                    byte_mode,
                    x,
                    inverted_b,
                    x + inverted_b + carry_in,
                    matches!(op, Op::Subb | Op::Subbr),
                )
            }
            Op::And | Op::Ior | Op::Xor => {
                let result = match op {
                    Op::And => a & b,
                    Op::Ior => a | b,
                    _ => a ^ b,
                } as u16;
                self.flags_nz(byte_mode, result);
                result
            }
            _ => unreachable!("alu {op:?}"),
        }
    }

    fn unary(&mut self, op: Op, b: bool, v: u16) -> u16 {
        let m: u16 = if b { 0xFF } else { 0xFFFF };
        let msb = if b { 7 } else { 15 };
        let c = self.memory[SR] & 1;
        let v32 = u32::from(v);
        match op {
            Op::Inc | Op::Inc2 => {
                let one = if op == Op::Inc { 1 } else { 2 };
                self.flags_add(b, v32, one, v32 + one, false)
            }
            Op::Dec | Op::Dec2 => {
                let nb: u32 = match (b, op == Op::Dec) {
                    (true, true) => 0xFE,
                    (true, false) => 0xFD,
                    (false, true) => 0xFFFE,
                    (false, false) => 0xFFFD,
                };
                self.flags_add(b, v32, nb, v32 + nb + 1, false)
            }
            Op::Neg => {
                let nb = v32 ^ u32::from(m);
                self.flags_add(b, 0, nb, nb + 1, false)
            }
            Op::Com => {
                let res = v ^ m;
                self.flags_nz(b, res);
                res
            }
            Op::Sl => {
                let res = (v << 1) & m;
                self.flags_nzc(b, res, v >> msb);
                res
            }
            Op::Lsr => {
                let res = v >> 1;
                self.flags_nzc(b, res, v & 1);
                res
            }
            Op::Asr => {
                let res = (v >> 1) | (v & (1 << msb));
                self.flags_nzc(b, res, v & 1);
                res
            }
            Op::Rlc => {
                let res = ((v << 1) | c) & m;
                self.flags_nzc(b, res, v >> msb);
                res
            }
            Op::Rrc => {
                let res = (v >> 1) | (c << msb);
                self.flags_nzc(b, res, v & 1);
                res
            }
            Op::Rlnc => {
                let res = ((v << 1) | (v >> msb)) & m;
                self.flags_nz(b, res);
                res
            }
            Op::Rrnc => {
                let res = (v >> 1) | ((v & 1) << msb);
                self.flags_nz(b, res);
                res
            }
            _ => unreachable!("unary {op:?}"),
        }
    }

    fn condition_met(&self, cc: u8) -> bool {
        let s = self.sr();
        let (c, z, ov, n) = (s & 1 != 0, s & 2 != 0, s & 4 != 0, s & 8 != 0);
        let nov = n != ov;
        match cc {
            0x0 => ov,
            0x1 => c,
            0x2 => z,
            0x3 => n,
            0x4 => z || nov,
            0x5 => nov,
            0x6 => !c || z,
            0x8 => !ov,
            0x9 => !c,
            0xA => !z,
            0xB => !n,
            0xC => !z && !nov,
            0xD => !nov,
            0xE => c && !z,
            _ => false,
        }
    }

    // ------------------------------------------------------------ execution

    /// Execute the instruction at `pc` starting in cycle `c`. `xc` is the
    /// read-after-write stall (0 or 1).
    fn execute(&mut self, pc: u32, cycle: u64, stall_cycles: u64) -> R<Step> {
        self.extra_cycles = 0;
        let ins = match self.code.get((pc / 2) as usize) {
            Some(Ok(ins)) => *ins,
            Some(Err(w)) => return Err(Exc::Sim(SimError::Unknown(pc, *w))),
            None => return Err(Exc::Sim(SimError::BadPc(pc))),
        };
        let byte_mode = ins.byte_mode;
        let mask: u16 = if byte_mode { 0xFF } else { 0xFFFF };
        let nw = u32::from(ins.word_count);
        let next_pc = pc + 2 * nw;
        let one = |s: &Self| Step {
            next: next_pc,
            cycles: 1 + stall_cycles + s.extra_cycles,
            fall: true,
            repeating: false,
        };
        let jump = |t: u32, cy: u64| Step {
            next: t,
            cycles: cy,
            fall: false,
            repeating: false,
        };
        let skip = |s: &Self| {
            let skipped_words = s.size(pc + 2);
            Step {
                next: pc + 2 + 2 * skipped_words,
                cycles: 1 + u64::from(skipped_words) + stall_cycles + s.extra_cycles,
                fall: false,
                repeating: false,
            }
        };
        match ins.form {
            Form::WbWsWd => {
                let a = self.memory[ins.wb as usize] & mask;
                let operand_b = match ins.src_mode {
                    None => (ins.literal as u16) & mask,
                    Some(src_mode) => {
                        self.read_source(src_mode, ins.ws, byte_mode, ins.wb, cycle)?
                            .0
                    }
                };
                let result = self.alu(ins.op, byte_mode, a, operand_b);
                self.write_dest(ins.dst_mode, ins.wd, byte_mode, result, 0, cycle, pc)?;
                Ok(one(self))
            }
            Form::Lit10Wn => {
                if ins.op == Op::Mov {
                    self.memory[ins.wd as usize] = ins.literal as u16;
                    return Ok(one(self));
                }
                let a = self.memory[ins.wd as usize] & mask;
                let result = self.alu(ins.op, byte_mode, a, ins.literal as u16);
                self.write_dest(Mode::Direct, ins.wd, byte_mode, result, 0, cycle, pc)?;
                Ok(one(self))
            }
            Form::FWreg => {
                let a = self.f_read(ins.file_addr, byte_mode, cycle)?;
                let result = if matches!(
                    ins.op,
                    Op::Add
                        | Op::Addc
                        | Op::Sub
                        | Op::Subb
                        | Op::Subr
                        | Op::Subbr
                        | Op::And
                        | Op::Ior
                        | Op::Xor
                ) {
                    let w = self.memory[0] & mask;
                    self.alu(ins.op, byte_mode, a, w)
                } else {
                    self.unary(ins.op, byte_mode, a)
                };
                if ins.to_file {
                    self.f_write(ins.file_addr, byte_mode, result, cycle)?;
                } else {
                    self.write_dest(Mode::Direct, 0, byte_mode, result, 0, cycle, pc)?;
                }
                Ok(one(self))
            }
            Form::F => {
                match ins.op {
                    Op::Cp0 | Op::Cp | Op::Cpb => {
                        let a = u32::from(self.f_read(ins.file_addr, byte_mode, cycle)?);
                        let operand_b = if ins.op == Op::Cp0 {
                            0
                        } else {
                            u32::from(self.memory[0] & mask)
                        };
                        let inverted_b = operand_b ^ u32::from(mask);
                        let carry_in = if ins.op == Op::Cpb {
                            u32::from(self.memory[SR] & 1)
                        } else {
                            1
                        };
                        self.flags_add(
                            byte_mode,
                            a,
                            inverted_b,
                            a + inverted_b + carry_in,
                            ins.op == Op::Cpb,
                        );
                    }
                    Op::Clr | Op::Setm => {
                        self.f_write(
                            ins.file_addr,
                            byte_mode,
                            if ins.op == Op::Clr { 0 } else { mask },
                            cycle,
                        )?;
                    }
                    Op::Push => {
                        let v = self.f_read(ins.file_addr & 0xFFFE, false, cycle)?;
                        self.push(v, cycle, pc)?;
                    }
                    Op::Pop => {
                        let v = self.pop(cycle)?;
                        self.f_write(ins.file_addr & 0xFFFE, false, v, cycle)?;
                    }
                    Op::Mul => {
                        let a = u32::from(self.f_read(ins.file_addr, byte_mode, cycle)?);
                        if byte_mode {
                            self.memory[2] = (a * u32::from(self.memory[0] & 0xFF)) as u16;
                        } else {
                            let p = a * u32::from(self.memory[0]);
                            self.memory[2] = p as u16;
                            self.memory[3] = (p >> 16) as u16;
                        }
                    }
                    _ => unreachable!(),
                }
                Ok(one(self))
            }
            Form::MovFWn => {
                let v = self.f_read(ins.file_addr, false, cycle)?;
                self.memory[ins.wd as usize] = v;
                Ok(one(self))
            }
            Form::MovWnF => {
                let v = self.memory[ins.ws as usize];
                self.f_write(ins.file_addr, false, v, cycle)?;
                Ok(one(self))
            }
            Form::MovWregF => {
                let v = self.memory[0] & mask;
                self.f_write(ins.file_addr, byte_mode, v, cycle)?;
                Ok(one(self))
            }
            Form::MovF => {
                let result = self.f_read(ins.file_addr, byte_mode, cycle)?;
                self.flags_nz(byte_mode, result);
                if ins.to_file {
                    self.f_write(ins.file_addr, byte_mode, result, cycle)?;
                } else {
                    self.write_dest(Mode::Direct, 0, byte_mode, result, 0, cycle, pc)?;
                }
                Ok(one(self))
            }
            Form::MovLit16 => {
                self.memory[ins.wd as usize] = ins.literal as u16;
                Ok(one(self))
            }
            Form::MovLit8 => {
                let k = ins.wd as usize;
                self.memory[k] = (self.memory[k] & 0xFF00) | ins.literal as u16;
                Ok(one(self))
            }
            Form::MovOffRd => {
                let a = self.memory[ins.ws as usize].wrapping_add(ins.literal as u16);
                let v = self.rd_mem(a, byte_mode, cycle)?;
                self.write_dest(Mode::Direct, ins.wd, byte_mode, v, 0, cycle, pc)?;
                Ok(one(self))
            }
            Form::MovOffWr => {
                let v = self.memory[ins.ws as usize] & mask;
                let a = self.memory[ins.wd as usize].wrapping_add(ins.literal as u16);
                self.wr_mem(a, v, byte_mode, cycle)?;
                Ok(one(self))
            }
            Form::MovWsWd => {
                let (v, _) = self.read_source(
                    ins.src_mode.unwrap_or(Mode::Direct),
                    ins.ws,
                    byte_mode,
                    ins.wb,
                    cycle,
                )?;
                self.write_dest(ins.dst_mode, ins.wd, byte_mode, v, ins.wb, cycle, pc)?;
                Ok(one(self))
            }
            Form::BitF => {
                let v = self.f_read(ins.file_addr, true, cycle)?;
                self.bitop(
                    &ins,
                    v,
                    1 << ins.bit,
                    cycle,
                    pc,
                    BitDst::F(ins.file_addr),
                    stall_cycles,
                )
            }
            Form::BitWs => {
                let bit_mask = 1u16 << ins.bit;
                let src_mode = ins.src_mode.unwrap_or(Mode::Direct);
                if src_mode == Mode::Direct {
                    let v = self.memory[ins.ws as usize];
                    self.bitop(
                        &ins,
                        v,
                        bit_mask,
                        cycle,
                        pc,
                        BitDst::Reg(ins.ws, byte_mode),
                        stall_cycles,
                    )
                } else {
                    let (v, a) = self.read_source(src_mode, ins.ws, byte_mode, 0, cycle)?;
                    self.bitop(
                        &ins,
                        v,
                        bit_mask,
                        cycle,
                        pc,
                        BitDst::Mem(a, byte_mode),
                        stall_cycles,
                    )
                }
            }
            Form::BitWsWb => {
                let src_mode = ins.src_mode.unwrap_or(Mode::Direct);
                let (v, a) = self.read_source(src_mode, ins.ws, false, 0, cycle)?;
                let bit_mask_w = 1u16 << (self.memory[ins.wb as usize] & 15);
                if ins.op == Op::Btst {
                    if ins.z_variant {
                        self.memory[SR] =
                            (self.memory[SR] & 0xFFFD) | if v & bit_mask_w != 0 { 0 } else { 2 };
                    } else {
                        self.memory[SR] =
                            (self.memory[SR] & 0xFFFE) | u16::from(v & bit_mask_w != 0);
                    }
                    return Ok(one(self));
                }
                let flag = if ins.z_variant {
                    self.memory[SR] & 2 != 0
                } else {
                    self.memory[SR] & 1 != 0
                };
                let nv = if ins.z_variant == flag {
                    v & !bit_mask_w
                } else {
                    v | bit_mask_w
                };
                if src_mode == Mode::Direct {
                    self.memory[ins.ws as usize] = nv;
                } else {
                    self.wr_mem(a, nv, false, cycle)?;
                }
                Ok(one(self))
            }
            Form::BraU => {
                if ins.target == pc {
                    return Ok(jump(pc, 2));
                }
                Ok(jump(ins.target, 2))
            }
            Form::BraCond => {
                if self.condition_met(ins.cond) {
                    return Ok(jump(ins.target, 2));
                }
                Ok(one(self))
            }
            Form::Rel => {
                self.push_pc(pc + 2, cycle, pc)?;
                Ok(jump(ins.target, 2))
            }
            Form::Abs => {
                if ins.op == Op::Call {
                    self.push_pc(pc + 4, cycle, pc)?;
                }
                Ok(jump(ins.target & 0x7F_FFFE, 2))
            }
            Form::Wn => {
                let wn = self.memory[ins.ws as usize];
                if ins.op == Op::Repeat {
                    self.memory[RCOUNT] = wn & 0x3FFF;
                    self.memory[SR] |= 0x10;
                    self.division.iteration = 0;
                    return Ok(Step {
                        next: pc + 2,
                        cycles: 1,
                        fall: false,
                        repeating: true,
                    });
                }
                if matches!(ins.op, Op::Call | Op::Rcall) {
                    self.push_pc(pc + 2, cycle, pc)?;
                }
                let t = if matches!(ins.op, Op::Call | Op::Goto) {
                    u32::from(wn & 0xFFFE)
                } else {
                    ((pc as i64 + 2 + 2 * i64::from(wn as i16)) as u32) & 0x7F_FFFE
                };
                Ok(jump(t, 2))
            }
            Form::Retlw | Form::None if matches!(ins.op, Op::Return | Op::Retlw) => {
                if ins.op == Op::Retlw {
                    let k = ins.wd as usize;
                    self.memory[k] = if byte_mode {
                        (self.memory[k] & 0xFF00) | ins.literal as u16
                    } else {
                        ins.literal as u16
                    };
                }
                let hi = self.pop(cycle)?;
                let lo = self.pop(cycle)?;
                Ok(jump(
                    u32::from(hi & 0x7F) << 16 | u32::from(lo),
                    3 + self.extra_cycles,
                ))
            }
            Form::None if ins.op == Op::Retfie => Ok(self.retfie(cycle)),
            Form::Lit if ins.op == Op::Repeat => {
                self.memory[RCOUNT] = ins.literal as u16;
                self.memory[SR] |= 0x10;
                self.division.iteration = 0;
                Ok(Step {
                    next: pc + 2,
                    cycles: 1,
                    fall: false,
                    repeating: true,
                })
            }
            Form::Lit if ins.op == Op::Lnk => {
                let w14 = self.memory[14];
                self.push(w14, cycle, pc)?;
                self.memory[14] = self.memory[15];
                self.memory[15] = self.memory[15].wrapping_add(ins.literal as u16);
                self.stack_check(pc)?;
                Ok(one(self))
            }
            Form::None if ins.op == Op::Ulnk => {
                self.memory[15] = self.memory[14];
                self.memory[14] = self.pop(cycle)?;
                Ok(one(self))
            }
            Form::Lit if ins.op == Op::Disi => {
                self.memory[DISICNT] = ins.literal as u16;
                self.disi_end = cycle + 1 + ins.literal as u64;
                self.memory[INTCON2] |= 0x4000;
                self.resync = true;
                Ok(one(self))
            }
            Form::CpWs => {
                let (a, _) = self.read_source(
                    ins.src_mode.unwrap_or(Mode::Direct),
                    ins.ws,
                    byte_mode,
                    0,
                    cycle,
                )?;
                let (a, inverted_b) = (u32::from(a), u32::from(mask));
                self.flags_add(byte_mode, a, inverted_b, a + inverted_b + 1, false);
                Ok(one(self))
            }
            Form::CpWbWs => {
                let a = u32::from(self.memory[ins.wb as usize] & mask);
                let operand_b = match ins.src_mode {
                    None => ins.literal as u32,
                    Some(src_mode) => {
                        u32::from(self.read_source(src_mode, ins.ws, byte_mode, 0, cycle)?.0)
                    }
                };
                let inverted_b = operand_b ^ u32::from(mask);
                let carry_in = if ins.op == Op::Cpb {
                    u32::from(self.memory[SR] & 1)
                } else {
                    1
                };
                self.flags_add(
                    byte_mode,
                    a,
                    inverted_b,
                    a + inverted_b + carry_in,
                    ins.op == Op::Cpb,
                );
                Ok(one(self))
            }
            Form::Cps => {
                let (a, operand_b) = (
                    self.memory[ins.wb as usize] & mask,
                    self.memory[ins.ws as usize] & mask,
                );
                let sx = |v: u16| {
                    if byte_mode {
                        i32::from(v as u8 as i8)
                    } else {
                        i32::from(v as i16)
                    }
                };
                let hit = match ins.op {
                    Op::Cpseq => a == operand_b,
                    Op::Cpsne => a != operand_b,
                    Op::Cpsgt => sx(a) > sx(operand_b),
                    _ => sx(a) < sx(operand_b),
                };
                Ok(if hit { skip(self) } else { one(self) })
            }
            Form::WsWd => {
                let src_mode = ins.src_mode.unwrap_or(Mode::Direct);
                match ins.op {
                    Op::Se | Op::Ze => {
                        let (v, _) = self.read_source(src_mode, ins.ws, true, 0, cycle)?;
                        let result;
                        if ins.op == Op::Ze {
                            result = v;
                            self.memory[SR] =
                                (self.memory[SR] & 0xFFF4) | if result == 0 { 2 } else { 0 } | 1;
                        } else {
                            result = v as u8 as i8 as i16 as u16;
                            self.memory[SR] = (self.memory[SR] & 0xFFF4)
                                | ((result >> 12) & 8)
                                | if result == 0 { 2 } else { 0 }
                                | if result & 0x8000 != 0 { 0 } else { 1 };
                        }
                        self.memory[ins.wd as usize] = result;
                    }
                    Op::Ff1l | Op::Ff1r => {
                        let (v, _) = self.read_source(src_mode, ins.ws, false, 0, cycle)?;
                        let result = if v == 0 {
                            0
                        } else if ins.op == Op::Ff1r {
                            v.trailing_zeros() as u16 + 1
                        } else {
                            v.leading_zeros() as u16 + 1
                        };
                        self.memory[SR] = (self.memory[SR] & 0xFFFE) | u16::from(v == 0);
                        self.memory[ins.wd as usize] = result;
                    }
                    Op::Fbcl => return Err(Exc::Sim(SimError::Unsupported(pc, "fbcl"))),
                    _ => {
                        let (v, _) = self.read_source(src_mode, ins.ws, byte_mode, 0, cycle)?;
                        let result = self.unary(ins.op, byte_mode, v);
                        self.write_dest(ins.dst_mode, ins.wd, byte_mode, result, 0, cycle, pc)?;
                    }
                }
                Ok(one(self))
            }
            Form::Wd => {
                self.write_dest(
                    ins.dst_mode,
                    ins.wd,
                    byte_mode,
                    if ins.op == Op::Clr { 0 } else { mask },
                    0,
                    cycle,
                    pc,
                )?;
                Ok(one(self))
            }
            Form::ShiftLit | Form::ShiftReg => {
                let v = self.memory[ins.wb as usize];
                let n = if ins.form == Form::ShiftLit {
                    ins.literal as u32
                } else {
                    u32::from(self.memory[ins.ws as usize] & 15)
                };
                let result = match ins.op {
                    Op::Sl => ((u32::from(v) << n) & 0xFFFF) as u16,
                    Op::Lsr => v >> n,
                    _ => ((v as i16) >> n) as u16,
                };
                self.flags_nz(false, result);
                self.memory[ins.wd as usize] = result;
                Ok(one(self))
            }
            Form::MulW => {
                let a = self.memory[ins.wb as usize];
                let (operand_b, lit) = match ins.src_mode {
                    None => (ins.literal as u16, true),
                    Some(src_mode) => (
                        self.read_source(src_mode, ins.ws, false, 0, cycle)?.0,
                        false,
                    ),
                };
                let a = if matches!(ins.op, Op::MulSs | Op::MulSu) {
                    i64::from(a as i16)
                } else {
                    i64::from(a)
                };
                let operand_b = if matches!(ins.op, Op::MulSs | Op::MulUs) && !lit {
                    i64::from(operand_b as i16)
                } else {
                    i64::from(operand_b)
                };
                let p = (a * operand_b) as u32;
                self.memory[ins.wd as usize] = p as u16;
                self.memory[ins.wd as usize + 1] = (p >> 16) as u16;
                Ok(one(self))
            }
            Form::Div => {
                if ins.op == Op::Divf {
                    return Err(Exc::Sim(SimError::Unsupported(pc, "divf")));
                }
                let signed = matches!(ins.op, Op::DivSw | Op::DivSd);
                self.div(cycle, pc, signed, ins.to_file, ins.wb, ins.ext, ins.ws)?;
                Ok(one(self))
            }
            Form::Tblrd => {
                let a = self.src_ea(ins.src_mode.unwrap_or(Mode::Direct), ins.ws, byte_mode, 0);
                let v = self.tblrd(a, ins.op == Op::Tblrdh, byte_mode);
                self.write_dest(ins.dst_mode, ins.wd, byte_mode, v, 0, cycle, pc)?;
                Ok(Step {
                    cycles: 2 + stall_cycles + self.extra_cycles,
                    ..one(self)
                })
            }
            Form::Tblwt => {
                let (v, _) = self.read_source(
                    ins.src_mode.unwrap_or(Mode::Direct),
                    ins.ws,
                    byte_mode,
                    0,
                    cycle,
                )?;
                let d = self.src_ea(ins.dst_mode, ins.wd, byte_mode, 0);
                let addr = u32::from(self.memory[TBLPAG]) << 16 | u32::from(d);
                self.nvm_tblwt(addr, v, ins.op == Op::Tblwth, byte_mode, cycle);
                Ok(Step {
                    cycles: 2 + stall_cycles + self.extra_cycles,
                    ..one(self)
                })
            }
            Form::MovdRd => {
                let src_mode = ins.src_mode.unwrap_or(Mode::Direct);
                let (lo, hi) = if src_mode == Mode::Direct {
                    (
                        self.memory[ins.ws as usize],
                        self.memory[ins.ws as usize + 1],
                    )
                } else {
                    let a = self.double_word_address(src_mode, ins.ws);
                    let lo = self.rd_mem(a, false, cycle)?;
                    let hi = self.rd_mem(a.wrapping_add(2), false, cycle)?;
                    (lo, hi)
                };
                self.memory[ins.wd as usize] = lo;
                self.memory[ins.wd as usize + 1] = hi;
                Ok(Step {
                    cycles: 2 + stall_cycles + self.extra_cycles,
                    ..one(self)
                })
            }
            Form::MovdWr => {
                let (lo, hi) = (
                    self.memory[ins.ws as usize],
                    self.memory[ins.ws as usize + 1],
                );
                if ins.dst_mode == Mode::Direct {
                    self.memory[ins.wd as usize] = lo;
                    self.memory[ins.wd as usize + 1] = hi;
                } else {
                    let a = self.double_word_address(ins.dst_mode, ins.wd);
                    if ins.dst_mode == Mode::PostInc && ins.wd == 15 {
                        self.stack_check(pc)?;
                    }
                    self.wr_mem(a, lo, false, cycle)?;
                    self.wr_mem(a.wrapping_add(2), hi, false, cycle)?;
                }
                Ok(Step {
                    cycles: 2 + stall_cycles + self.extra_cycles,
                    ..one(self)
                })
            }
            Form::Exch => {
                self.memory.swap(ins.ws as usize, ins.wd as usize);
                Ok(one(self))
            }
            Form::Swap => {
                let k = ins.ws as usize;
                let v = self.memory[k];
                self.memory[k] = if byte_mode {
                    (v & 0xFF00) | ((v << 4) & 0xF0) | ((v >> 4) & 0xF)
                } else {
                    v.rotate_left(8)
                };
                Ok(one(self))
            }
            Form::None => match ins.op {
                Op::Nop | Op::Nopr | Op::Clrwdt => Ok(one(self)),
                Op::PushS => {
                    self.shadow = [
                        self.memory[0],
                        self.memory[1],
                        self.memory[2],
                        self.memory[3],
                        self.memory[SR] & 0x10F,
                    ];
                    Ok(one(self))
                }
                Op::PopS => {
                    self.memory[..4].copy_from_slice(&self.shadow[..4]);
                    self.memory[SR] = (self.memory[SR] & 0xFEF0) | self.shadow[4];
                    Ok(one(self))
                }
                Op::Reset => {
                    self.warn(cycle, "RESET instruction executed");
                    self.reset();
                    self.cycle = cycle + 1;
                    self.resync = true;
                    Ok(jump(0, 1))
                }
                Op::Break => Err(Exc::Sim(SimError::Halt(pc))),
                _ => Err(Exc::Sim(SimError::Unsupported(pc, ins.op.name()))),
            },
            Form::Pwrsav => Err(Exc::Sim(SimError::Unsupported(pc, "pwrsav"))),
            _ => Err(Exc::Sim(SimError::Unsupported(pc, ins.op.name()))),
        }
    }

    /// Address for MOV.D (steps of 4).
    fn double_word_address(&mut self, mode: Mode, r: u8) -> u16 {
        let k = r as usize;
        match mode {
            Mode::PostInc => {
                let a = self.memory[k];
                self.memory[k] = a.wrapping_add(4);
                a
            }
            Mode::PostDec => {
                let a = self.memory[k];
                self.memory[k] = a.wrapping_sub(4);
                a
            }
            Mode::PreInc => {
                self.memory[k] = self.memory[k].wrapping_add(4);
                self.memory[k]
            }
            Mode::PreDec => {
                self.memory[k] = self.memory[k].wrapping_sub(4);
                self.memory[k]
            }
            _ => self.memory[k],
        }
    }

    fn push_pc(&mut self, ret: u32, c: u64, pc: u32) -> R<()> {
        self.push(ret as u16, c, pc)?;
        self.push(((ret >> 16) & 0x7F) as u16, c, pc)
    }

    #[allow(clippy::too_many_arguments)]
    fn bitop(&mut self, i: &Ins, v: u16, msk: u16, c: u64, pc: u32, d: BitDst, xc: u64) -> R<Step> {
        let one = |s: &Self| Step {
            next: pc + 2,
            cycles: 1 + xc + s.extra_cycles,
            fall: true,
            repeating: false,
        };
        let zflag = i.form == Form::BitF || i.z_variant;
        let test = |s: &mut Self| {
            if zflag {
                s.memory[SR] = (s.memory[SR] & 0xFFFD) | if v & msk != 0 { 0 } else { 2 };
            } else {
                s.memory[SR] = (s.memory[SR] & 0xFFFE) | u16::from(v & msk != 0);
            }
        };
        let val = match i.op {
            Op::Bset => v | msk,
            Op::Bclr => v & !msk,
            Op::Btg => v ^ msk,
            Op::Btst => {
                test(self);
                return Ok(one(self));
            }
            Op::Btsts => {
                test(self);
                v | msk
            }
            Op::Btss | Op::Btsc => {
                let set = v & msk != 0;
                if set == (i.op == Op::Btss) {
                    let n2 = self.size(pc + 2);
                    return Ok(Step {
                        next: pc + 2 + 2 * n2,
                        cycles: 1 + u64::from(n2) + xc + self.extra_cycles,
                        fall: false,
                        repeating: false,
                    });
                }
                return Ok(one(self));
            }
            _ => unreachable!(),
        };
        match d {
            BitDst::F(f) => self.f_write(f, true, val, c)?,
            BitDst::Reg(r, byte) => {
                let k = r as usize;
                self.memory[k] = if byte {
                    (self.memory[k] & 0xFF00) | (val & 0xFF)
                } else {
                    val
                };
            }
            BitDst::Mem(a, byte) => {
                self.wr_mem(a, val & if byte { 0xFF } else { 0xFFFF }, byte, c)?
            }
        }
        Ok(one(self))
    }

    #[allow(clippy::too_many_arguments)]
    fn div(
        &mut self,
        cycle: u64,
        pc: u32,
        signed: bool,
        double_word: bool,
        low_reg: u8,
        high_reg: u8,
        divisor_reg: u8,
    ) -> R<()> {
        let mut iteration = self.division.iteration;
        if iteration == 0 {
            let dividend = if double_word {
                let v = u32::from(self.memory[high_reg as usize]) << 16
                    | u32::from(self.memory[low_reg as usize]);
                if signed {
                    i64::from(v as i32)
                } else {
                    i64::from(v)
                }
            } else {
                let v = self.memory[low_reg as usize];
                if signed {
                    i64::from(v as i16)
                } else {
                    i64::from(v)
                }
            };
            let d = self.memory[divisor_reg as usize];
            let divisor = if signed {
                i64::from(d as i16)
            } else {
                i64::from(d)
            };
            if divisor == 0 {
                return Err(Exc::Trap(TrapKind::MathErr, Some(pc + 2)));
            }
            self.division.dividend = dividend;
            self.division.divisor = divisor;
        }
        iteration += 1;
        let last = self.memory[SR] & 0x10 == 0 || self.memory[RCOUNT] == 0;
        if iteration >= 18 || last {
            if iteration != 18 {
                self.warn(
                    cycle,
                    format!(
                        "DIV executed {iteration} times (REPEAT count != 17): result modelled as complete"
                    ),
                );
            }
            let (dividend, divisor) = (self.division.dividend, self.division.divisor);
            let mut quotient = dividend.abs() / divisor.abs();
            if (dividend < 0) != (divisor < 0) {
                quotient = -quotient;
            }
            let remainder = dividend - quotient * divisor;
            let overflow = if signed {
                !(-0x8000..=0x7FFF).contains(&quotient)
            } else {
                quotient > 0xFFFF
            };
            let q16 = quotient as u16;
            self.memory[0] = q16;
            self.memory[1] = remainder as u16;
            let mut status = self.memory[SR] & 0xFFF1;
            if q16 & 0x8000 != 0 {
                status |= 8;
            }
            if q16 == 0 {
                status |= 2;
            }
            if overflow {
                status |= 4;
            }
            self.memory[SR] = status;
            self.division.iteration = 0;
        } else {
            self.division.iteration = iteration;
        }
        Ok(())
    }

    fn tblrd(&self, a: u16, high: bool, b: bool) -> u16 {
        let addr = u32::from(self.memory[TBLPAG]) << 16 | u32::from(a);
        let wa = addr & !1;
        let w = if wa < self.device.prog_end {
            self.prog_word(wa)
        } else if (EE_BASE..EE_BASE + 2 * EE_WORDS as u32).contains(&wa) {
            u32::from(self.eeprom[((wa - EE_BASE) >> 1) as usize])
        } else if (0xF8_0000..0xF8_0010).contains(&wa) {
            u32::from(self.config[((wa - 0xF8_0000) >> 1) as usize])
        } else if wa == 0xFF_0000 {
            0x0040
        } else {
            0
        };
        if high {
            if b && addr & 1 == 1 {
                0
            } else {
                ((w >> 16) & 0xFF) as u16
            }
        } else if b {
            (if addr & 1 == 1 {
                (w >> 8) & 0xFF
            } else {
                w & 0xFF
            }) as u16
        } else {
            w as u16
        }
    }

    fn retfie(&mut self, c: u64) -> Step {
        let sp = self.memory[15].wrapping_sub(2);
        let rd = |s: &mut Self, a: u16| {
            if s.is_ram(a) {
                s.memory[(a >> 1) as usize]
            } else {
                s.rd_slow(a, c, false).unwrap_or(0)
            }
        };
        let hi = rd(self, sp);
        let sp = sp.wrapping_sub(2);
        let lo = rd(self, sp);
        self.memory[15] = sp;
        self.memory[SR] = (self.memory[SR] & 0xFF00) | (hi >> 8);
        self.memory[CORCON] = (self.memory[CORCON] & !0x8) | ((hi >> 4) & 0x8);
        let pc = u32::from(hi & 0x7F) << 16 | u32::from(lo);
        if let Some(d) = self.dv_stack.pop() {
            self.division = d;
        }
        if self.params.retfie_one_instr {
            self.no_int_until = c + 4;
        }
        self.record(c, Kind::Reti(pc));
        self.resync = true;
        Step {
            next: pc,
            cycles: 3,
            fall: false,
            repeating: self.memory[SR] & 0x10 != 0,
        }
    }

    // ------------------------------------------------------------ interrupts

    fn pending(&self, cyc: u64) -> Option<(u8, u16)> {
        let f = [
            self.memory[IFS0] & self.memory[IEC0],
            self.memory[IFS0 + 1] & self.memory[IEC0 + 1],
            self.memory[IFS2] & self.memory[IEC0 + 2],
        ];
        if f.iter().all(|&x| x == 0) {
            return None;
        }
        let (mut best, mut bp) = (None, 0u16);
        for (reg, &fl) in f.iter().enumerate() {
            let mut fl = fl;
            while fl != 0 {
                let b = fl.trailing_zeros() as usize;
                fl &= fl - 1;
                let n = reg * 16 + b;
                let p = (self.memory[IPC0 + (n >> 2)] >> ((n & 3) * 4)) & 7;
                if p > bp {
                    bp = p;
                    best = Some(n as u8);
                }
            }
        }
        let best = best?;
        let cpu = (self.memory[CORCON] & 0x8) | ((self.memory[SR] >> 5) & 7);
        if bp <= cpu
            || (cyc < self.disi_end && bp <= 6)
            || cyc < self.no_int_until
            || cyc < self.irq_hold
        {
            return None;
        }
        Some((best, bp))
    }

    /// Exception processing: push PC and SR, raise IPL, vector. Returns (cycle, pc).
    fn enter(&mut self, cyc: u64, pc: u32, vec: u8, prio: u16, entry: Option<u64>) -> (u64, u32) {
        let mut sp = self.memory[15];
        let w1 = pc as u16;
        let w2 = ((self.memory[SR] & 0xFF) << 8)
            | ((self.memory[CORCON] & 0x8) << 4)
            | ((pc >> 16) & 0x7F) as u16;
        for w in [w1, w2] {
            if self.is_ram(sp) {
                self.memory[(sp >> 1) as usize] = w;
            } else {
                let _ = self.wr_slow(sp, w, cyc, false);
            }
            sp = sp.wrapping_add(2);
        }
        self.memory[15] = sp;
        if prio >= 8 {
            self.memory[CORCON] |= 0x8;
            self.memory[SR] = (self.memory[SR] & 0xFF0F) | ((prio - 8) << 5);
        } else {
            self.memory[SR] = (self.memory[SR] & 0xFF0F) | (prio << 5);
        }
        self.dv_stack.push(self.division);
        self.division = Div::default();
        let alt = self.memory[INTCON2] & 0x8000 != 0;
        let vaddr = if alt { 0x84 } else { 0x04 } + 2 * u32::from(vec);
        let target = self.prog_word(vaddr) & 0x7F_FFFE;
        self.int_count += 1;
        self.record(cyc, Kind::Int(vec, pc));
        (cyc + entry.unwrap_or(self.params.int_entry_cycles), target)
    }

    fn take_trap(&mut self, cyc: u64, pc: u32, kind: TrapKind, retpc: Option<u32>) -> (u64, u32) {
        let (vec, prio, bit, name) = match kind {
            TrapKind::AddrErr => (2, 13, 0x08, "addrerr"),
            TrapKind::StkErr => (3, 12, 0x04, "stkerr"),
            TrapKind::MathErr => (4, 11, 0x10, "matherr"),
        };
        self.memory[INTCON1] |= bit;
        self.warn(cyc, format!("trap {name} at PC 0x{pc:04X}"));
        let ret = retpc.unwrap_or(pc + 2);
        self.repeating = false;
        self.stall_next = false;
        self.enter(cyc + 1, ret, vec, prio, None)
    }

    // ------------------------------------------------------------ run loop

    fn next_event(&self) -> u64 {
        let pwm = self.pwm_next();
        let timers = self.timers.iter().map(|t| t.next);
        let compares = self.oc.iter().map(|o| o.next);
        timers
            .chain(compares)
            .chain([self.adc.next, self.adc.convert, self.nvm.next])
            .fold(pwm, u64::min)
    }

    /// Apply the peripheral event due in cycle `ev` ([`Self::next_event`]).
    fn peripheral_event(&mut self, ev: u64) {
        if let Some(n) = self.timers.iter().position(|t| t.next == ev) {
            self.timer_event(n, ev);
        } else if let Some(k) = self.oc.iter().position(|o| o.next == ev) {
            self.oc_event(k, ev);
        } else if ev == self.adc.next {
            self.adc_event(ev);
        } else if ev == self.adc.convert {
            self.adc_start(ev);
        } else if ev == self.pwm_next() {
            self.pwm_event(ev);
        } else {
            self.nvm_event(ev);
        }
    }

    /// Execute one instruction at the current state; updates pc/rep/stall.
    fn step_one(
        &mut self,
        cyc: &mut u64,
        steps: Option<&mut Vec<(u64, u32)>>,
    ) -> Result<(), SimError> {
        let pc = self.pc;
        if let Some(s) = steps {
            s.push((*cyc, pc));
        }
        let xc = u64::from(self.params.raw_stall && self.stall_next && !self.repeating);
        let rep = self.repeating;
        self.instr_count += 1;
        match self.execute(pc, *cyc, xc) {
            Ok(st) => {
                if rep {
                    if self.memory[RCOUNT] != 0 {
                        self.memory[RCOUNT] -= 1;
                        *cyc += st.cycles;
                        self.pc = pc;
                        self.repeating = true;
                        self.stall_next = false;
                        return Ok(());
                    }
                    self.memory[SR] &= !0x10;
                }
                *cyc += st.cycles;
                self.pc = st.next;
                self.repeating = st.repeating;
                self.stall_next = st.fall
                    && self
                        .stall
                        .get((st.next / 2) as usize)
                        .copied()
                        .unwrap_or(false);
                Ok(())
            }
            Err(Exc::Trap(k, ret)) => {
                let (c2, pc2) = self.take_trap(*cyc, pc, k, ret);
                *cyc = c2;
                self.pc = pc2;
                Ok(())
            }
            Err(Exc::Sim(e)) => Err(e),
        }
    }

    /// Run until the first instruction boundary at or after cycle `until`.
    pub fn run(&mut self, until: u64) -> Result<u64, SimError> {
        self.run_steps(until, None, usize::MAX)
    }

    /// As [`Dspic::run`], logging every executed instruction as (start
    /// cycle, PC) into `steps` (each REPEAT iteration separately) and
    /// stopping after `max_steps` of them.
    pub fn run_steps(
        &mut self,
        until: u64,
        mut steps: Option<&mut Vec<(u64, u32)>>,
        max_steps: usize,
    ) -> Result<u64, SimError> {
        let mut cyc = self.cycle;
        let full =
            |s: &Option<&mut Vec<(u64, u32)>>| s.as_ref().is_some_and(|v| v.len() >= max_steps);
        let res = loop {
            // Slow path: peripheral events and interrupts.
            loop {
                let ev = self.next_event();
                if ev != INF && ev < cyc {
                    self.cycle = cyc;
                    self.peripheral_event(ev);
                    self.irq_hold = self.irq_hold.max(ev + self.params.int_recognize_cycles);
                    self.irq_t = ev as i64;
                    continue;
                }
                if let Some(p) = self.pending(cyc) {
                    let mut p = Some(p);
                    let mut entry = None;
                    let lag = cyc as i64 - self.irq_t;
                    if (lag == 2 || lag == 3) && self.params.int_mdb_pipeline {
                        // The instruction at the accepting boundary still executes (mdb).
                        self.cycle = cyc;
                        if let Err(e) = self.step_one(&mut cyc, steps.as_deref_mut()) {
                            self.cycle = cyc;
                            return Err(e);
                        }
                        entry = Some(if lag == 2 { 3 } else { 2 });
                        self.irq_t = -10;
                        p = self.pending(cyc);
                        if p.is_none() {
                            continue;
                        }
                    }
                    let (n, prio) = p.expect("pending");
                    let pc = self.pc;
                    self.repeating = false;
                    self.stall_next = false;
                    let (c2, pc2) = self.enter(cyc, pc, n + 8, prio, entry);
                    cyc = c2;
                    self.pc = pc2;
                    continue;
                }
                break;
            }
            if cyc >= until || full(&steps) || self.sample_hit {
                break Ok(cyc);
            }
            let mut nxt = (self.next_event().saturating_add(1)).min(until);
            if self.disi_end > cyc {
                nxt = nxt.min(self.disi_end);
            }
            if self.no_int_until > cyc {
                nxt = nxt.min(self.no_int_until);
            }
            if self.irq_hold > cyc {
                nxt = nxt.min(self.irq_hold);
            }
            // Fast path.
            self.resync = false;
            while cyc < nxt {
                self.cycle = cyc;
                if let Err(e) = self.step_one(&mut cyc, steps.as_deref_mut()) {
                    self.cycle = cyc;
                    return Err(e);
                }
                if self.resync || full(&steps) {
                    break;
                }
            }
            if full(&steps) || self.sample_hit {
                break Ok(cyc);
            }
        };
        self.cycle = cyc;
        self.pwm_catch_up(cyc);
        res
    }
}

/// Where a bit operation writes back.
enum BitDst {
    F(u16),
    Reg(u8, bool),
    Mem(u16, bool),
}

/// Merge a byte or word write into a word.
fn merge(old: u16, v: u16, a: u16, b: bool) -> u16 {
    if !b {
        v
    } else if a & 1 == 1 {
        (old & 0xFF) | (v << 8)
    } else {
        (old & 0xFF00) | (v & 0xFF)
    }
}

/// W registers written by `i` as a register-direct destination or a
/// modified destination pointer (bit mask).
fn dst_regs(i: &Ins) -> u32 {
    let mut r = 0u32;
    let mut dmode = |qm: Mode, d: u8, movd: bool| match qm {
        Mode::Direct => {
            r |= 1 << d;
            if movd {
                r |= 1 << (d + 1);
            }
        }
        Mode::PostDec | Mode::PostInc | Mode::PreDec | Mode::PreInc => r |= 1 << d,
        _ => {}
    };
    match i.form {
        Form::WbWsWd | Form::MovWsWd | Form::WsWd | Form::Wd | Form::Tblrd => {
            dmode(i.dst_mode, i.wd, false)
        }
        Form::Tblwt | Form::MovdWr => {
            if i.dst_mode != Mode::Direct {
                dmode(i.dst_mode, i.wd, false);
            } else {
                r |= 3 << i.wd;
            }
        }
        Form::MovdRd | Form::MulW => r |= 3 << i.wd,
        Form::Lit10Wn
        | Form::MovFWn
        | Form::MovLit16
        | Form::MovLit8
        | Form::MovOffRd
        | Form::Retlw => r |= 1 << i.wd,
        Form::FWreg | Form::MovF => {
            if !i.to_file {
                r |= 1;
            }
        }
        Form::F if i.op == Op::Mul => r |= 0b1100,
        Form::Div => r |= 0b11,
        Form::Exch => r |= 1 << i.ws | 1 << i.wd,
        Form::ShiftLit | Form::ShiftReg => r |= 1 << i.wd,
        Form::BitWs if matches!(i.op, Op::Bset | Op::Bclr | Op::Btg | Op::Btsts) => {
            dmode(i.src_mode.unwrap_or(Mode::Direct), i.ws, false)
        }
        Form::BitWsWb if i.op == Op::Bsw => dmode(i.src_mode.unwrap_or(Mode::Direct), i.ws, false),
        Form::Swap => r |= 1 << i.ws,
        _ if matches!(i.op, Op::Lnk | Op::Ulnk) => r |= 0xC000,
        _ if i.op == Op::PopS => r |= 0xF,
        _ => {}
    }
    r
}

/// W registers `i` uses as an indirect source address (bit mask).
fn src_addr_regs(i: &Ins) -> u32 {
    let mut r = 0u32;
    let smode = |r: &mut u32, pm: Option<Mode>, s: u8, wb: Option<u8>| {
        if let Some(pm) = pm {
            if pm != Mode::Direct {
                *r |= 1 << s;
                if let (Mode::Indexed, Some(wb)) = (pm, wb) {
                    *r |= 1 << wb;
                }
            }
        }
    };
    match i.form {
        Form::WbWsWd
        | Form::WsWd
        | Form::CpWs
        | Form::CpWbWs
        | Form::Tblrd
        | Form::Tblwt
        | Form::MovdRd
        | Form::BitWs
        | Form::BitWsWb
        | Form::MulW => smode(&mut r, i.src_mode, i.ws, None),
        Form::MovWsWd => smode(&mut r, i.src_mode, i.ws, Some(i.wb)),
        Form::MovOffRd => r |= 1 << i.ws,
        _ => {}
    }
    r
}

/// Per program word: the instruction stalls one cycle when entered
/// sequentially after one that writes a W register it uses as an address.
fn find_stalls(code: &[Result<Ins, u32>]) -> Vec<bool> {
    let at = |pc: u32| code.get((pc / 2) as usize).and_then(|r| r.as_ref().ok());
    (0..code.len() as u32)
        .map(|k| {
            let pc = 2 * k;
            let Some(i) = at(pc) else { return false };
            let reads = src_addr_regs(i);
            if reads == 0 {
                return false;
            }
            let prev = [2u32, 4].iter().find_map(|&back| {
                let p = pc.checked_sub(back)?;
                let pi = at(p)?;
                (p + 2 * u32::from(pi.word_count) == pc).then_some(pi)
            });
            let Some(p) = prev else { return false };
            let no_fall = matches!(
                p.op,
                Op::Bra
                    | Op::Goto
                    | Op::Call
                    | Op::Rcall
                    | Op::Return
                    | Op::Retfie
                    | Op::Retlw
                    | Op::Reset
                    | Op::Break
            ) && p.form != Form::BraCond;
            !no_fall && dst_regs(p) & reads != 0
        })
        .collect()
}
