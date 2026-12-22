//! The chip: memories, clock, reset and the run loop.

use std::sync::Arc;

use crate::adc::Adc;
use crate::i2c::{Master, Slave};
use crate::iap::Iap;
use crate::mdu::Mdu;
use crate::pca::Pca;
use crate::pins::{Drive, PINS};
use crate::regs::*;
use crate::spi::Spi;
use crate::timers::Timers;
use crate::uart::Uart;

/// Program flash (bytes).
pub const CODE_SIZE: usize = 0x2000;
/// Data EEPROM (bytes); MOVC sees it right after the program flash.
pub const EEPROM_SIZE: usize = 0x1000;
const XRAM_SIZE: usize = 0x400;
/// The internal low-speed oscillator (Hz), which also runs the wake-up timer.
const IRC32K: f64 = 32768.0;

/// A change of what a pin drives.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PinEvent {
    /// Time (s).
    pub time: f64,
    /// Pin index, as in [`PIN_NAMES`](crate::PIN_NAMES).
    pub pin: usize,
    /// What it drives from now on.
    pub drive: Drive,
}

/// Why the chip starts over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reset {
    PowerOn,
    Watchdog,
    /// IAP_CONTR.SWRST: the clock registers keep their values.
    Software,
}

/// An STC8G1K08A running a program.
#[derive(Clone, Debug)]
pub struct Stc8 {
    pub(crate) pc: u16,
    pub(crate) iram: [u8; 256],
    pub(crate) sfrs: [u8; 128],
    /// XSFR page FEh.
    pub(crate) xsfr: [u8; 256],
    xram: [u8; XRAM_SIZE],
    code: Arc<Vec<u8>>,
    pub(crate) eeprom: Arc<Vec<u8>>,

    /// Frequency of the internal high-speed oscillator (Hz).
    mclk: f64,
    /// CLKDIV at reset.
    clkdiv: u8,
    /// Oscillator periods since power-on.
    pub(crate) now: u64,
    /// Oscillator periods per system clock.
    div: u64,
    /// System clocks before the CPU goes on.
    pub(crate) stall: u32,
    /// The instruction to execute then.
    pub(crate) opcode: Option<u8>,
    pub(crate) reset_due: Option<Reset>,
    fault: Option<String>,
    /// When the wake-up timer ends power-down mode.
    wake_at: Option<u64>,
    /// Clocks left before the watchdog resets the chip.
    pub(crate) watchdog: u32,

    /// Clocks passed that the peripherals have not counted yet, and how many
    /// may pass before something happens in one of them.
    pub(crate) lag: u32,
    pub(crate) quiet: u32,
    /// Something may have changed which interrupt is due.
    pub(crate) irq_check: bool,
    /// Interrupt levels in service (bit k: level k).
    pub(crate) in_service: u8,
    /// The next instruction runs before any interrupt.
    pub(crate) irq_hold: bool,
    /// A request was seen; the next instruction runs before it is served.
    pub(crate) irq_seen: bool,
    /// Progress of the DPS unlocking sequence through TA.
    pub(crate) dps_key: u8,

    pub(crate) timers: Timers,
    pub(crate) uart: Uart,
    pub(crate) adc: Adc,
    pub(crate) pca: Pca,
    pub(crate) spi: Spi,
    pub(crate) i2c: Master,
    pub(crate) i2c_slave: Slave,
    pub(crate) iap: Iap,
    pub(crate) mdu: Mdu,
    /// Clocks into the present period of the clock output (MCLKO).
    pub(crate) clock_out: u8,

    /// Levels applied from outside.
    pub(crate) ext: [Option<bool>; PINS],
    pub(crate) levels: [bool; PINS],
    pub(crate) drives: [Drive; PINS],
    pub(crate) events: Vec<(u64, usize, Drive)>,
    /// Supply voltage, the ADC's reference (V).
    pub vcc: f64,

    /// Stop [`run_until`](Self::run_until) at each ADC sample, so the
    /// caller can bring the pin voltages up to date.
    pub stop_on_sample: bool,
    sample_stop: bool,
    sample_allowed: bool,
}

/// Program flash contents from Intel HEX text (SDCC, Keil, Arduino).
pub fn parse_hex(text: &str) -> Result<Vec<u8>, String> {
    let mut code = vec![0xFF; CODE_SIZE];
    for (addr, bytes) in ihex::parse(text).map_err(|e| e.to_string())? {
        let at = addr as usize;
        code.get_mut(at..at + bytes.len())
            .ok_or_else(|| format!("address 0x{addr:04X} is beyond the 8 KB of flash"))?
            .copy_from_slice(&bytes);
    }
    Ok(code)
}

impl Stc8 {
    /// A chip whose programmer (STC-ISP, stcgal) set the system clock to
    /// `clock` Hz, with program `code` (see [`parse_hex`]).
    ///
    /// The programmer trims the oscillator and CLKDIV together: the
    /// oscillator runs at a multiple of a slow `clock`. The rule here is
    /// the Arduino-STC8 core's; programs that leave CLKDIV alone, or run
    /// above 14.7 MHz, do not depend on it.
    pub fn new(code: Vec<u8>, clock: f64) -> Result<Self, String> {
        if !(0.1e6..=36e6).contains(&clock) {
            return Err(format!("clock {clock} Hz is outside 0.1–36 MHz"));
        }
        if code.len() > CODE_SIZE {
            return Err("the program is larger than the 8 KB of flash".into());
        }
        let clkdiv = if clock <= 14.7e6 {
            (20e6 / clock).ceil() as u8
        } else {
            1
        };
        let mut chip = Self {
            pc: 0,
            iram: [0; 256],
            sfrs: [0; 128],
            xsfr: [0; 256],
            xram: [0; XRAM_SIZE],
            code: Arc::new(code),
            eeprom: Arc::new(vec![0xFF; EEPROM_SIZE]),
            mclk: clock * f64::from(clkdiv),
            clkdiv,
            now: 0,
            div: 1,
            stall: 0,
            opcode: None,
            reset_due: None,
            fault: None,
            wake_at: None,
            watchdog: 0,
            lag: 0,
            quiet: 0,
            irq_check: true,
            in_service: 0,
            irq_hold: false,
            irq_seen: false,
            dps_key: 0,
            timers: Timers::default(),
            uart: Uart::default(),
            adc: Adc::default(),
            pca: Pca::default(),
            spi: Spi::default(),
            i2c: Master::default(),
            i2c_slave: Slave::default(),
            iap: Iap::default(),
            mdu: Mdu::default(),
            clock_out: 0,
            ext: [None; PINS],
            levels: [false; PINS],
            drives: [Drive::Float; PINS],
            events: Vec::new(),
            vcc: 5.0,
            stop_on_sample: false,
            sample_stop: false,
            sample_allowed: false,
        };
        chip.reset(Reset::PowerOn);
        Ok(chip)
    }

    /// Reset values: Reference Manual, chapter 8 (register tables).
    fn reset(&mut self, why: Reset) {
        let clock = [CKSEL, CLKDIV, HIRCCR, IRC32KCR].map(|a| self.xsfr[usize::from(a)]);
        self.pc = 0;
        self.sfrs = [0; 128];
        self.xsfr = [0; 256];
        for (a, v) in [
            (SP, 0x07),
            (PCON, if why == Reset::PowerOn { 0x30 } else { 0x20 }),
            (AUXR, 0x01),
            (P3, 0xFF),
            (P3M1, 0xFC),
            (P5, 0x3F),
            (P5M1, 0x3F),
            (WKTCL, 0xFF),
            (WKTCH, 0x7F),
            (IAP_DATA, 0xFF),
            (SPCTL, 0x04),
            (WDT_CONTR, if why == Reset::Watchdog { 0x80 } else { 0 }),
        ] {
            self.put(a, v);
        }
        for (a, v) in [
            (CLKDIV, self.clkdiv),
            (HIRCCR, 0x80),
            (IRCDB, 0x80),
            (P3IE, 0xFF),
            (P5IE, 0xFF),
            (ADCTIM, 0x2A),
        ] {
            self.xsfr[usize::from(a)] = v;
        }
        if why == Reset::Software {
            for (a, v) in [CKSEL, CLKDIV, HIRCCR, IRC32KCR].into_iter().zip(clock) {
                self.xsfr[usize::from(a)] = v;
            }
        }
        self.set_clock();
        self.stall = 0;
        self.opcode = None;
        self.wake_at = None;
        self.lag = 0;
        self.quiet = 0;
        self.irq_check = true;
        self.in_service = 0;
        self.irq_hold = false;
        self.irq_seen = false;
        self.dps_key = 0;
        self.timers = Timers::default();
        self.uart.reset();
        self.adc.reset();
        self.pca = Pca::default();
        self.spi = Spi::default();
        self.i2c = Master::default();
        self.i2c_slave = Slave::default();
        self.iap = Iap::default();
        self.mdu = Mdu::default();
        self.refresh();
    }

    /// Follow CKSEL and CLKDIV. The chip has no crystal pins: a selected
    /// external clock is ignored (assumed).
    pub(crate) fn set_clock(&mut self) {
        let div = u64::from(self.xsfr[usize::from(CLKDIV)]).max(1);
        self.div = if self.xsfr[usize::from(CKSEL)] & 3 == 3 {
            (self.mclk / IRC32K).round() as u64 * div
        } else {
            div
        };
    }

    /// Time run so far (s).
    pub fn time(&self) -> f64 {
        self.now as f64 / self.mclk
    }

    /// Why the program cannot go on, if so.
    pub fn halted(&self) -> Option<&str> {
        self.fault.as_deref()
    }

    pub(crate) fn stop(&mut self, why: String) {
        self.fault = Some(why);
    }

    /// Keep the EEPROM of `other`: it survives a power cycle.
    pub fn keep_eeprom_of(&mut self, other: &Self) {
        self.eeprom = Arc::clone(&other.eeprom);
    }

    /// Contents of the data EEPROM.
    pub fn eeprom(&self) -> &[u8] {
        &self.eeprom
    }

    /// Program counter.
    pub fn pc(&self) -> u16 {
        self.pc
    }

    /// Internal RAM byte `a`.
    pub fn ram(&self, a: u8) -> u8 {
        self.iram[usize::from(a)]
    }

    /// Set internal RAM byte `a`.
    pub fn set_ram(&mut self, a: u8, v: u8) {
        self.iram[usize::from(a)] = v;
    }

    /// A special function register as the program reads it.
    pub fn register_value(&self, a: u8) -> u8 {
        self.read_sfr(a)
    }

    /// Execute one instruction, without interrupts.
    pub fn step_instruction(&mut self) {
        self.begin();
        while self.advance_cpu() {}
    }

    /// A byte as MOVC and the instruction fetch see it: program flash, then
    /// the EEPROM. Beyond both it reads FFh (assumed).
    pub(crate) fn code_byte(&self, a: u16) -> u8 {
        let a = usize::from(a);
        if a < CODE_SIZE {
            self.code.get(a)
        } else {
            self.eeprom.get(a - CODE_SIZE)
        }
        .copied()
        .unwrap_or(0xFF)
    }

    /// MOVX read: the extended registers if enabled, else the internal
    /// 1 KB. Beyond it there is no bus: FFh (assumed).
    pub(crate) fn read_x(&self, a: u16) -> u8 {
        let [page, low] = a.to_be_bytes();
        if self.sfr(P_SW2) & 0x80 != 0 {
            match page {
                0xFE => return self.read_xsfr(low),
                0xFC if low & 0xF8 == 0xF0 => return self.mdu.read(low),
                _ => {}
            }
        }
        self.xram.get(usize::from(a)).copied().unwrap_or(0xFF)
    }

    /// MOVX write.
    pub(crate) fn write_x(&mut self, a: u16, v: u8) {
        let [page, low] = a.to_be_bytes();
        if self.sfr(P_SW2) & 0x80 != 0 {
            match page {
                0xFE => return self.write_xsfr(low, v),
                0xFC if low & 0xF8 == 0xF0 => {
                    self.settle();
                    return self.mdu.write(low, v);
                }
                _ => {}
            }
        }
        if let Some(b) = self.xram.get_mut(usize::from(a)) {
            *b = v;
        }
    }

    /// Go on with the present instruction by one clock or its execution;
    /// false if there is none.
    #[inline]
    fn advance_cpu(&mut self) -> bool {
        if self.stall > 0 {
            self.stall -= 1;
            self.tick();
        } else if let Some(op) = self.opcode.take() {
            self.execute(op);
        } else {
            return false;
        }
        true
    }

    /// One system clock.
    #[inline]
    fn tick(&mut self) {
        self.now += self.div;
        if self.lag < self.quiet {
            self.lag += 1;
        } else {
            self.settle();
            self.tick_peripherals();
            self.irq_check = true;
            self.quiet = self.quiet_clocks();
        }
    }

    /// Bring the peripherals up to the present, before their registers or
    /// inputs change; the next clock then looks at all of them again.
    pub(crate) fn settle(&mut self) {
        let n = std::mem::take(&mut self.lag);
        self.quiet = 0;
        self.irq_check = true;
        if n == 0 {
            return;
        }
        self.skip_timers(n);
        self.skip_uart(n);
        self.skip_pca(n);
        self.adc.skip(n);
        self.spi.skip(n);
        self.i2c.skip(n);
        self.mdu.skip(n);
        if self.watchdog > 0 && self.watchdog_runs() {
            self.watchdog -= n;
        }
    }

    /// Clocks that may pass before any peripheral has more to do than count.
    fn quiet_clocks(&self) -> u32 {
        let watchdog = if self.watchdog > 0 && self.watchdog_runs() {
            self.watchdog
        } else {
            u32::MAX
        };
        [
            self.timers_due(),
            self.uart_due(),
            self.pca_due(),
            self.adc.due(),
            self.spi.due(),
            self.i2c.due(),
            self.mdu.due(),
            self.clock_out_due(),
            watchdog,
        ]
        .into_iter()
        .fold(u32::MAX, u32::min)
            - 1
    }

    /// One clock of every peripheral.
    fn tick_peripherals(&mut self) {
        self.tick_timers();
        self.tick_uart();
        self.tick_pca();
        self.adc.tick();
        if self.adc.done() {
            self.finish_conversion();
        }
        self.tick_spi();
        self.tick_i2c();
        self.mdu.tick();
        self.tick_clock_out();
        if self.watchdog > 0 && self.watchdog_runs() {
            self.watchdog -= 1;
            if self.watchdog == 0 {
                self.reset_due = Some(Reset::Watchdog);
            }
        }
    }

    pub(crate) fn idle(&self) -> bool {
        self.sfr(PCON) & 1 != 0
    }

    fn watchdog_runs(&self) -> bool {
        !self.idle() || self.sfr(WDT_CONTR) & 8 != 0
    }

    /// (Re)start the watchdog: 12 · 32768 · 2^(PS+1) clocks.
    pub(crate) fn feed_watchdog(&mut self) {
        self.watchdog = (12 * 32768) << ((self.sfr(WDT_CONTR) & 7) + 1);
    }

    /// PCON.PD: every clock stops until an external interrupt or the
    /// wake-up timer (16 periods of the 32 kHz oscillator per count).
    pub(crate) fn power_down(&mut self) {
        let count = u16::from_be_bytes([self.sfr(WKTCH), self.sfr(WKTCL)]);
        self.wake_at = (count & 0x8000 != 0).then(|| {
            let seconds = f64::from((count & 0x7FFF) + 1) * 16.0 / IRC32K;
            self.now + (seconds * self.mclk) as u64
        });
    }

    /// Leave idle and power-down mode. Out of power-down on the internal
    /// oscillator, the CPU first waits IRCDB − 1 clocks (0: 255).
    pub(crate) fn wake(&mut self) {
        self.settle();
        let v = self.sfr(PCON);
        if v & 2 != 0 && self.xsfr[usize::from(CKSEL)] & 3 == 0 {
            self.stall += u32::from(self.xsfr[usize::from(IRCDB)].wrapping_sub(1));
        }
        self.put(PCON, v & !3);
        self.wake_at = None;
    }

    /// Run until time `t` (s), an ADC sample (with `stop_on_sample`) or a
    /// halt.
    pub fn run_until(&mut self, t: f64) {
        let until = (t * self.mclk) as u64;
        while self.fault.is_none() {
            // An instruction due by now still executes.
            if self.now >= until && (self.stall > 0 || self.opcode.is_none()) {
                return;
            }
            if self.adc.sample_due() {
                if self.stop_on_sample && !self.sample_allowed {
                    self.sample_stop = true;
                    return;
                }
                self.sample_allowed = false;
                self.take_sample();
            }
            if let Some(why) = self.reset_due.take() {
                self.reset(why);
            }
            if self.advance_cpu() {
                continue;
            }
            if self.sfr(PCON) & 2 != 0 {
                match self.wake_at {
                    Some(at) if at <= until => {
                        self.now = self.now.max(at);
                        self.wake();
                    }
                    _ => self.now = until,
                }
            } else if self.interrupt() {
                // The jump to its routine takes the next clocks.
            } else if self.idle() {
                // Up to the next event at once.
                let clocks = ((until - self.now) / self.div).min(u64::from(self.quiet - self.lag));
                self.lag += clocks as u32;
                self.now += clocks * self.div;
                self.tick();
            } else {
                self.begin();
            }
        }
    }

    /// Whether the run stopped at an ADC sample (and clear it): the next
    /// run takes the sample with the voltages then set.
    pub fn take_sample_stop(&mut self) -> bool {
        let s = std::mem::take(&mut self.sample_stop);
        self.sample_allowed |= s;
        s
    }

    /// What each pin drives now.
    pub fn drives(&self) -> &[Drive; PINS] {
        &self.drives
    }

    /// Pin changes since the last call.
    pub fn take_events(&mut self) -> Vec<PinEvent> {
        std::mem::take(&mut self.events)
            .into_iter()
            .map(|(n, pin, drive)| PinEvent {
                time: n as f64 / self.mclk,
                pin,
                drive,
            })
            .collect()
    }

    /// Bytes sent by the UART: (time, byte), in time order.
    pub fn serial_log(&self) -> Vec<(f64, u8)> {
        let time = |n: u64| n as f64 / self.mclk;
        self.uart.log.iter().map(|&(n, b)| (time(n), b)).collect()
    }

    /// Forget serial bytes sent before `t`.
    pub fn forget_serial(&mut self, t: f64) {
        let from = (t * self.mclk) as u64;
        self.uart.log.retain(|e| e.0 >= from);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Letting quiet clocks pass at once changes nothing: the same events
    /// come at the same times as with every peripheral looked at each clock.
    #[test]
    fn quiet_clocks_hide_nothing() {
        let programs = [
            include_str!("../tests/firmware/timers.hex"),
            include_str!("../tests/firmware/pca.hex"),
            include_str!("../tests/firmware/adc.hex"),
            include_str!("../tests/firmware/spi.hex"),
            include_str!("../tests/firmware/i2c_master.hex"),
            include_str!("../tests/firmware/unit.hex"),
            include_str!("../tests/firmware/power.hex"),
        ];
        for program in programs {
            let mut fast = Stc8::new(parse_hex(program).unwrap(), 24e6).unwrap();
            let mut plain = fast.clone();
            fast.run_until(12e-3);
            for n in 0..=288_000 {
                plain.settle();
                plain.run_until(f64::from(n) / 24e6);
            }
            assert_eq!(fast.take_events(), plain.take_events());
            assert_eq!(fast.serial_log(), plain.serial_log());
        }
    }
}
