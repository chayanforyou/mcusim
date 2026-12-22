//! Peripherals: ports, TMR0/1/2, CCP (capture, compare, PWM), ADC, data
//! EEPROM and program memory reads, USART, external and change interrupts.

use crate::core::{Pic, INTCON, OPTION, TMR0};
use crate::device::{Device, Field};
use crate::io::{analog_config, AnalogSel, Drive};
use std::collections::VecDeque;
use std::sync::Arc;

/// Register addresses and fields a device has, resolved once.
#[derive(Clone, Debug)]
pub(crate) struct Regs {
    pub analog: AnalogSel,
    pub pcfg: Option<Field>,
    pub analog_select: Option<Field>,
    pub ansel: Option<u16>,
    pub anselh: Option<u16>,
    /// Pin index of AN0..AN13.
    pub an_pins: Vec<Option<usize>>,
    /// Comparator mode field and its input pins (CIN+/CIN-, or RA0–RA3).
    pub comparator_mode: Option<Field>,
    pub comp_pins: Vec<usize>,
    pub wpu: Option<u16>,
    pub wpu_port: Option<usize>,
    /// Interrupt-on-change: port, enable register (None = RB7:4).
    pub ioc_port: Option<usize>,
    pub ioc: Option<u16>,
    pub int_pin: Option<usize>,
    pub t0cki: Option<usize>,
    pub t1cki: Option<usize>,
    pub t1g: Option<usize>,
    pub t1con: Option<u16>,
    pub tmr1l: Option<u16>,
    pub tmr1h: Option<u16>,
    pub tmr1ge: Option<Field>,
    pub t1ginv: Option<Field>,
    pub t2con: Option<u16>,
    pub tmr2: Option<u16>,
    pub pr2: Option<u16>,
    pub tmr1if: Option<Field>,
    pub tmr2if: Option<Field>,
    pub ccp: Vec<Ccp>,
    pub adcon0: Option<u16>,
    pub adc_go: Option<Field>,
    pub adon: Option<Field>,
    pub adc_channel: Option<Field>,
    pub adfm: Option<Field>,
    pub adcs: Option<Field>,
    pub adcs2: Option<Field>,
    pub vcfg: Option<Field>,
    pub vcfg1: Option<Field>,
    pub adresh: Option<u16>,
    pub adresl: Option<u16>,
    pub adif: Option<Field>,
    pub vref_pin: Option<usize>,
    pub eecon1: Option<u16>,
    pub eecon2: Option<u16>,
    pub eedata: Option<u16>,
    pub eedath: Option<u16>,
    pub eeadr: Option<u16>,
    pub eeadrh: Option<u16>,
    pub eeif: Option<Field>,
    pub pmcon1: Option<u16>,
    pub txsta: Option<u16>,
    pub rcsta: Option<u16>,
    pub spbrg: Option<u16>,
    pub spbrgh: Option<u16>,
    pub baudctl: Option<u16>,
    pub txreg: Option<u16>,
    pub rcreg: Option<u16>,
    pub txif: Option<Field>,
    pub rcif: Option<Field>,
    pub tx_pin: Option<usize>,
    pub rx_pin: Option<usize>,
}

/// A CCP module.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Ccp {
    pub control: u16,
    pub reg_low: u16,
    pub reg_high: u16,
    pub flag: Option<Field>,
    pub pin: Option<usize>,
    /// The compare special event also starts an A/D conversion.
    pub starts_adc: bool,
}

/// State of one CCP module.
#[derive(Clone, Copy, Debug, Default)]
struct CcpState {
    /// PWM: oscillator period at which the output falls this period.
    fall: Option<u64>,
    /// Capture: last pin level; edges counted for the /4 and /16 modes.
    last: bool,
    edges: u8,
    /// Compare: output level driven by the module (modes 8, 9).
    out: Option<bool>,
}

#[derive(Clone, Debug, Default)]
struct Tx {
    /// Frame bits, LSB first (start, data, [9th], stop).
    bits: u16,
    count: u8,
    /// Oscillator period of the frame's start and the bit time.
    start: u64,
    bit: u64,
    byte: u8,
}

#[derive(Clone, Debug, Default)]
struct Rx {
    start: u64,
    bit: u64,
    data: u16,
    next: u8,
    count: u8,
}

/// Peripheral state.
#[derive(Clone, Debug)]
pub(crate) struct Periph {
    /// Shared and immutable, so handlers can hold it while mutating the device.
    pub regs: Arc<Regs>,
    hooked: Vec<bool>,
    /// Port pins in pin order: (port index, bit).
    pub pins: Vec<(usize, u8)>,
    /// Output latches per port.
    pub latch: Vec<u8>,
    pub drives: Vec<Drive>,
    /// Pins a peripheral drives (USART TX, CCP outputs).
    pub overrides: Vec<Option<Drive>>,
    /// Level an outside circuit holds each pin at; `None` = not connected.
    pub outside_levels: Vec<Option<bool>>,
    /// Pin voltages for the ADC.
    pub analog: Vec<f64>,
    /// Supply voltage.
    pub vdd: f64,
    t0_pre: u32,
    t0_inhibit: u8,
    t0_last: bool,
    t1_pre: u32,
    t1_last: bool,
    /// TMR1 does not count in the cycle T1CON is written.
    t1_skip: bool,
    t2_pre: u32,
    t2_post: u32,
    ccp: Vec<CcpState>,
    /// A/D conversion: (cycle it completes, code).
    adc: Option<(u64, u16)>,
    /// EECON2 unlock sequence: 0 none, 1 after 0x55, 2 after 0xAA.
    ee_seq: u8,
    /// EEPROM write: (cycle it completes, address, data).
    ee_write: Option<(u64, usize, u8)>,
    txbuf: Option<u16>,
    tx: Option<Tx>,
    rx: Option<Rx>,
    rx_fifo: VecDeque<u16>,
    /// Bytes from the serial monitor, sent on the RX line when nothing drives it:
    /// (start oscillator period, byte).
    rx_inject: VecDeque<(u64, u8)>,
    /// Bytes sent: (cycle, byte).
    pub serial: Vec<(u64, u8)>,
    /// Port value last read or written (change interrupt mismatch).
    ioc_last: u8,
    /// A change was seen; it keeps setting the flag until the port is read or written.
    ioc_mismatch: bool,
    /// The change-interrupt port's value, cached between pin updates: it
    /// depends only on pin drives, outside levels and the analog selection
    /// (hooked registers), so `update_pins_at` and `set_input` clear it.
    pub ioc_now: Option<u8>,
    int_last: bool,
}

/// Cycles of the inhibit after a TMR0 write (counted from the writing instruction's own cycle).
const T0_INHIBIT: u8 = 3;

impl Periph {
    pub(crate) fn new(dev: &Device, ram_len: usize) -> Self {
        let pins = dev.pins();
        let index = |func: &str| {
            dev.pin_of(func)
                .and_then(|pb| pins.iter().position(|&q| q == pb))
        };
        let reg = |n: &str| dev.sfr(n);
        let f = |n: &[&str]| dev.field(n);
        let port_of = |name: &str| {
            let a = dev.sfr(name)?;
            dev.ports.iter().position(|p| p.port == a)
        };
        let analog = if dev.field(&["PCFG"]).is_some() {
            AnalogSel::Pcfg
        } else if dev.sfr("ANSEL").is_some() {
            AnalogSel::Ansel
        } else {
            AnalogSel::None
        };
        let cm = dev.field(&["CM"]);
        let comp_pins: Vec<usize> = if cm.is_none() {
            Vec::new()
        } else if dev.sfr("PORTB").is_some() {
            // PIC16F628(A): RA0..RA3 are the comparator inputs.
            (0..4).filter_map(|b| index(&format!("RA{b}"))).collect()
        } else {
            ["CIN+", "CIN-"].iter().filter_map(|n| index(n)).collect()
        };
        let (wpu, wpu_port) = if let Some(a) = reg("WPU") {
            (Some(a), port_of("GPIO"))
        } else if let Some(a) = reg("WPUA") {
            (Some(a), port_of("PORTA"))
        } else if let Some(a) = reg("WPUB") {
            (Some(a), port_of("PORTB"))
        } else {
            (None, port_of("PORTB"))
        };
        let (ioc_port, ioc) = if let Some(a) = reg("IOC") {
            (port_of("GPIO"), Some(a))
        } else if let Some(a) = reg("IOCA") {
            (port_of("PORTA"), Some(a))
        } else if let Some(a) = reg("IOCB") {
            (port_of("PORTB"), Some(a))
        } else {
            (port_of("PORTB"), None)
        };
        let ccps: Vec<Ccp> = (1..=2)
            .filter_map(|k| {
                Some(Ccp {
                    control: reg(&format!("CCP{k}CON"))?,
                    reg_low: reg(&format!("CCPR{k}L"))?,
                    reg_high: reg(&format!("CCPR{k}H"))?,
                    flag: f(&[&format!("CCP{k}IF")]),
                    pin: index(&format!("CCP{k}")).or_else(|| {
                        if k == 1 {
                            index("P1A")
                        } else {
                            None
                        }
                    }),
                    starts_adc: false,
                })
            })
            .collect();
        let mut ccp = ccps;
        // Assumed: the last CCP module's special event starts the ADC (CCP2 on
        // the 16F87xA/88x, CCP1 on single-CCP parts with an ADC).
        if dev.sfr("ADCON0").is_some() {
            if let Some(c) = ccp.last_mut() {
                c.starts_adc = true;
            }
        }
        let r = Regs {
            analog,
            pcfg: f(&["PCFG"]),
            analog_select: f(&["ANS"]),
            ansel: reg("ANSEL"),
            anselh: reg("ANSELH"),
            an_pins: (0..14).map(|k| index(&format!("AN{k}"))).collect(),
            comparator_mode: cm,
            comp_pins,
            wpu,
            wpu_port,
            ioc_port,
            ioc,
            int_pin: index("INT"),
            t0cki: index("T0CKI"),
            t1cki: index("T1CKI"),
            t1g: index("T1G"),
            t1con: reg("T1CON"),
            tmr1l: reg("TMR1L"),
            tmr1h: reg("TMR1H"),
            tmr1ge: f(&["TMR1GE"]),
            t1ginv: f(&["T1GINV"]),
            t2con: reg("T2CON"),
            tmr2: reg("TMR2"),
            pr2: reg("PR2"),
            tmr1if: f(&["TMR1IF"]),
            tmr2if: f(&["TMR2IF"]),
            ccp,
            adcon0: reg("ADCON0"),
            adc_go: f(&["GO_nDONE", "GO"]),
            adon: f(&["ADON"]),
            adc_channel: f(&["CHS"]),
            adfm: f(&["ADFM"]),
            adcs: f(&["ADCS"]),
            adcs2: f(&["ADCS2"]),
            vcfg: f(&["VCFG", "VCFG0"]),
            vcfg1: f(&["VCFG1"]),
            adresh: reg("ADRESH").or_else(|| reg("ADRES")),
            adresl: reg("ADRESL"),
            adif: f(&["ADIF"]),
            vref_pin: index("Vref")
                .or_else(|| index("VREF+"))
                .or_else(|| index("AN3")),
            eecon1: reg("EECON1"),
            eecon2: reg("EECON2"),
            eedata: reg("EEDATA").or_else(|| reg("EEDAT")),
            eedath: reg("EEDATH"),
            eeadr: reg("EEADR"),
            eeadrh: reg("EEADRH"),
            eeif: f(&["EEIF"]),
            pmcon1: reg("PMCON1"),
            txsta: reg("TXSTA"),
            rcsta: reg("RCSTA"),
            spbrg: reg("SPBRG"),
            spbrgh: reg("SPBRGH"),
            baudctl: reg("BAUDCTL"),
            txreg: reg("TXREG"),
            rcreg: reg("RCREG"),
            txif: f(&["TXIF"]),
            rcif: f(&["RCIF"]),
            tx_pin: index("TX"),
            rx_pin: index("RX"),
        };
        let mut hooked = vec![false; ram_len];
        let mut hook = |a: Option<u16>| {
            if let Some(a) = a {
                hooked[usize::from(a)] = true;
            }
        };
        hook(Some(TMR0));
        hook(Some(OPTION));
        for p in &dev.ports {
            hook(Some(p.port));
            hook(Some(p.tris));
        }
        for a in [
            r.tmr1l, r.tmr1h, r.t1con, r.t2con, r.tmr2, r.adcon0, r.eecon1, r.eecon2, r.pmcon1,
            r.txreg, r.rcreg, r.rcsta, r.txsta, r.ansel, r.anselh, r.wpu,
        ] {
            hook(a);
        }
        for c in &r.ccp {
            hook(Some(c.control));
        }
        if let Some(c) = r.comparator_mode {
            hook(Some(c.addr));
        }
        if let Some(c) = r.pcfg {
            hook(Some(c.addr));
        }
        let n = pins.len();
        // Pin sets are u64 bitmasks (see `analog_pins`).
        assert!(n <= 64, "more than 64 port pins");
        Self {
            hooked,
            latch: vec![0; dev.ports.len()],
            drives: vec![Drive::Float; n],
            overrides: vec![None; n],
            outside_levels: vec![None; n],
            analog: vec![0.0; n],
            vdd: 5.0,
            ccp: vec![CcpState::default(); r.ccp.len()],
            regs: Arc::new(r),
            pins,
            t0_pre: 0,
            t0_inhibit: 0,
            t0_last: false,
            t1_pre: 0,
            t1_last: false,
            t1_skip: false,
            t2_pre: 0,
            t2_post: 0,
            adc: None,
            ee_seq: 0,
            ee_write: None,
            txbuf: None,
            tx: None,
            rx: None,
            rx_fifo: VecDeque::new(),
            rx_inject: VecDeque::new(),
            serial: Vec::new(),
            ioc_last: 0,
            ioc_mismatch: false,
            ioc_now: None,
            int_last: false,
        }
    }

    pub(crate) fn pin_count(&self) -> usize {
        self.pins.len()
    }

    pub(crate) fn is_hooked(&self, a: u16) -> bool {
        self.hooked[usize::from(a)]
    }

    /// Reset peripheral state (registers are reset by the core).
    pub(crate) fn reset(&mut self) {
        let keep = (
            self.outside_levels.clone(),
            self.analog.clone(),
            self.vdd,
            std::mem::take(&mut self.serial),
        );
        self.latch.iter_mut().for_each(|l| *l = 0);
        self.overrides.iter_mut().for_each(|o| *o = None);
        self.t0_pre = 0;
        self.t0_inhibit = 0;
        self.t1_pre = 0;
        self.t2_pre = 0;
        self.t2_post = 0;
        self.ccp.iter_mut().for_each(|c| *c = CcpState::default());
        self.adc = None;
        self.ee_seq = 0;
        self.ee_write = None;
        self.txbuf = None;
        self.tx = None;
        self.rx = None;
        self.rx_fifo.clear();
        (self.outside_levels, self.analog, self.vdd, self.serial) = keep;
    }

    /// Clear the prescaler when it is assigned to the watchdog (CLRWDT, SLEEP).
    pub(crate) fn clear_wdt_prescaler(&mut self, option: u8) {
        if option & 0x08 != 0 {
            self.t0_pre = 0;
        }
    }
}

impl Pic {
    pub(crate) fn field_val(&self, f: Option<Field>) -> u8 {
        f.map_or(0, |f| {
            self.ram[usize::from(f.addr)] >> f.bit & ((1u16 << f.width) - 1) as u8
        })
    }

    fn set_field(&mut self, f: Option<Field>, on: bool) {
        if let Some(f) = f {
            let r = &mut self.ram[usize::from(f.addr)];
            if on {
                *r |= 1 << f.bit;
            } else {
                *r &= !(1 << f.bit);
            }
        }
    }

    fn reg(&self, a: Option<u16>) -> u8 {
        a.map_or(0, |a| self.ram[usize::from(a)])
    }

    fn port_index(&self, a: u16) -> Option<usize> {
        self.device.ports.iter().position(|p| p.port == a)
    }

    pub(crate) fn read_hook(&mut self, a: u16) -> u8 {
        if let Some(k) = self.port_index(a) {
            let v = self.read_port(k);
            if Some(k) == self.periph.regs.ioc_port {
                self.periph.ioc_last = v;
                self.periph.ioc_mismatch = false;
            }
            return v;
        }
        if Some(a) == self.periph.regs.rcreg {
            let v = self.periph.rx_fifo.pop_front().unwrap_or(0);
            let rx9d = v >> 8 & 1 == 1;
            if let Some(rc) = self.periph.regs.rcsta {
                let r = &mut self.ram[usize::from(rc)];
                *r = (*r & !1) | u8::from(rx9d);
            }
            if self.periph.rx_fifo.is_empty() {
                let f = self.periph.regs.rcif;
                self.set_field(f, false);
            }
            return v as u8;
        }
        self.ram[usize::from(a)]
    }

    pub(crate) fn write_hook(&mut self, a: u16, old: u8, new: u8, v: u8) {
        let i = usize::from(a);
        if let Some(k) = self.port_index(a) {
            self.periph.latch[k] = v;
            if Some(k) == self.periph.regs.ioc_port {
                // Writing the port also ends a change mismatch (it reads the pins).
                self.periph.ioc_last = self.read_port(k);
                self.periph.ioc_mismatch = false;
            }
            self.update_pins_after_write();
            return;
        }
        self.ram[i] = new;
        let r = Arc::clone(&self.periph.regs);
        if a == TMR0 {
            self.periph.t0_inhibit = T0_INHIBIT;
            if self.ram[usize::from(OPTION)] & 0x08 == 0 {
                self.periph.t0_pre = 0;
            }
        } else if Some(a) == r.tmr1l || Some(a) == r.tmr1h {
            self.periph.t1_pre = 0;
        } else if Some(a) == r.t1con {
            self.periph.t1_skip = true;
        } else if Some(a) == r.t2con || Some(a) == r.tmr2 {
            self.periph.t2_pre = 0;
            self.periph.t2_post = 0;
        } else if Some(a) == r.adcon0 {
            let go = r.adc_go.map_or(0, |f| 1 << f.bit);
            if new & go != 0 && old & go == 0 && self.field_val(r.adon) == 1 {
                self.adc_start();
            } else if new & go == 0 {
                self.periph.adc = None;
            }
        } else if Some(a) == r.eecon2 {
            self.periph.ee_seq = match (v, self.periph.ee_seq) {
                (0x55, _) => 1,
                (0xAA, 1) => 2,
                _ => 0,
            };
        } else if Some(a) == r.eecon1 || Some(a) == r.pmcon1 {
            self.eecon1_written(a, old, new);
        } else if Some(a) == r.txreg {
            let tx9d = u16::from(self.reg(r.txsta) & 1);
            self.periph.txbuf = Some(u16::from(v) | tx9d << 8);
            let f = r.txif;
            self.set_field(f, false);
        } else if Some(a) == r.rcsta {
            // Clearing CREN clears an overrun.
            if new & 0x10 == 0 {
                self.ram[i] &= !0x02;
                self.periph.rx = None;
            }
        }
        if let Some(k) = r.ccp.iter().position(|c| c.control == a) {
            self.ccp_mode_written(k, old, new);
        }
        self.update_pins_after_write();
    }

    fn update_pins_after_write(&mut self) {
        // The write lands at the end of the instruction's first cycle.
        self.update_pins_at(self.cycle * 4 + 4);
    }

    // ---------------------------------------------------------------- per cycle

    /// Advance the peripherals over cycle `self.cycle`; `sleeping` stops the
    /// clocks derived from the oscillator.
    pub(crate) fn periph_cycle(&mut self, sleeping: bool) {
        let t = self.cycle * 4;
        if !sleeping {
            self.tmr0_cycle();
            self.tmr2_cycle(t);
            self.usart_cycle(t);
        }
        self.tmr1_cycle(sleeping);
        self.ccp_cycle(t);
        self.adc_cycle();
        self.eeprom_cycle();
        self.change_cycle();
    }

    /// Nothing advances while asleep: no conversion, EEPROM write or PWM edge
    /// pending, and TMR1 not counting an external clock (see `skip_idle_sleep`).
    pub(crate) fn sleep_idle(&self) -> bool {
        let t1_external = self
            .periph
            .regs
            .t1con
            .is_some_and(|a| self.ram[usize::from(a)] & 0x03 == 0x03);
        self.periph.adc.is_none()
            && self.periph.ee_write.is_none()
            && self.periph.ccp.iter().all(|c| c.fall.is_none())
            && !t1_external
    }

    fn tmr0_cycle(&mut self) {
        let opt = self.ram[usize::from(OPTION)];
        let tick = if opt & 0x20 == 0 {
            true
        } else {
            // T0CKI: rising edge, or falling with T0SE.
            let lvl = self.periph.regs.t0cki.is_some_and(|k| self.level(k));
            let edge = if opt & 0x10 == 0 {
                lvl && !self.periph.t0_last
            } else {
                !lvl && self.periph.t0_last
            };
            self.periph.t0_last = lvl;
            edge
        };
        if self.periph.t0_inhibit > 0 {
            self.periph.t0_inhibit -= 1;
            return;
        }
        if !tick {
            return;
        }
        if opt & 0x08 == 0 {
            self.periph.t0_pre += 1;
            if self.periph.t0_pre < 2 << (opt & 7) {
                return;
            }
            self.periph.t0_pre = 0;
        }
        let v = self.ram[usize::from(TMR0)].wrapping_add(1);
        self.ram[usize::from(TMR0)] = v;
        if v == 0 {
            self.ram[usize::from(INTCON)] |= 0x04;
        }
    }

    fn tmr1_cycle(&mut self, sleeping: bool) {
        let regs = &self.periph.regs;
        let (Some(con), Some(lo), Some(hi)) = (regs.t1con, regs.tmr1l, regs.tmr1h) else {
            return;
        };
        let control = self.ram[usize::from(con)];
        if control & 1 == 0 || std::mem::take(&mut self.periph.t1_skip) {
            return;
        }
        let external = control & 0x02 != 0;
        if sleeping && !external {
            return;
        }
        let tick = if external {
            let clock_level = regs.t1cki.is_some_and(|k| self.level(k));
            let edge = clock_level && !self.periph.t1_last;
            self.periph.t1_last = clock_level;
            edge
        } else {
            true
        };
        // Gate: counts while T1G is low (high with T1GINV).
        if self.field_val(regs.tmr1ge) == 1 {
            let gate_level = regs.t1g.is_some_and(|k| self.level(k));
            if gate_level != (self.field_val(regs.t1ginv) == 1) {
                return;
            }
        }
        if !tick {
            return;
        }
        self.periph.t1_pre += 1;
        if self.periph.t1_pre < 1 << (control >> 4 & 3) {
            return;
        }
        self.periph.t1_pre = 0;
        let v = (u16::from(self.ram[usize::from(hi)]) << 8 | u16::from(self.ram[usize::from(lo)]))
            .wrapping_add(1);
        self.ram[usize::from(lo)] = v as u8;
        self.ram[usize::from(hi)] = (v >> 8) as u8;
        if v == 0 {
            let flag = self.periph.regs.tmr1if;
            self.set_field(flag, true);
        }
        self.ccp_compare(v);
    }

    fn tmr2_cycle(&mut self, t: u64) {
        let r = &self.periph.regs;
        let (Some(con), Some(tmr), Some(pr)) = (r.t2con, r.tmr2, r.pr2) else {
            return;
        };
        let c = self.ram[usize::from(con)];
        if c & 0x04 == 0 {
            return;
        }
        let ps = [1, 4, 16, 16][usize::from(c & 3)];
        self.periph.t2_pre += 1;
        if self.periph.t2_pre < ps {
            return;
        }
        self.periph.t2_pre = 0;
        if self.ram[usize::from(tmr)] == self.ram[usize::from(pr)] {
            self.ram[usize::from(tmr)] = 0;
            self.periph.t2_post += 1;
            if self.periph.t2_post > u32::from(c >> 3 & 0xF) {
                self.periph.t2_post = 0;
                let f = self.periph.regs.tmr2if;
                self.set_field(f, true);
            }
            self.pwm_period(t + 4, ps);
        } else {
            self.ram[usize::from(tmr)] = self.ram[usize::from(tmr)].wrapping_add(1);
        }
    }

    /// A PWM period starts at oscillator period `t` (TMR2 reset).
    fn pwm_period(&mut self, t: u64, ps: u32) {
        let period = 4 * (u64::from(self.reg(self.periph.regs.pr2)) + 1);
        for k in 0..self.periph.regs.ccp.len() {
            let c = self.periph.regs.ccp[k];
            let con = self.ram[usize::from(c.control)];
            if con & 0x0C != 0x0C {
                continue;
            }
            // Duty latched: CCPRxH ← CCPRxL.
            let rl = self.ram[usize::from(c.reg_low)];
            self.ram[usize::from(c.reg_high)] = rl;
            let duty = u64::from(rl) << 2 | u64::from(con >> 4 & 3);
            let Some(pin) = c.pin else { continue };
            let on = duty > 0;
            self.set_override_at(pin, Some(if on { Drive::High } else { Drive::Low }), t);
            self.periph.ccp[k].fall = (on && duty < period).then_some(t + duty * u64::from(ps));
        }
    }

    fn ccp_cycle(&mut self, t: u64) {
        for k in 0..self.periph.regs.ccp.len() {
            let c = self.periph.regs.ccp[k];
            let mode = self.ram[usize::from(c.control)] & 0x0F;
            if mode >= 0x0C {
                if let (Some(fall), Some(pin)) = (self.periph.ccp[k].fall, c.pin) {
                    if fall < t + 4 {
                        self.periph.ccp[k].fall = None;
                        self.set_override_at(pin, Some(Drive::Low), fall.max(t));
                    }
                }
            } else if (4..=7).contains(&mode) {
                let Some(pin) = c.pin else { continue };
                let lvl = self.level(pin);
                let s = &mut self.periph.ccp[k];
                let edge = match mode {
                    4 => s.last && !lvl,
                    _ => !s.last && lvl,
                };
                s.last = lvl;
                if !edge {
                    continue;
                }
                let every = match mode {
                    6 => 4,
                    7 => 16,
                    _ => 1,
                };
                s.edges += 1;
                if s.edges < every {
                    continue;
                }
                s.edges = 0;
                let (lo, hi) = (
                    self.reg(self.periph.regs.tmr1l),
                    self.reg(self.periph.regs.tmr1h),
                );
                self.ram[usize::from(c.reg_low)] = lo;
                self.ram[usize::from(c.reg_high)] = hi;
                self.set_field(c.flag, true);
            }
        }
    }

    /// Compare modes: TMR1 reached `v`.
    fn ccp_compare(&mut self, v: u16) {
        for k in 0..self.periph.regs.ccp.len() {
            let c = self.periph.regs.ccp[k];
            let mode = self.ram[usize::from(c.control)] & 0x0F;
            if !(8..=0x0B).contains(&mode) {
                continue;
            }
            let ccpr = u16::from(self.ram[usize::from(c.reg_high)]) << 8
                | u16::from(self.ram[usize::from(c.reg_low)]);
            if ccpr != v {
                continue;
            }
            self.set_field(c.flag, true);
            match mode {
                8 | 9 => {
                    if let Some(pin) = c.pin {
                        self.periph.ccp[k].out = Some(mode == 8);
                        let d = if mode == 8 { Drive::High } else { Drive::Low };
                        self.set_override_at(pin, Some(d), self.cycle * 4 + 4);
                    }
                }
                0x0B => {
                    if let (Some(lo), Some(hi)) = (self.periph.regs.tmr1l, self.periph.regs.tmr1h) {
                        self.ram[usize::from(lo)] = 0;
                        self.ram[usize::from(hi)] = 0;
                    }
                    if c.starts_adc && self.field_val(self.periph.regs.adon) == 1 {
                        let go = self.periph.regs.adc_go;
                        self.set_field(go, true);
                        self.adc_start();
                    }
                }
                _ => {}
            }
        }
    }

    fn ccp_mode_written(&mut self, k: usize, old: u8, new: u8) {
        let c = self.periph.regs.ccp[k];
        let Some(pin) = c.pin else { return };
        if old & 0x0F == new & 0x0F {
            return;
        }
        let mode = new & 0x0F;
        self.periph.ccp[k] = CcpState::default();
        let (port, bit) = self.periph.pins[pin];
        let output = self.ram[usize::from(self.device.ports[port].tris)] >> bit & 1 == 0;
        let d = match mode {
            // Compare: the pin starts at the opposite of what the match drives.
            8 => Some(Drive::Low),
            9 => Some(Drive::High),
            0x0C..=0x0F => Some(Drive::Low),
            _ => None,
        };
        let t = self.cycle * 4 + 4;
        self.set_override_at(pin, d.filter(|_| output), t);
    }

    fn set_override_at(&mut self, pin: usize, d: Option<Drive>, t: u64) {
        // A peripheral drives its pin only while TRIS makes it an output.
        let (port, bit) = self.periph.pins[pin];
        let output = self.ram[usize::from(self.device.ports[port].tris)] >> bit & 1 == 0;
        self.periph.overrides[pin] = d.filter(|_| output);
        self.update_pins_at(t);
    }

    // ---------------------------------------------------------------- ADC

    /// TAD in oscillator periods, or `None` for the internal RC clock.
    fn tad(&self) -> Option<u64> {
        let r = &self.periph.regs;
        let cs = self.field_val(r.adcs);
        let width = r.adcs.map_or(0, |f| f.width);
        let code = if width >= 3 {
            cs
        } else {
            cs | self.field_val(r.adcs2) << 2
        };
        match code & 7 {
            0 => Some(2),
            1 => Some(8),
            2 => Some(32),
            4 => Some(4),
            5 => Some(16),
            6 => Some(64),
            _ => None,
        }
    }

    fn adc_start(&mut self) {
        let r = Arc::clone(&self.periph.regs);
        let ch = usize::from(self.field_val(r.adc_channel));
        let vin = r
            .an_pins
            .get(ch)
            .copied()
            .flatten()
            .map_or(0.0, |k| self.periph.analog[k]);
        let pin_v = |k: Option<usize>| k.map_or(0.0, |k| self.periph.analog[k]);
        let (mut hi, mut lo) = (self.periph.vdd, 0.0);
        match r.analog {
            AnalogSel::Pcfg => {
                let mode = self.field_val(r.pcfg);
                let mode = if r.pcfg.map_or(0, |f| f.width) == 3 {
                    mode & 7
                } else {
                    mode
                };
                let (_, vp, vn) = analog_config(mode);
                if vp {
                    hi = pin_v(r.an_pins[3]);
                }
                if vn {
                    lo = pin_v(r.an_pins[2]);
                }
            }
            _ => {
                if self.field_val(r.vcfg) == 1 {
                    hi = pin_v(r.vref_pin);
                }
                if self.field_val(r.vcfg1) == 1 {
                    lo = pin_v(r.an_pins[2]);
                }
            }
        }
        let bits = if r.adresl.is_some() { 10 } else { 8 };
        // code = V / Vref * (2^n - 1), truncated: the MPLAB simulator's transfer function.
        let top = f64::from((1u32 << bits) - 1);
        let code = if hi > lo {
            ((vin - lo) / (hi - lo) * top).floor().clamp(0.0, top) as u16
        } else {
            0
        };
        // GO clears 11 TAD (10-bit) or 9 TAD (8-bit) after it is set, as in
        // the MPLAB simulator.
        let n = if bits == 10 { 11 } else { 9 };
        let cycles = match self.tad() {
            Some(tad) => (n * tad).div_ceil(4),
            None => (n as f64 * self.params.adc_frc * self.fcy()).ceil() as u64,
        };
        self.periph.adc = Some((self.cycle + cycles, code));
        if self.stop_on_sample {
            self.sample_hit = true;
        }
    }

    /// Re-take the pending conversion's sample (after the caller updated the analog inputs).
    pub fn resample(&mut self) {
        if let Some((done, _)) = self.periph.adc {
            self.adc_start();
            self.sample_hit = false;
            if let Some(a) = self.periph.adc.as_mut() {
                a.0 = done;
            }
        }
    }

    fn adc_cycle(&mut self) {
        let Some((done, code)) = self.periph.adc else {
            return;
        };
        // GO clears and the result lands in cycle `done` (as the MPLAB simulator stamps it).
        if self.cycle < done {
            return;
        }
        self.periph.adc = None;
        let r = Arc::clone(&self.periph.regs);
        if let Some(lo) = r.adresl {
            let (h, l) = if self.field_val(r.adfm) == 1 {
                ((code >> 8) as u8, code as u8)
            } else {
                ((code >> 2) as u8, ((code & 3) << 6) as u8)
            };
            self.ram[usize::from(lo)] = l;
            if let Some(hi) = r.adresh {
                self.ram[usize::from(hi)] = h;
            }
        } else if let Some(hi) = r.adresh {
            self.ram[usize::from(hi)] = code as u8;
        }
        self.set_field(r.adc_go, false);
        self.set_field(r.adif, true);
    }

    // ---------------------------------------------------------------- EEPROM

    fn eecon1_written(&mut self, a: u16, old: u8, new: u8) {
        let r = Arc::clone(&self.periph.regs);
        let i = usize::from(a);
        let pm = Some(a) == r.pmcon1 || new & 0x80 != 0 && r.eedath.is_some();
        // RD: read at once, RD clears.
        if new & 0x01 != 0 && old & 0x01 == 0 {
            if pm {
                let (adr, adrh, dat, dath) = if Some(a) == r.pmcon1 {
                    let d = &self.device;
                    (
                        d.sfr("PMADRL"),
                        d.sfr("PMADRH"),
                        d.sfr("PMDATL"),
                        d.sfr("PMDATH"),
                    )
                } else {
                    (r.eeadr, r.eeadrh, r.eedata, r.eedath)
                };
                let addr = u16::from(self.reg(adrh)) << 8 | u16::from(self.reg(adr));
                let w = self.prog_word(addr);
                if let Some(d) = dat {
                    self.ram[usize::from(d)] = w as u8;
                }
                if let Some(d) = dath {
                    self.ram[usize::from(d)] = (w >> 8) as u8;
                }
            } else if let Some(d) = r.eedata {
                let addr = usize::from(self.reg(r.eeadr)) % self.eeprom.len().max(1);
                self.ram[usize::from(d)] = self.eeprom.get(addr).copied().unwrap_or(0);
            }
            self.ram[i] &= !0x01;
        }
        // WR: only right after the 55h/AAh sequence and with WREN.
        if new & 0x02 != 0 && old & 0x02 == 0 {
            let unlocked = self.periph.ee_seq == 2 && new & 0x04 != 0;
            if !unlocked || pm || self.eeprom.is_empty() {
                if pm && unlocked {
                    self.warn("program memory writes are not modelled".into());
                }
                self.ram[i] &= !0x02;
            } else {
                let addr = usize::from(self.reg(r.eeadr)) % self.eeprom.len();
                let data = self.reg(r.eedata);
                let cycles = (self.params.eeprom_write * self.fcy()).round().max(1.0) as u64;
                self.periph.ee_write = Some((self.cycle + cycles, addr, data));
            }
        }
        self.periph.ee_seq = 0;
    }

    fn eeprom_cycle(&mut self) {
        let Some((done, addr, data)) = self.periph.ee_write else {
            return;
        };
        if self.cycle + 1 < done {
            return;
        }
        self.periph.ee_write = None;
        self.eeprom[addr] = data;
        if let Some(c) = self.periph.regs.eecon1 {
            self.ram[usize::from(c)] &= !0x02;
        }
        let f = self.periph.regs.eeif;
        self.set_field(f, true);
    }

    // ---------------------------------------------------------------- USART

    /// Bit time in oscillator periods.
    fn baud_tosc(&self) -> u64 {
        let r = &self.periph.regs;
        let brgh = self.reg(r.txsta) & 0x04 != 0;
        let brg16 = self.reg(r.baudctl) & 0x08 != 0;
        let n = u64::from(self.reg(r.spbrg))
            | if brg16 {
                u64::from(self.reg(r.spbrgh)) << 8
            } else {
                0
            };
        let div = match (brg16, brgh) {
            (false, false) => 64,
            (false, true) | (true, false) => 16,
            (true, true) => 4,
        };
        div * (n + 1)
    }

    fn usart_cycle(&mut self, t: u64) {
        let (txsta, rcsta, tx_pin, txif) = {
            let r = &self.periph.regs;
            (r.txsta, r.rcsta, r.tx_pin, r.txif)
        };
        let (Some(txsta), Some(rcsta)) = (txsta, rcsta) else {
            return;
        };
        let (ts, rs) = (self.ram[usize::from(txsta)], self.ram[usize::from(rcsta)]);
        let spen = rs & 0x80 != 0;
        let txen = ts & 0x20 != 0;
        // TX pin: the USART drives it while enabled (idle high).
        if let Some(pin) = tx_pin {
            let want = if spen && txen {
                Some(self.tx_level(t))
            } else {
                None
            };
            if self.periph.overrides[pin].is_some() != want.is_some() && want.is_none() {
                self.periph.overrides[pin] = None;
                self.update_pins_at(t);
            }
            if spen && txen {
                self.tx_cycle(t, pin, ts);
            }
        }
        if spen && txen {
            self.set_field(txif, self.periph.txbuf.is_none());
        }
        if spen && rs & 0x10 != 0 {
            self.rx_cycle(t, rs);
        }
    }

    fn tx_level(&self, t: u64) -> Drive {
        match &self.periph.tx {
            Some(tx) if t >= tx.start => {
                let k = ((t - tx.start) / tx.bit).min(u64::from(tx.count) - 1);
                if tx.bits >> k & 1 == 1 {
                    Drive::High
                } else {
                    Drive::Low
                }
            }
            _ => Drive::High,
        }
    }

    fn tx_cycle(&mut self, t: u64, pin: usize, ts: u8) {
        if self.periph.tx.is_none() {
            if let Some(b) = self.periph.txbuf.take() {
                let nine = ts & 0x40 != 0;
                let data = if nine { b & 0x1FF } else { b & 0xFF };
                let n = if nine { 9 } else { 8 };
                self.periph.tx = Some(Tx {
                    bits: data << 1 | 1 << (n + 1),
                    count: n + 2,
                    start: t + 4,
                    bit: self.baud_tosc(),
                    byte: data as u8,
                });
                if let Some(a) = self.periph.regs.txsta {
                    self.ram[usize::from(a)] &= !0x02; // TRMT
                }
            }
        }
        // Emit every bit edge that falls in this cycle.
        if let Some(tx) = self.periph.tx.clone() {
            let end = tx.start + tx.bit * u64::from(tx.count);
            for k in 0..tx.count {
                let at = tx.start + tx.bit * u64::from(k);
                if at >= t && at < t + 4 {
                    let d = if tx.bits >> k & 1 == 1 {
                        Drive::High
                    } else {
                        Drive::Low
                    };
                    self.periph.overrides[pin] = Some(d);
                    self.update_pins_at(at);
                }
            }
            if end <= t + 4 {
                self.periph.tx = None;
                self.periph.serial.push((self.cycle, tx.byte));
                if let Some(a) = self.periph.regs.txsta {
                    self.ram[usize::from(a)] |= 0x02;
                }
            }
        } else if self.periph.overrides[pin] != Some(Drive::High) {
            self.periph.overrides[pin] = Some(Drive::High);
            self.update_pins_at(t);
        }
    }

    /// Level of the RX line at oscillator period `t`.
    fn rx_level(&mut self, t: u64) -> bool {
        let Some(pin) = self.periph.regs.rx_pin else {
            return true;
        };
        if self.periph.outside_levels[pin].is_some() {
            return self.level(pin);
        }
        // Not connected: the serial monitor's bytes.
        let bit = self.baud_tosc();
        while let Some(&(start, _)) = self.periph.rx_inject.front() {
            if t >= start + 10 * bit {
                self.periph.rx_inject.pop_front();
            } else {
                break;
            }
        }
        match self.periph.rx_inject.front() {
            Some(&(start, b)) if t >= start => {
                let k = (t - start) / bit;
                match k {
                    0 => false,
                    1..=8 => b >> (k - 1) & 1 == 1,
                    _ => true,
                }
            }
            _ => true,
        }
    }

    fn rx_cycle(&mut self, t: u64, rs: u8) {
        let level = self.rx_level(t);
        if self.periph.rx.is_none() {
            if !level {
                let nine = rs & 0x40 != 0;
                self.periph.rx = Some(Rx {
                    start: t,
                    bit: self.baud_tosc(),
                    data: 0,
                    next: 0,
                    count: if nine { 11 } else { 10 },
                });
            }
            return;
        }
        let rx = self.periph.rx.as_mut().unwrap();
        let at = rx.start + rx.bit * u64::from(rx.next) + rx.bit / 2;
        if t < at {
            return;
        }
        let k = rx.next;
        rx.next += 1;
        if k == 0 {
            if level {
                self.periph.rx = None; // false start
            }
            return;
        }
        if k + 1 < rx.count {
            rx.data |= u16::from(level) << (k - 1);
            return;
        }
        // Stop bit.
        let data = rx.data;
        self.periph.rx = None;
        let Some(rc) = self.periph.regs.rcsta else {
            return;
        };
        let r = &mut self.ram[usize::from(rc)];
        if level {
            *r &= !0x04;
        } else {
            *r |= 0x04;
        }
        if self.periph.rx_fifo.len() >= 2 {
            *r |= 0x02;
        } else {
            self.periph.rx_fifo.push_back(data);
            let flag = self.periph.regs.rcif;
            self.set_field(flag, true);
        }
    }

    /// Bytes for the RX pin while nothing outside drives it (serial monitor).
    pub fn send_serial(&mut self, bytes: &[u8]) {
        let bit = self.baud_tosc();
        let mut at = self
            .periph
            .rx_inject
            .back()
            .map_or(self.cycle * 4, |&(s, _)| s + 10 * bit)
            .max(self.cycle * 4);
        for &b in bytes {
            self.periph.rx_inject.push_back((at, b));
            at += 10 * bit;
        }
    }

    /// Bytes the USART sent: (cycle the frame ended, byte).
    pub fn serial_log(&self) -> &[(u64, u8)] {
        &self.periph.serial
    }

    /// Forget logged bytes sent before `cycle`.
    pub fn forget_serial(&mut self, cycle: u64) {
        self.periph.serial.retain(|&(c, _)| c >= cycle);
    }

    // ---------------------------------------------------------------- INT, change

    fn change_cycle(&mut self) {
        // INT pin edge (INTEDG = OPTION bit 6: rising).
        if let Some(k) = self.periph.regs.int_pin {
            let lvl = self.level(k);
            let rising = self.ram[usize::from(OPTION)] & 0x40 != 0;
            if lvl != self.periph.int_last && lvl == rising {
                self.ram[usize::from(INTCON)] |= 0x02;
            }
            self.periph.int_last = lvl;
        }
        // Change on the port's enabled input pins vs the last read.
        if let Some(port) = self.periph.regs.ioc_port {
            let mask = self
                .periph
                .regs
                .ioc
                .map_or(0xF0, |a| self.ram[usize::from(a)]);
            let tris = self.ram[usize::from(self.device.ports[port].tris)];
            let m = mask & tris;
            if m != 0 {
                let now = match self.periph.ioc_now {
                    Some(v) => v,
                    None => *self.periph.ioc_now.insert(self.read_port(port)),
                };
                if (now ^ self.periph.ioc_last) & m != 0 {
                    self.periph.ioc_mismatch = true;
                }
            }
            if self.periph.ioc_mismatch {
                self.ram[usize::from(INTCON)] |= 0x01;
            }
        }
    }
}
