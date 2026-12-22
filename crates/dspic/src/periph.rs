//! Peripherals: ADC (10- or 12-bit), data EEPROM (NVM), motor-control PWM and
//! I/O ports, plus the SFR read/write hooks that connect them to the core.
//! The timers and the output compare modules are in [`crate::timers`].
//!
//! A peripheral event "in cycle t" (timer match, end of conversion, end of an
//! EEPROM write) is applied at the first instruction boundary after t. SFR
//! writes made by an instruction starting in cycle c take effect at the end
//! of cycle c.

use crate::cpu::{Analog, Dspic, SimError, IEC2, IFS0, IFS2, INF};
use crate::timers::{is_oc_reg, timer_reg, TimerReg};
use crate::trace::{Kind, PwmState};
use std::collections::BTreeMap;

/// Data EEPROM base address in program space.
pub const EE_BASE: u32 = 0x7F_FC00;
/// Data EEPROM size in words.
pub const EE_WORDS: usize = 512;

// Word indices of peripheral SFRs.
const DISICNT_I: usize = 0x52 >> 1;
const SR_I: usize = 0x42 >> 1;
const CORCON_I: usize = 0x44 >> 1;
const IFS1: usize = 0x86 >> 1;
const PTCON: usize = 0x1C0 >> 1;
const PTMR: usize = 0x1C2 >> 1;
const PTPER: usize = 0x1C4 >> 1;
const SEVTCMP: usize = 0x1C6 >> 1;
const PWMCON1: usize = 0x1C8 >> 1;
const PWMCON2: usize = 0x1CA >> 1;
const DTCON1: usize = 0x1CC >> 1;
const FLTACON: usize = 0x1D0 >> 1;
const OVDCON: usize = 0x1D4 >> 1;
const PDC: [usize; 3] = [0x1D6 >> 1, 0x1D8 >> 1, 0x1DA >> 1];
const ADCBUF0: usize = 0x280 >> 1;
const ADCON1: usize = 0x2A0 >> 1;
const ADCON2: usize = 0x2A2 >> 1;
const ADCON3: usize = 0x2A4 >> 1;
const ADCHS: usize = 0x2A6 >> 1;
const ADPCFG: usize = 0x2A8 >> 1;
const ADCSSL: usize = 0x2AA >> 1;
const NVMCON: usize = 0x760 >> 1;
const NVMADR: usize = 0x762 >> 1;
const NVMADRU: usize = 0x764 >> 1;
const NVMKEY: usize = 0x766 >> 1;

// ADCON1 bits.
const ADON: u16 = 0x8000;
const ASAM: u16 = 0x4;
const SAMP: u16 = 0x2;
const DONE: u16 = 0x1;

const PWM_REGS: [usize; 12] = [
    PTCON, PTMR, PTPER, SEVTCMP, PWMCON1, PWMCON2, DTCON1, FLTACON, OVDCON, PDC[0], PDC[1], PDC[2],
];

/// ADC: the end of sampling (SAMP cleared by software, SAMC after its start
/// with SSRC = 7, or Timer3's period match with SSRC = 2) samples the channels
/// selected by CHPS and converts them one after another. ASAM starts the next
/// sample when a conversion ends; CSCNA scans the inputs in ADCSSL.
#[derive(Clone, Debug)]
pub(crate) struct Adc {
    /// End of the conversion in progress.
    pub next: u64,
    /// End of the timed sampling in progress (SSRC = 7).
    pub convert: u64,
    /// Position in the scan (CSCNA).
    scan: usize,
    chans: Vec<u8>,
    result: Vec<u16>,
    bufptr: usize,
    seq: u16,
}

impl Default for Adc {
    fn default() -> Self {
        Self {
            next: INF,
            convert: INF,
            scan: 0,
            chans: Vec::new(),
            result: Vec::new(),
            bufptr: 0,
            seq: 0,
        }
    }
}

/// Data EEPROM programming through NVMCON / NVMKEY.
#[derive(Clone, Debug)]
pub(crate) struct Nvm {
    latch: BTreeMap<u32, u16>,
    keys: Vec<(u64, u16)>,
    pub next: u64,
    op: Option<(u16, u32)>,
}

impl Default for Nvm {
    fn default() -> Self {
        Self {
            latch: BTreeMap::new(),
            keys: Vec::new(),
            next: INF,
            op: None,
        }
    }
}

/// Motor-control PWM time base and duty generators. Lazy: periods are
/// processed when a PWM register is accessed, a pin is queried or a run ends.
#[derive(Clone, Debug)]
pub(crate) struct Pwm {
    pub running: bool,
    pub period_start: u64,
    pub period: u64,
    /// Index of the period starting at `period_start` (counts postscaler events).
    period_index: u64,
    /// Start of the latest period that sets PWMIF (every PTOPS + 1 periods).
    flag_t: u64,
    /// Latest period start already handled as a PWMIF event.
    seen: u64,
    ptper: u16,
    pdc: [u16; 3],
    override_ctl: u16,
    last: Option<PwmState>,
}

impl Default for Pwm {
    fn default() -> Self {
        Self {
            running: false,
            period_start: 0,
            period: 0,
            period_index: 0,
            flag_t: 0,
            seen: 0,
            ptper: 0x7FFF,
            pdc: [0; 3],
            override_ctl: 0x3F00,
            last: None,
        }
    }
}

/// PWMCON1 gives port E pin `bit` to the PWM module (PENxH / PENxL).
pub(crate) fn pwm_enabled(pwmcon1: u16, bit: u8) -> bool {
    pwmcon1 >> (bit / 2 + if bit & 1 == 1 { 4 } else { 0 }) & 1 == 1
}

/// PWM output pins on port E: bit -> (generator 1..3, high side).
pub(crate) fn pwm_pin(bit: u8) -> Option<(usize, bool)> {
    (bit < 6).then(|| (usize::from(bit / 2) + 1, bit & 1 == 1))
}

impl Dspic {
    // ------------------------------------------------------------ hook tables

    pub(crate) fn has_read_hook(&self, i: usize) -> bool {
        matches!(i, IFS2 | DISICNT_I)
            || matches!(timer_reg(i), Some((_, TimerReg::Count)))
            || (self.device.mcpwm && i == PTMR)
            || self
                .device
                .ports
                .iter()
                .any(|p| usize::from(p.port >> 1) == i)
    }

    pub(crate) fn has_write_hook(&self, i: usize) -> bool {
        matches!(
            i,
            ADCON1 | NVMCON | NVMKEY | SR_I | CORCON_I | IFS0 | IFS1 | IFS2
        ) || timer_reg(i).is_some()
            || is_oc_reg(i)
            || (self.device.mcpwm && PWM_REGS.contains(&i))
    }

    pub(crate) fn read_hook(&mut self, i: usize, c: u64) -> u16 {
        if let Some((n, TimerReg::Count)) = timer_reg(i) {
            return self.timer_value(n, c);
        }
        match i {
            IFS2 => {
                self.pwm_flag(c);
                self.memory[IFS2]
            }
            DISICNT_I => {
                if self.disi_end > c {
                    (self.disi_end - c - 1) as u16
                } else {
                    0
                }
            }
            PTMR => self.pwm_count(c),
            _ => match self
                .device
                .ports
                .iter()
                .position(|p| usize::from(p.port >> 1) == i)
            {
                Some(k) => self.read_port(k, c),
                None => self.memory[i],
            },
        }
    }

    pub(crate) fn write_hook(&mut self, i: usize, old: u16, new: u16, c: u64) -> u16 {
        let hold = |s: &mut Self| {
            s.irq_hold = s.irq_hold.max(c + s.params.int_recognize_cycles);
            s.irq_t = c as i64;
        };
        if let Some((n, reg)) = timer_reg(i) {
            return self.timer_write(n, reg, new, c);
        }
        if is_oc_reg(i) {
            return self.oc_write(i, old, new, c);
        }
        match i {
            ADCON1 => self.adc_con1(old, new, c),
            NVMKEY => {
                self.nvm.keys.push((c, new & 0xFF));
                let n = self.nvm.keys.len();
                if n > 2 {
                    self.nvm.keys.drain(..n - 2);
                }
                0
            }
            NVMCON => self.nvm_con(old, new, c),
            IFS0 | IFS1 => {
                if new & !old != 0 {
                    hold(self);
                }
                new
            }
            IFS2 => {
                if new & !old != 0 {
                    hold(self);
                }
                if old & 0x80 != 0 && new & 0x80 == 0 {
                    self.pwmif_clear = c as i64;
                }
                new
            }
            _ if PWM_REGS.contains(&i) => self.pwm_write(i, old, new, c),
            _ => new,
        }
    }

    // ------------------------------------------------------------ ADC

    /// Codes of the ADC: 1024 or 4096.
    fn adc_full(&self) -> u16 {
        1 << self.device.adc_bits
    }

    fn adc_code(&self, ch: u8, c: u64) -> u16 {
        let v = match self.analog_fn {
            Some(f) => f(ch, c),
            None => self.analog[usize::from(ch & 15)],
        };
        match v {
            Analog::Code(n) => n.min(self.adc_full() - 1),
            Analog::Volts(v) => {
                let full = f64::from(self.adc_full());
                (v * full / self.params.adc_vref).clamp(0.0, full - 1.0) as u16
            }
        }
    }

    fn adc_channels(&self) -> Vec<u8> {
        let chs = self.memory[ADCHS];
        let n = match (self.memory[ADCON2] >> 8) & 3 {
            0 => 1,
            1 => 2,
            _ => 4,
        };
        // CSCNA: channel 0 takes the inputs in ADCSSL in turn.
        let scanned: Vec<u8> = if self.memory[ADCON2] & 0x400 != 0 {
            (0..16)
                .filter(|b| self.memory[ADCSSL] >> b & 1 == 1)
                .collect()
        } else {
            Vec::new()
        };
        let mut pins = vec![if scanned.is_empty() {
            (chs & 0xF) as u8
        } else {
            scanned[self.adc.scan % scanned.len()]
        }];
        if n > 1 {
            let base = if chs & 0x20 != 0 { 3 } else { 0 };
            pins.extend((0..n - 1).map(|k| base + k));
        }
        pins
    }

    /// How sampling ends (ADCON1 SSRC).
    fn adc_trigger(&self) -> u16 {
        self.memory[ADCON1] >> 5 & 7
    }

    fn adc_con1(&mut self, old: u16, new: u16, c: u64) -> u16 {
        self.memory[ADCON1] = new;
        if matches!(self.adc_trigger(), 1 | 3..=6) {
            self.warn(c, "ADC started by INT0 or the motor PWM not modelled");
        }
        if new & ADON == 0 {
            if old & ADON != 0 {
                self.adc = Adc::default();
            }
            return new;
        }
        if old & SAMP != 0 && new & SAMP == 0 {
            if self.adc.next != INF {
                self.warn(c, "ADC conversion started while busy");
            }
            self.adc_start(c);
        } else if new & SAMP != 0 {
            if old & SAMP == 0 {
                self.memory[ADCON1] &= !DONE;
            }
            // Sampling starts, or goes on with another trigger.
            if old & SAMP == 0 || (old ^ new) & (ADON | 0xE0) != 0 {
                self.adc_sample(c);
            }
        } else if new & ASAM != 0 && self.adc.next == INF {
            self.adc_sample(c);
        }
        self.memory[ADCON1]
    }

    /// Cycles of `tad` ADC clocks.
    fn adc_cycles(&self, tad: u64) -> u64 {
        (tad * (u64::from(self.memory[ADCON3] & 0x3F) + 1)).div_ceil(2)
    }

    /// Start sampling in cycle `c`.
    fn adc_sample(&mut self, c: u64) {
        self.memory[ADCON1] |= SAMP;
        self.adc.convert = if self.adc_trigger() == 7 {
            c + self.adc_cycles(u64::from(self.memory[ADCON3] >> 8 & 0x1F).max(1))
        } else {
            INF
        };
    }

    /// Timer3's period matched in cycle `t`: it may end the sampling.
    pub(crate) fn adc_timer3(&mut self, t: u64) {
        if self.adc_trigger() == 2 && self.memory[ADCON1] & (ADON | SAMP) == ADON | SAMP {
            self.adc_start(t);
        }
    }

    /// Sampling ends in cycle `c` and the conversion starts.
    pub(crate) fn adc_start(&mut self, c: u64) {
        self.memory[ADCON1] &= !(SAMP | DONE);
        self.adc.convert = INF;
        let pins = self.adc_channels();
        self.adc.scan += 1;
        if self.memory[ADCON1] & 0x8 == 0 && pins.len() > 1 {
            self.warn(
                c,
                "ADC sequential sampling (SIMSAM=0) modelled as simultaneous",
            );
        }
        if self.memory[ADCON3] & 0x80 != 0 {
            self.warn(c, "ADC RC clock (ADRC=1) timing not modelled");
        }
        self.adc.result = pins.iter().map(|&p| self.adc_code(p, c)).collect();
        // One clock per bit over the 10-bit converter's `adc_conv_tad`.
        let tad = self.params.adc_conv_tad + u64::from(self.device.adc_bits) - 10;
        self.adc.next = c + self.params.adc_start_delay + self.adc_cycles(tad * pins.len() as u64);
        let s = pins
            .iter()
            .copied()
            .zip(self.adc.result.iter().copied())
            .collect();
        self.record(c, Kind::AdcSample(s));
        self.adc.chans = pins;
        self.sample_hit = self.stop_on_sample;
    }

    /// The run stopped after an ADC sample (with `stop_on_sample`); clears
    /// the flag.
    pub fn take_sample_stop(&mut self) -> bool {
        std::mem::take(&mut self.sample_hit)
    }

    /// Take the samples of the conversion in progress again from the
    /// present analog inputs (after the run stopped at a sample point and
    /// the inputs were updated to that instant).
    pub fn resample(&mut self) {
        if self.adc.next != INF {
            let c = self.cycle();
            self.adc.result = self
                .adc
                .chans
                .iter()
                .map(|&p| self.adc_code(p, c))
                .collect();
        }
    }

    /// Drop PWM states no longer needed for edges at or after cycle `c`.
    pub fn trim_pwm_log(&mut self, c: u64) {
        let keep = self.pwm_log.partition_point(|r| r.0 <= c).saturating_sub(1);
        self.pwm_log.drain(..keep);
    }

    pub(crate) fn adc_event(&mut self, t: u64) {
        let form = (self.memory[ADCON1] >> 8) & 3;
        let smpi = (self.memory[ADCON2] >> 2) & 0xF;
        let res = std::mem::take(&mut self.adc.result);
        let (half, shift) = (self.adc_full() / 2, 16 - self.device.adc_bits);
        for (k, &v) in res.iter().enumerate() {
            let v = match form {
                1 => v.wrapping_sub(half),
                2 => v << shift,
                3 => v.wrapping_sub(half) << shift,
                _ => v,
            };
            self.memory[ADCBUF0 + ((self.adc.bufptr + k) & 15)] = v;
        }
        self.adc.bufptr = (self.adc.bufptr + res.len()) & 15;
        self.memory[ADCON1] |= DONE;
        let v = self.memory[ADCON1];
        self.record(t, Kind::Hw("ADCON1", v));
        self.adc.seq += 1;
        if self.adc.seq > smpi {
            self.adc.seq = 0;
            self.adc.bufptr = 0;
            self.adc.scan = 0;
            self.memory[IFS0] |= 0x0800;
            let v = self.memory[IFS0];
            self.record(t, Kind::Hw("IFS0", v));
        }
        self.adc.next = INF;
        if self.memory[ADCON1] & (ADON | ASAM) == ADON | ASAM {
            self.adc_sample(t);
        }
    }

    // ------------------------------------------------------------ NVM / data EEPROM

    fn nvm_con(&mut self, old: u16, new: u16, c: u64) -> u16 {
        if self.nvm.next != INF {
            return (new & !0x8000) | (old & 0x8000);
        }
        if new & 0x8000 != 0 && old & 0x8000 == 0 {
            let k = std::mem::take(&mut self.nvm.keys);
            let ok = new & 0x4000 != 0
                && k.len() == 2
                && k[0].1 == 0x55
                && k[1].1 == 0xAA
                && k[1].0 - k[0].0 <= 4
                && c - k[1].0 <= 4;
            if !ok {
                self.warn(c, "NVM WR set without valid unlock sequence: ignored");
                return new & !0x8000;
            }
            let op = new & 0x7F;
            let addr = u32::from(self.memory[NVMADRU]) << 16 | u32::from(self.memory[NVMADR]);
            if ![0x04, 0x05, 0x44, 0x45, 0x46].contains(&op) {
                self.warn(
                    c,
                    format!("NVM operation 0x{op:02X} (program flash) not supported: ignored"),
                );
                return new & !0x8000;
            }
            let cyc = if op & 0x40 != 0 {
                self.params.nvm_erase_cycles
            } else {
                self.params.nvm_write_cycles
            };
            self.nvm.op = Some((op, addr));
            self.nvm.next = c + cyc;
            self.record(c, Kind::NvmStart(op, addr));
        }
        new
    }

    pub(crate) fn nvm_tblwt(&mut self, addr: u32, v: u16, high: bool, b: bool, c: u64) {
        let wa = addr & !1;
        if (EE_BASE..EE_BASE + 2 * EE_WORDS as u32).contains(&wa) {
            if high {
                return;
            }
            let old = self.nvm.latch.get(&wa).copied().unwrap_or(0xFFFF);
            let v = if !b {
                v
            } else if addr & 1 == 1 {
                (old & 0xFF) | (v << 8)
            } else {
                (old & 0xFF00) | v
            };
            self.nvm.latch.insert(wa, v);
            self.memory[NVMADR] = addr as u16;
            self.memory[NVMADRU] = ((addr >> 16) & 0xFF) as u16;
            return;
        }
        self.warn(
            c,
            format!("TBLWT to program memory 0x{addr:06X} (flash write latch) not modelled"),
        );
    }

    pub(crate) fn nvm_event(&mut self, t: u64) {
        let Some((op, addr)) = self.nvm.op.take() else {
            return;
        };
        let idx = (addr.wrapping_sub(EE_BASE) >> 1) as usize;
        if addr < EE_BASE || idx >= EE_WORDS {
            self.warn(
                t,
                format!("NVM operation outside data EEPROM: 0x{addr:06X}"),
            );
        } else if op == 0x44 {
            self.eeprom[idx] = 0xFFFF;
            self.record(t, Kind::Eeprom("erase_word", addr, 0xFFFF));
        } else if op == 0x45 {
            let r = idx & !15;
            self.eeprom[r..r + 16].iter_mut().for_each(|w| *w = 0xFFFF);
            self.record(t, Kind::Eeprom("erase_row", EE_BASE + 2 * r as u32, 16));
        } else if op == 0x46 {
            self.eeprom.iter_mut().for_each(|w| *w = 0xFFFF);
            self.record(t, Kind::Eeprom("erase_all", EE_BASE, EE_WORDS as u16));
        } else {
            let words = if op == 0x04 {
                idx..idx + 1
            } else {
                (idx & !15)..(idx & !15) + 16
            };
            for k in words {
                let wa = EE_BASE + 2 * k as u32;
                let Some(&v) = self.nvm.latch.get(&wa) else {
                    continue;
                };
                let v = if self.params.eeprom_write_and {
                    v & self.eeprom[k]
                } else {
                    v
                };
                self.eeprom[k] = v;
                self.record(t, Kind::Eeprom("write", wa, v));
            }
            if op == 0x05 {
                self.nvm.latch.clear();
            }
        }
        self.memory[NVMCON] &= !0x8000;
        self.memory[IFS0] |= 0x1000;
        let (a, b) = (self.memory[IFS0], self.memory[NVMCON]);
        self.record(t, Kind::Hw("IFS0", a));
        self.record(t, Kind::Hw("NVMCON", b));
        self.nvm.next = INF;
    }

    // ------------------------------------------------------------ PWM

    fn period_len(&self, ptper: u16) -> u64 {
        let mode = self.memory[PTCON] & 3;
        let ps = [1, 4, 16, 64][usize::from((self.memory[PTCON] >> 2) & 3)];
        let base = (u64::from(ptper) + 1) * ps;
        if mode >= 2 {
            2 * base
        } else {
            base
        }
    }

    fn pwm_record(&mut self, t: u64) {
        let s = PwmState {
            period_start: self.pwm.period_start,
            period: self.pwm.period,
            ptper: self.pwm.ptper,
            pdc: self.pwm.pdc,
            ovdcon: self.pwm.override_ctl,
            pwmcon1: self.memory[PWMCON1],
            dtcon1: self.memory[DTCON1],
            ptcon: self.memory[PTCON] & 0x8003,
            running: self.pwm.running,
        };
        if self.pwm.last != Some(s) {
            self.pwm.last = Some(s);
            self.pwm_log.push((t, s));
        }
    }

    fn pwm_transfer(&mut self) {
        if self.memory[PWMCON2] & 1 == 0 {
            self.pwm.ptper = self.memory[PTPER] & 0x7FFF;
            self.pwm.pdc = PDC.map(|r| self.memory[r]);
        }
        if self.memory[PWMCON2] & 2 != 0 {
            self.pwm.override_ctl = self.memory[OVDCON];
        }
    }

    /// PWM time base output postscaler (PTOPS + 1).
    fn pwm_postscale(&self) -> u64 {
        u64::from(self.memory[PTCON] >> 4 & 0xF) + 1
    }

    /// Process all PWM period boundaries at or before cycle `c`.
    pub(crate) fn pwm_catch_up(&mut self, c: u64) {
        if !self.pwm.running || self.pwm.period == 0 {
            return;
        }
        let ps = self.pwm_postscale();
        while self.pwm.period_start + self.pwm.period <= c {
            let same = self.pwm.ptper == self.memory[PTPER] & 0x7FFF
                && self.pwm.pdc == PDC.map(|r| self.memory[r])
                && (self.memory[PWMCON2] & 2 == 0 || self.pwm.override_ctl == self.memory[OVDCON]);
            if same || self.memory[PWMCON2] & 1 != 0 {
                // k periods of the same length: the last flagged one is r back.
                let k = (c - self.pwm.period_start) / self.pwm.period;
                self.pwm.period_start += k * self.pwm.period;
                self.pwm.period_index += k;
                let r = self.pwm.period_index % ps;
                if r < k {
                    self.pwm.flag_t = self.pwm.period_start - r * self.pwm.period;
                }
                break;
            }
            self.pwm.period_start += self.pwm.period;
            self.pwm.period_index += 1;
            if self.pwm.period_index % ps == 0 {
                self.pwm.flag_t = self.pwm.period_start;
            }
            self.pwm_transfer();
            self.pwm.period = self.period_len(self.pwm.ptper);
            let t0 = self.pwm.period_start;
            self.pwm_record(t0);
        }
    }

    fn pwm_write(&mut self, i: usize, old: u16, new: u16, c: u64) -> u16 {
        self.pwm_catch_up(c);
        self.memory[i] = new;
        match i {
            PTCON => {
                if new & 0x8000 != 0 && old & 0x8000 == 0 {
                    self.pwm.running = true;
                    self.pwm.period_start = c + 1 + self.params.pwm_start_delay;
                    (self.pwm.period_index, self.pwm.flag_t) = (0, self.pwm.period_start);
                    self.pwm.ptper = self.memory[PTPER] & 0x7FFF;
                    self.pwm.pdc = PDC.map(|r| self.memory[r]);
                    self.pwm.period = self.period_len(self.pwm.ptper);
                    if new & 3 != 0 && new & 3 != 2 {
                        self.warn(
                            c,
                            format!("PWM time base mode {} not modelled exactly", new & 3),
                        );
                    }
                    self.pwm_record(c + 1);
                } else if new & 0x8000 == 0 && old & 0x8000 != 0 {
                    self.pwm.running = false;
                    self.pwm_record(c + 1);
                }
            }
            OVDCON => {
                if self.memory[PWMCON2] & 2 == 0 {
                    self.pwm.override_ctl = new;
                    self.pwm_record(c + 1);
                }
            }
            PWMCON2 => {
                if new & 4 != 0 {
                    self.warn(c, "PWM IUE (immediate update) not modelled");
                }
            }
            PWMCON1 | DTCON1 => {
                self.pwm_record(c + 1);
                if i == PWMCON1 {
                    if let Some(k) = self.device.ports.iter().position(|p| p.name == 'E') {
                        self.update_port(k, c);
                    }
                }
            }
            FLTACON if new & 0xF != 0 => self.warn(c, "PWM fault input enabled: not modelled"),
            _ => {}
        }
        new
    }

    /// Set PWMIF if a flagged period has started at or before `c` and
    /// software has not cleared the flag since.
    fn pwm_flag(&mut self, c: u64) {
        if !self.pwm.running {
            return;
        }
        self.pwm_catch_up(c);
        let t = self.pwm.flag_t;
        if t as i64 > self.pwmif_clear && t <= c && self.memory[IFS2] & 0x80 == 0 {
            self.memory[IFS2] |= 0x80;
        }
    }

    /// Next PWMIF event (the cycle before the next unhandled period start),
    /// scheduled only while PWMIE is set: otherwise reading IFS2 is enough.
    pub(crate) fn pwm_next(&self) -> u64 {
        if !self.pwm.running || self.memory[IEC2] & 0x80 == 0 {
            return INF;
        }
        let t = if self.pwm.period_start > self.pwm.seen {
            self.pwm.period_start
        } else {
            self.pwm.period_start + self.pwm.period
        };
        t.saturating_sub(1)
    }

    pub(crate) fn pwm_event(&mut self, t: u64) {
        self.pwm.seen = t + 1;
        let old = self.memory[IFS2];
        self.pwm_flag(t + 1);
        if self.memory[IFS2] != old {
            self.record(t, Kind::Hw("IFS2", self.memory[IFS2]));
        }
    }

    fn pwm_count(&mut self, c: u64) -> u16 {
        self.pwm_catch_up(c);
        if !self.pwm.running {
            return self.memory[PTMR];
        }
        if c < self.pwm.period_start {
            return 0;
        }
        let u = c - self.pwm.period_start;
        if self.memory[PTCON] & 3 >= 2 {
            let half = self.pwm.period / 2;
            if u < half {
                u as u16
            } else {
                0x8000 | (self.pwm.period - 1 - u) as u16
            }
        } else {
            u as u16
        }
    }

    fn gen_level(&self, n: usize, c: i64) -> bool {
        if !self.pwm.running || c < self.pwm.period_start as i64 {
            return false;
        }
        let u2 = 2 * ((c as u64 - self.pwm.period_start) % self.pwm.period);
        let d = u64::from(self.pwm.pdc[n - 1]);
        if self.memory[PTCON] & 3 >= 2 {
            u2 < d || u2 + d >= 2 * self.pwm.period
        } else {
            u2 < d
        }
    }

    /// Level of a PWM pin at cycle `c` (dead time against the same period).
    fn pwm_pin_level(&mut self, bit: u8, c: u64) -> bool {
        self.pwm_catch_up(c);
        let (n, high) = pwm_pin(bit).expect("PWM pin");
        let ovd = self.pwm.override_ctl;
        let pbit = (n - 1) * 2 + usize::from(high);
        let lvl = if (ovd >> (8 + pbit)) & 1 == 0 {
            (ovd >> pbit) & 1 == 1
        } else if !self.pwm.running {
            false
        } else {
            let dtc = self.memory[DTCON1];
            let dt = i64::from(dtc & 0x3F) * [1, 2, 4, 8][usize::from((dtc >> 6) & 3)];
            let g = self.gen_level(n, c as i64);
            let before = if dt != 0 {
                self.gen_level(n, c as i64 - dt)
            } else {
                g
            };
            if (self.memory[PWMCON1] >> (8 + n - 1)) & 1 == 1 {
                g
            } else if high {
                g && before
            } else {
                !g && !before
            }
        };
        let pol = if high { self.hpol } else { self.lpol };
        lvl == pol
    }

    /// Port E pin `bit` is driven by the PWM module.
    pub(crate) fn pwm_owns(&self, port: char, bit: u8) -> bool {
        self.device.mcpwm && port == 'E' && bit < 6 && pwm_enabled(self.memory[PWMCON1], bit)
    }

    /// PWMCON1 after a reset: FBORPOR's PWMPIN (bit 10) set, as erased,
    /// leaves the PWM pins to the port; clear, the PWM module drives them.
    pub(crate) fn pwmcon1_reset(&self) -> u16 {
        if self.config[2] & 0x400 != 0 {
            0
        } else {
            0x77
        }
    }

    pub(crate) fn reset_pwm_pins(&mut self) {
        if self.device.mcpwm {
            self.memory[PWMCON1] = self.pwmcon1_reset();
        }
    }

    // ------------------------------------------------------------ ports

    /// Record changes of the non-PWM output pins of port `k`.
    pub(crate) fn update_port(&mut self, k: usize, c: u64) {
        let p = self.device.ports[k];
        let (tris, lat) = (
            self.memory[usize::from(p.tris >> 1)],
            self.memory[usize::from(p.lat >> 1)],
        );
        for b in 0..16u8 {
            if p.pins >> b & 1 == 0 {
                continue;
            }
            if self.pwm_owns(p.name, b) {
                // Its level is recorded again when the port gets it back.
                self.levels[k][usize::from(b)] = None;
                continue;
            }
            let lvl = if let Some(level) = self.oc_pin(p.name, b) {
                Some(level)
            } else if tris >> b & 1 == 1 {
                None
            } else {
                Some(lat >> b & 1 == 1)
            };
            if self.levels[k][usize::from(b)] != Some(lvl) {
                self.levels[k][usize::from(b)] = Some(lvl);
                self.record(c, Kind::Pin(p.name, b, lvl));
                self.pin_events.push(crate::cpu::PinEvent {
                    cycle: c,
                    port: p.name,
                    bit: b,
                    level: lvl,
                });
            }
        }
    }

    fn read_port(&mut self, k: usize, c: u64) -> u16 {
        let p = self.device.ports[k];
        let (tris, lat) = (
            self.memory[usize::from(p.tris >> 1)],
            self.memory[usize::from(p.lat >> 1)],
        );
        let mut v = 0;
        for b in 0..16u8 {
            if p.pins >> b & 1 == 0 || (p.name == 'B' && self.memory[ADPCFG] >> b & 1 == 0) {
                continue;
            }
            let lvl = if self.pwm_owns(p.name, b) {
                self.pwm_pin_level(b, c)
            } else if let Some(level) = self.oc_pin(p.name, b) {
                level
            } else if tris >> b & 1 == 1 {
                self.inputs[k] >> b & 1 == 1
            } else {
                lat >> b & 1 == 1
            };
            v |= u16::from(lvl) << b;
        }
        v
    }

    /// Output level of a port pin (PWM pins included) now; `None` for an input.
    pub fn pin(&mut self, port: char, bit: u8) -> Option<bool> {
        let k = self.device.ports.iter().position(|p| p.name == port)?;
        let p = self.device.ports[k];
        if self.pwm_owns(port, bit) {
            let c = self.cycle();
            return Some(self.pwm_pin_level(bit, c));
        }
        if let Some(level) = self.oc_pin(port, bit) {
            return Some(level);
        }
        if self.memory[usize::from(p.tris >> 1)] >> bit & 1 == 1 {
            return None;
        }
        Some(self.memory[usize::from(p.lat >> 1)] >> bit & 1 == 1)
    }

    /// Set an input level (index of the port in the device's port list).
    pub fn set_input(&mut self, port: char, bit: u8, level: bool) -> Result<(), SimError> {
        let k = self
            .device
            .ports
            .iter()
            .position(|p| p.name == port)
            .ok_or_else(|| SimError::Other(format!("no port {port}")))?;
        if level {
            self.inputs[k] |= 1 << bit;
        } else {
            self.inputs[k] &= !(1 << bit);
        }
        Ok(())
    }
}
