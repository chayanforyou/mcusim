//! ADC1 (RM0008 §11, RM0368 §11): regular conversions started by software
//! (SWSTART, or ADON written again on the F1), single, scan and continuous
//! modes, sampling times, alignment, F4 resolution, the temperature sensor
//! and VREFINT. The input is taken at the end of the sampling time. Injected
//! channels, watchdogs, external triggers and DMA are not modelled.
//!
//! The PY32 has the STM32F0-style ADC (PY32F002A reference manual §13):
//! ISR/IER/CR/CFGR1/CFGR2/SMPR/CHSELR/DR and CCR at 0x308. Its sequence is
//! the set CHSELR bits, scanned up or down; single, continuous and
//! discontinuous modes, resolution, alignment and overrun are modelled.
//! Calibration ends at once; hardware triggers and the watchdog are not
//! modelled.
//!
//! The CH32V003 has the F1's ADC with 10 bits, its own sampling times and
//! 11 clocks to convert; channel 8 is the 1.2 V reference and channel 9 the
//! calibration voltage (CH32V003 reference manual V1.9, chapter 9).

use crate::chip::Family;

const EOC: u32 = 1 << 1;
const STRT: u32 = 1 << 4;
const OVR: u32 = 1 << 5;

// PY32 ISR flags and CR bits.
const P_EOSMP: u32 = 1 << 1;
const P_EOC: u32 = 1 << 2;
const P_EOSEQ: u32 = 1 << 3;
const P_OVR: u32 = 1 << 4;
const ADEN: u32 = 1;
const ADSTART: u32 = 1 << 2;
const ADSTP: u32 = 1 << 4;

/// A conversion in progress.
#[derive(Debug, Clone, Copy)]
struct Conv {
    ch: u8,
    /// Position in the regular sequence.
    index: u8,
    /// End of sampling, and end of conversion (HCLK cycles).
    sample_at: u64,
    done_at: u64,
    /// The voltage, once sampled.
    volts: Option<f64>,
}

/// The ADC.
#[derive(Debug, Clone)]
pub(crate) struct Adc {
    family: Family,
    sr: u32,
    cr1: u32,
    cr2: u32,
    smpr: [u32; 2],
    regs: [u32; 12],
    sqr: [u32; 3],
    dr: u32,
    /// F4 common control register (prescaler, sensor enables), PY32 CCR.
    pub ccr: u32,
    /// PY32 CFGR1, CFGR2 and CHSELR.
    cfgr: [u32; 2],
    chselr: u32,
    /// PY32 discontinuous mode: the next position in the sequence.
    disc_next: u8,
    conv: Option<Conv>,
}

impl Adc {
    pub fn new(family: Family) -> Self {
        Self {
            family,
            sr: 0,
            // CH32V003: CALVOL 01.
            cr1: if family == Family::Ch32 { 1 << 25 } else { 0 },
            cr2: 0,
            smpr: [0; 2],
            regs: [0; 12],
            sqr: [0; 3],
            dr: 0,
            ccr: 0,
            cfgr: [0; 2],
            chselr: 0,
            disc_next: 0,
            conv: None,
        }
    }

    /// PY32 CFGR2.CKMODE: (from HSI, divider) for the ADC clock.
    pub fn py32_clock(&self) -> (bool, u64) {
        let m = self.cfgr[1] >> 28;
        (m & 8 != 0, 1 << (m & 7).min(6))
    }

    pub fn irq(&self) -> bool {
        if self.family == Family::Py32 {
            return self.sr & self.cr1 & 0x9e != 0;
        }
        // Bit 26 is part of CALVOL on the CH32V003, which has no overrun.
        let overrun = self.family != Family::Ch32 && self.cr1 & 1 << 26 != 0;
        self.cr1 & 1 << 5 != 0 && self.sr & EOC != 0 || overrun && self.sr & OVR != 0
    }

    /// The cycle at which the next sample is taken, if one is pending.
    pub fn sample_due(&self) -> Option<(u64, u8)> {
        self.conv
            .filter(|c| c.volts.is_none())
            .map(|c| (c.sample_at, c.ch))
    }

    pub fn next_event(&self) -> u64 {
        match self.conv {
            Some(c) if c.volts.is_none() => c.sample_at,
            Some(c) => c.done_at,
            None => u64::MAX,
        }
    }

    /// Take the pending sample: `volts` of the channel.
    pub fn sample(&mut self, volts: f64) {
        if let Some(c) = self.conv.as_mut() {
            c.volts = Some(volts);
            if self.family == Family::Py32 {
                self.sr |= P_EOSMP;
            }
        }
    }

    /// Whether channel 16+ readings are enabled (temperature sensor and
    /// VREFINT).
    pub fn internal_enabled(&self) -> bool {
        match self.family {
            Family::F1 => self.cr2 & 1 << 23 != 0,
            Family::F4 => self.ccr & 1 << 23 != 0,
            Family::Py32 => self.ccr & 3 << 22 != 0,
            Family::Ch32 => true,
        }
    }

    /// Voltage of an internal channel (16 temperature at 25 °C, 17 VREFINT,
    /// also 18 on the F4, where VBAT/4 shares both; PY32: 11 temperature, 12 VREFINT; CH32V003:
    /// 8 VREFINT, 9 calibration), typical datasheet values.
    pub fn internal(&self, ch: u8, vdd: f64) -> f64 {
        if self.family == Family::Py32 {
            // VREFINT 1.2 V (reference manual §13.8); the temperature
            // sensor voltage is assumed.
            return match ch {
                11 if self.ccr & 1 << 23 != 0 => 0.75,
                12 if self.ccr & 1 << 22 != 0 => 1.2,
                _ => 0.0,
            };
        }
        if self.family == Family::Ch32 {
            return match (ch, self.cr1 >> 25 & 3) {
                (8, _) => 1.2,
                (9, 1) => vdd / 2.0,
                (9, 2) => vdd * 0.75,
                _ => 0.0,
            };
        }
        // F4: VBAT and the temperature sensor share channels 16 and 18, and
        // VBAT wins (RM0390 §13.3.4).
        if self.family == Family::F4 && ch != 17 && self.ccr & 1 << 22 != 0 {
            return vdd / 4.0;
        }
        if !self.internal_enabled() {
            return 0.0;
        }
        match (self.family, ch) {
            (Family::F1, 16) => 1.43,
            (Family::F1, _) => 1.20,
            (Family::F4, 17) => 1.21,
            (Family::F4, _) => 0.76,
            (Family::Py32 | Family::Ch32, _) => unreachable!(),
        }
    }

    fn resolution(&self) -> u32 {
        match self.family {
            Family::F1 => 12,
            Family::F4 => 12 - 2 * (self.cr1 >> 24 & 3),
            Family::Py32 => 12 - 2 * (self.cfgr[0] >> 3 & 3),
            Family::Ch32 => 10,
        }
    }

    /// HCLK cycles of sampling and of conversion for channel `ch`
    /// (`adc_div` HCLK cycles per ADC clock, even).
    fn timing(&self, ch: u8, adc_div: u64) -> (u64, u64) {
        if self.family == Family::Py32 {
            // SMP + (resolution + 0.5) ADC clocks, in half clocks.
            let sample = [7, 11, 15, 27, 57, 83, 143, 479][(self.smpr[0] & 7) as usize];
            let conv = 2 * u64::from(self.resolution()) + 1;
            return (sample * adc_div / 2, conv * adc_div / 2);
        }
        let ch = u32::from(ch.min(18));
        let smp = if ch >= 10 {
            self.smpr[0] >> (3 * (ch - 10)) & 7
        } else {
            self.smpr[1] >> (3 * ch) & 7
        } as usize;
        // In half ADC clocks.
        let (sample, conv) = match self.family {
            Family::F1 => ([3, 15, 27, 57, 83, 111, 143, 479][smp], 25),
            Family::F4 => (
                [6, 30, 56, 112, 168, 224, 288, 960][smp],
                2 * u64::from(self.resolution()),
            ),
            Family::Ch32 => ([6, 18, 30, 60, 86, 114, 146, 482][smp], 22),
            Family::Py32 => unreachable!(),
        };
        (sample * adc_div / 2, conv * adc_div / 2)
    }

    /// PY32 channels in scan order: the set CHSELR bits, up or down.
    fn py32_channels(&self) -> impl Iterator<Item = u8> + '_ {
        let down = self.cfgr[0] & 1 << 2 != 0;
        (0..13u8)
            .map(move |k| if down { 12 - k } else { k })
            .filter(|&c| self.chselr >> c & 1 != 0)
    }

    fn sequence_len(&self) -> u8 {
        if self.family == Family::Py32 {
            return self.py32_channels().count() as u8;
        }
        if self.cr1 & 1 << 8 != 0 {
            (self.sqr[0] >> 20 & 15) as u8 + 1
        } else {
            1
        }
    }

    fn channel_at(&self, index: u8) -> u8 {
        if self.family == Family::Py32 {
            return self.py32_channels().nth(usize::from(index)).unwrap_or(0);
        }
        let i = u32::from(index);
        let reg = 2 - (i / 6) as usize;
        (self.sqr[reg] >> (5 * (i % 6)) & 31) as u8
    }

    fn start(&mut self, index: u8, now: u64, adc_div: u64) {
        let ch = self.channel_at(index);
        let (s, c) = self.timing(ch, adc_div);
        self.sr |= STRT;
        self.conv = Some(Conv {
            ch,
            index,
            sample_at: now + s,
            done_at: now + s + c,
            volts: None,
        });
    }

    /// Finish a conversion due at `now` (the sample was taken).
    pub fn service(&mut self, now: u64, adc_div: u64, vref: f64) {
        let Some(c) = self.conv else {
            return;
        };
        if c.volts.is_none() || c.done_at > now {
            return;
        }
        let bits = self.resolution();
        let full = (1u32 << bits) - 1;
        let v = c.volts.unwrap_or(0.0);
        let code = (v / vref * f64::from(1u32 << bits))
            .floor()
            .clamp(0.0, f64::from(full)) as u32;
        if self.family == Family::Py32 {
            self.py32_done(c, code, adc_div);
            return;
        }
        let code = if self.cr2 & 1 << 11 != 0 {
            match self.family {
                Family::F1 => code << 4,
                _ => code << (16 - bits),
            }
        } else {
            code
        };
        self.dr = code;
        self.sr |= EOC;
        self.conv = None;
        let next = c.index + 1;
        if next < self.sequence_len() {
            self.start(next, c.done_at, adc_div);
        } else if self.cr2 & 2 != 0 {
            self.start(0, c.done_at, adc_div);
        }
    }

    /// PY32: store a result and go on with the sequence.
    fn py32_done(&mut self, c: Conv, code: u32, adc_div: u64) {
        let bits = self.resolution();
        // Left alignment: 6-bit results go to bits 7:2.
        let code = match (self.cfgr[0] & 1 << 5 != 0, bits) {
            (false, _) => code,
            (true, 6) => code << 2,
            (true, _) => code << (16 - bits),
        };
        // Overrun: with OVRMOD clear the old result is kept.
        if self.sr & P_EOC != 0 {
            self.sr |= P_OVR;
            if self.cfgr[0] & 1 << 12 != 0 {
                self.dr = code;
            }
        } else {
            self.dr = code;
        }
        self.sr |= P_EOC;
        self.conv = None;
        let next = c.index + 1;
        let last = next >= self.sequence_len();
        if last {
            self.sr |= P_EOSEQ;
        }
        let cont = self.cfgr[0] & 1 << 13 != 0;
        let disc = self.cfgr[0] & 1 << 16 != 0 && !cont;
        if disc {
            self.disc_next = if last { 0 } else { next };
            self.cr2 &= !ADSTART;
        } else if !last {
            self.start(next, c.done_at, adc_div);
        } else if cont {
            self.start(0, c.done_at, adc_div);
        } else {
            self.cr2 &= !ADSTART;
        }
    }

    fn py32_read(&mut self, off: u32) -> u32 {
        match off {
            0x00 => self.sr,
            0x04 => self.cr1,
            0x08 => self.cr2,
            0x0c | 0x10 => self.cfgr[((off - 0x0c) / 4) as usize],
            0x14 => self.smpr[0],
            0x20 => *self.regs.first().unwrap_or(&0),
            0x28 => self.chselr,
            0x40 => {
                self.sr &= !P_EOC;
                self.dr
            }
            0x308 => self.ccr,
            _ => 0,
        }
    }

    fn py32_write(&mut self, off: u32, v: u32, now: u64, adc_div: u64) {
        match off {
            0x00 => self.sr &= !v,
            0x04 => self.cr1 = v & 0x9e,
            0x08 => {
                // Calibration ends at once.
                let v = v & !(1 << 31);
                if v & ADSTP != 0 {
                    self.conv = None;
                    self.disc_next = 0;
                    self.cr2 &= !ADSTART;
                    return;
                }
                if v & ADEN == 0 {
                    self.conv = None;
                    self.cr2 = 0;
                    return;
                }
                self.cr2 = self.cr2 & ADSTART | v & (ADEN | ADSTART);
                // EXTEN 0: software start.
                let sw = self.cfgr[0] >> 10 & 3 == 0;
                if v & ADSTART != 0 && sw && self.conv.is_none() && self.sequence_len() > 0 {
                    self.start(self.disc_next, now, adc_div);
                }
            }
            0x0c | 0x10 => self.cfgr[((off - 0x0c) / 4) as usize] = v,
            0x14 => self.smpr[0] = v & 7,
            0x20 => {
                if let Some(r) = self.regs.first_mut() {
                    *r = v;
                }
            }
            0x28 => {
                self.chselr = v & 0x1bff;
                self.disc_next = 0;
            }
            0x308 => self.ccr = v & 3 << 22,
            _ => {}
        }
    }

    pub fn read(&mut self, off: u32) -> u32 {
        if self.family == Family::Py32 {
            return self.py32_read(off);
        }
        match off {
            0x00 => self.sr,
            0x04 => self.cr1,
            0x08 => self.cr2,
            0x0c => self.smpr[0],
            0x10 => self.smpr[1],
            0x14..=0x28 | 0x38..=0x48 => {
                let k = if off < 0x2c {
                    (off - 0x14) / 4
                } else {
                    6 + (off - 0x38) / 4
                };
                *self.regs.get(k as usize).unwrap_or(&0)
            }
            0x2c..=0x34 => self.sqr[((off - 0x2c) / 4) as usize],
            0x4c => {
                self.sr &= !EOC;
                self.dr
            }
            _ => 0,
        }
    }

    pub fn write(&mut self, off: u32, v: u32, now: u64, adc_div: u64) {
        if self.family == Family::Py32 {
            self.py32_write(off, v, now, adc_div);
            return;
        }
        match off {
            0x00 => self.sr &= v,
            0x04 => self.cr1 = v,
            0x08 => {
                let was = self.cr2;
                // F1: ADON written again with no other bit changed starts a
                // conversion (RM0008 §11.12.3).
                let again = was & 1 != 0 && v == was;
                // Calibration and its reset finish at once.
                let v = v & !(1 << 2 | 1 << 3);
                self.cr2 = v & !(1 << 22 | 1 << 30 | 1 << 21);
                if v & 1 == 0 {
                    self.conv = None;
                    return;
                }
                let start = match self.family {
                    Family::F1 | Family::Ch32 => {
                        let sw = v & 1 << 22 != 0 && v & 1 << 20 != 0 && v >> 17 & 7 == 7;
                        was & 1 != 0 && (again || sw)
                    }
                    _ => v & 1 << 30 != 0,
                };
                if start && self.conv.is_none() {
                    self.start(0, now, adc_div);
                }
            }
            0x0c => self.smpr[0] = v,
            0x10 => self.smpr[1] = v,
            0x14..=0x28 | 0x38..=0x48 => {
                let k = if off < 0x2c {
                    (off - 0x14) / 4
                } else {
                    6 + (off - 0x38) / 4
                };
                if let Some(r) = self.regs.get_mut(k as usize) {
                    *r = v;
                }
            }
            0x2c..=0x34 => self.sqr[((off - 0x2c) / 4) as usize] = v,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f1_single_conversion() {
        let mut a = Adc::new(Family::F1);
        // ADON, then channel 3 with 239.5-cycle sampling, start by SWSTART.
        a.write(0x08, 1, 0, 12);
        a.write(0x10, 7 << 9, 0, 12);
        a.write(0x34, 3, 0, 12);
        a.write(0x08, 1 | 7 << 17 | 1 << 20 | 1 << 22, 100, 12);
        let (at, ch) = a.sample_due().unwrap();
        assert_eq!((at, ch), (100 + 2874, 3));
        a.sample(1.65);
        let done = a.next_event();
        assert_eq!(done, at + 150);
        a.service(done, 12, 3.3);
        assert_ne!(a.read(0) & EOC, 0);
        assert_eq!(a.read(0x4c), 2048);
        assert_eq!(a.read(0) & EOC, 0);
        // Writing ADON again (and nothing else) starts a conversion.
        a.write(0x08, 1 | 7 << 17 | 1 << 20, 0, 12);
        a.write(0x08, 1 | 7 << 17 | 1 << 20, 0, 12);
        assert!(a.sample_due().is_some());
    }

    #[test]
    fn py32_sequence() {
        let mut a = Adc::new(Family::Py32);
        // Channels 1 and 4, 3.5-cycle sampling, ADEN then ADSTART.
        a.write(0x28, 1 << 1 | 1 << 4, 0, 2);
        a.write(0x08, ADEN, 0, 2);
        a.write(0x08, ADEN | ADSTART, 10, 2);
        let (at, ch) = a.sample_due().unwrap();
        assert_eq!((at, ch), (10 + 7, 1));
        a.sample(3.3);
        assert_eq!(a.next_event(), at + 25);
        a.service(at + 25, 2, 3.3);
        assert_eq!(a.read(0) & (P_EOC | P_EOSEQ), P_EOC);
        assert_eq!(a.read(0x40), 4095);
        assert_eq!(a.sample_due().unwrap().1, 4);
        a.sample(0.0);
        a.service(a.next_event(), 2, 3.3);
        assert_ne!(a.read(0) & P_EOSEQ, 0);
        // Single mode: ADSTART clears at the end of the sequence.
        assert_eq!(a.read(0x08), ADEN);
        assert_eq!(a.read(0x40), 0);
    }

    #[test]
    fn ch32_converts_ten_bits_in_eleven_clocks() {
        let mut a = Adc::new(Family::Ch32);
        // Channel 7, 241 clocks of sampling, ADCCLK = HCLK / 2.
        a.write(0x08, 1, 0, 2);
        a.write(0x10, 7 << 21, 0, 2);
        a.write(0x34, 7, 0, 2);
        a.write(0x08, 1 | 7 << 17 | 1 << 20 | 1 << 22, 100, 2);
        assert_eq!(a.sample_due(), Some((100 + 482, 7)));
        a.sample(2.5);
        assert_eq!(a.next_event(), 100 + 482 + 22);
        a.service(a.next_event(), 2, 5.0);
        assert_eq!((a.read(0) & EOC, a.read(0x4c)), (EOC, 512));
        assert_eq!((a.internal(8, 5.0), a.internal(9, 5.0)), (1.2, 2.5));
    }
}
