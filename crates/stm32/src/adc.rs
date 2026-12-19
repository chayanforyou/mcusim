//! ADC1 (RM0008 §11, RM0368 §11): regular conversions started by software
//! (SWSTART, or ADON written again on the F1), single, scan and continuous
//! modes, sampling times, alignment, F4 resolution, the temperature sensor
//! and VREFINT. The input is taken at the end of the sampling time. Injected
//! channels, watchdogs, external triggers and DMA are not modelled.

use crate::chip::Family;

const EOC: u32 = 1 << 1;
const STRT: u32 = 1 << 4;
const OVR: u32 = 1 << 5;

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
    /// F4 common control register (prescaler, sensor enables).
    pub ccr: u32,
    conv: Option<Conv>,
}

impl Adc {
    pub fn new(family: Family) -> Self {
        Self {
            family,
            sr: 0,
            cr1: 0,
            cr2: 0,
            smpr: [0; 2],
            regs: [0; 12],
            sqr: [0; 3],
            dr: 0,
            ccr: 0,
            conv: None,
        }
    }

    pub fn irq(&self) -> bool {
        self.cr1 & 1 << 5 != 0 && self.sr & EOC != 0
            || self.cr1 & 1 << 26 != 0 && self.sr & OVR != 0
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
        }
    }

    /// Whether channel 16+ readings are enabled (temperature sensor and
    /// VREFINT).
    pub fn internal_enabled(&self) -> bool {
        match self.family {
            Family::F1 => self.cr2 & 1 << 23 != 0,
            Family::F4 => self.ccr & 1 << 23 != 0,
        }
    }

    /// Voltage of an internal channel (16 temperature at 25 °C, 17 VREFINT,
    /// 18 VBAT/4 on the F4), typical datasheet values.
    pub fn internal(&self, ch: u8, vdd: f64) -> f64 {
        if !self.internal_enabled() && !(ch == 18 && self.ccr & 1 << 22 != 0) {
            return 0.0;
        }
        match (self.family, ch) {
            (Family::F1, 16) => 1.43,
            (Family::F1, _) => 1.20,
            (Family::F4, 16) => 0.76,
            (Family::F4, 17) => 1.21,
            (Family::F4, _) => vdd / 4.0,
        }
    }

    fn resolution(&self) -> u32 {
        match self.family {
            Family::F1 => 12,
            Family::F4 => 12 - 2 * (self.cr1 >> 24 & 3),
        }
    }

    /// HCLK cycles of sampling and of conversion for channel `ch`
    /// (`adc_div` HCLK cycles per ADC clock, even).
    fn timing(&self, ch: u8, adc_div: u64) -> (u64, u64) {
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
        };
        (sample * adc_div / 2, conv * adc_div / 2)
    }

    fn sequence_len(&self) -> u8 {
        if self.cr1 & 1 << 8 != 0 {
            (self.sqr[0] >> 20 & 15) as u8 + 1
        } else {
            1
        }
    }

    fn channel_at(&self, index: u8) -> u8 {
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
        let code = if self.cr2 & 1 << 11 != 0 {
            match self.family {
                Family::F1 => code << 4,
                Family::F4 => code << (16 - bits),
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

    pub fn read(&mut self, off: u32) -> u32 {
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
                    Family::F1 => {
                        let sw = v & 1 << 22 != 0 && v & 1 << 20 != 0 && v >> 17 & 7 == 7;
                        was & 1 != 0 && (again || sw)
                    }
                    Family::F4 => v & 1 << 30 != 0,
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
}
