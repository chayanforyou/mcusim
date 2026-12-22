//! ADC1 (RM0016 §24): 10 bits in 14 ADC clocks; single, continuous,
//! buffered and scan conversions, both alignments, the analog watchdog.
//! Conversions started by TIM1 or the ADC_ETR pin are not modelled.

use crate::pins::analog_pin;

// CSR.
const EOC: u8 = 1 << 7;
const AWD: u8 = 1 << 6;
const EOCIE: u8 = 1 << 5;
const AWDIE: u8 = 1 << 4;
// CR1, CR2, CR3.
const ADON: u8 = 1;
const CONT: u8 = 1 << 1;
const ALIGN: u8 = 1 << 3;
const SCAN: u8 = 1 << 1;
const DBUF: u8 = 1 << 7;
const OVR: u8 = 1 << 6;

/// ADC clocks of a conversion; the input is held after the first ones.
const CONVERSION: u64 = 14;
const SAMPLING: u64 = 3;
/// Buffer registers.
const BUFFERS: usize = 10;

#[derive(Clone, Debug)]
pub(crate) struct Adc {
    csr: u8,
    /// CR1 to CR3.
    cr: [u8; 3],
    result: u16,
    buffer: [u16; BUFFERS],
    /// Buffers written and not read yet.
    unread: u16,
    /// Thresholds (high, low) as their registers, status and control of the
    /// watchdog by channel.
    limits: [u8; 4],
    status: u16,
    control: u16,
    schmitt_off: u16,
    /// Channel or buffer being converted, its start, and its sample.
    running: Option<(u8, u64)>,
    sample: Option<u16>,
    /// Cycle from which the ADC is awake.
    awake_at: u64,
}

impl Default for Adc {
    fn default() -> Self {
        Self {
            csr: 0,
            cr: [0; 3],
            result: 0,
            buffer: [0; BUFFERS],
            unread: 0,
            limits: [0x03, 0xff, 0, 0],
            status: 0,
            control: 0,
            schmitt_off: 0,
            running: None,
            sample: None,
            awake_at: 0,
        }
    }
}

impl Adc {
    fn on(&self) -> bool {
        self.cr[0] & ADON != 0
    }

    fn scans(&self) -> bool {
        self.cr[1] & SCAN != 0
    }

    fn buffered(&self) -> bool {
        self.scans() || self.cr[2] & DBUF != 0 && self.cr[0] & CONT != 0
    }

    /// fMASTER cycles per ADC clock.
    fn clock(&self) -> u64 {
        [2, 3, 4, 6, 8, 10, 12, 18][usize::from(self.cr[0] >> 4 & 7)]
    }

    /// Sets of pins: the one that is disconnected from its port, and those
    /// whose digital input is off.
    pub fn pins(&self) -> (u32, u32) {
        let set = |c: u8| analog_pin(c).map_or(0, |k| 1 << k);
        let looks_at = if self.on() {
            set(self.running.map_or(self.csr & 15, |r| self.input(r.0)))
        } else {
            0
        };
        let mut blind = looks_at;
        if self.schmitt_off != 0 {
            blind |= (0..10)
                .filter(|&c| self.schmitt_off >> c & 1 != 0)
                .fold(0, |all, c| all | set(c));
        }
        (looks_at, blind)
    }

    /// Analog input of conversion `n` of a sequence.
    fn input(&self, n: u8) -> u8 {
        if self.scans() {
            n
        } else {
            self.csr & 15
        }
    }

    pub fn irq(&self) -> bool {
        self.csr & (EOC | EOCIE) == EOC | EOCIE || self.csr & (AWD | AWDIE) == AWD | AWDIE
    }

    pub fn next_event(&self) -> u64 {
        self.running.map_or(u64::MAX, |(_, start)| {
            let clocks = if self.sample.is_none() {
                SAMPLING
            } else {
                CONVERSION
            };
            start + clocks * self.clock()
        })
    }

    /// The input that must be sampled now, at `next_event`.
    pub fn sample_due(&self) -> Option<u8> {
        match self.running {
            Some((n, _)) if self.sample.is_none() => Some(self.input(n)),
            _ => None,
        }
    }

    /// Take the sample: `ratio` of the input to the supply.
    pub fn take_sample(&mut self, ratio: f64) {
        // Full scale is 1024 steps, the last one missing.
        self.sample = Some((ratio * 1024.0).clamp(0.0, 1023.0) as u16);
    }

    /// End of a conversion, at `now`.
    pub fn service(&mut self, now: u64) {
        let (Some((n, _)), Some(value)) = (self.running.take(), self.sample.take()) else {
            return;
        };
        let last = if self.scans() {
            self.csr & 15
        } else if self.buffered() {
            BUFFERS as u8 - 1
        } else {
            0
        };
        let limit = |k: usize| u16::from(self.limits[k]) << 2 | u16::from(self.limits[k + 1] & 3);
        let outside = value > limit(0) || value < limit(2);
        if self.buffered() {
            let bit = 1 << n;
            if let Some(b) = self.buffer.get_mut(usize::from(n)) {
                *b = value;
            }
            if self.unread & bit != 0 {
                self.cr[2] |= OVR;
            }
            self.unread |= bit;
            if outside && self.control & bit != 0 {
                self.status |= bit;
                self.csr |= AWD;
            }
        } else {
            self.result = value;
            if outside {
                self.csr |= AWD;
            }
        }
        if n < last {
            self.running = Some((n + 1, now));
            return;
        }
        self.csr |= EOC;
        if self.cr[0] & CONT != 0 {
            self.running = Some((0, now));
        }
    }

    fn aligned(&self, value: u16, right: bool) -> [u8; 2] {
        if right {
            value.to_be_bytes()
        } else {
            [(value >> 2) as u8, value as u8 & 3]
        }
    }

    /// Read the register at 0x53E0 + `off`.
    pub fn read(&mut self, off: u16) -> u8 {
        let right = self.cr[1] & ALIGN != 0;
        match off {
            0x00..=0x13 => {
                let k = usize::from(off / 2);
                self.unread &= !(1 << k);
                self.aligned(self.buffer[k], right)[usize::from(off & 1)]
            }
            0x20 => match self.running {
                Some((n, _)) if self.scans() => self.csr & 0xf0 | n,
                _ => self.csr,
            },
            0x21..=0x23 => self.cr[usize::from(off - 0x21)],
            0x24 | 0x25 => self.aligned(self.result, right)[usize::from(off & 1)],
            0x26 | 0x27 => self.schmitt_off.to_be_bytes()[usize::from(off & 1)],
            0x28..=0x2b => self.limits[usize::from(off - 0x28)],
            0x2c | 0x2d => self.status.to_be_bytes()[usize::from(off & 1)],
            0x2e | 0x2f => self.control.to_be_bytes()[usize::from(off & 1)],
            _ => 0,
        }
    }

    /// Write the register at 0x53E0 + `off`; `wake`: cycles the ADC needs to
    /// wake up.
    pub fn write(&mut self, off: u16, v: u8, now: u64, wake: u64) {
        let put = |word: &mut u16| {
            let mut b = word.to_be_bytes();
            b[usize::from(off & 1)] = v;
            *word = u16::from_be_bytes(b);
        };
        match off {
            0x20 => {
                let channel = self.csr & 15;
                self.csr = v & (self.csr | !(EOC | AWD));
                if v & 15 != channel && self.running.is_some() && !self.scans() {
                    // Another channel starts the conversion over.
                    self.running = Some((0, now));
                    self.sample = None;
                }
            }
            0x21 => {
                let was = std::mem::replace(&mut self.cr[0], v & 0x73);
                if v & ADON == 0 {
                    self.running = None;
                    self.sample = None;
                } else if was & ADON == 0 {
                    self.awake_at = now + wake;
                } else if was == self.cr[0] && self.running.is_none() {
                    self.cr[2] &= !OVR;
                    self.running = Some((0, now.max(self.awake_at)));
                }
            }
            0x22 => self.cr[1] = v & 0x7a,
            0x23 => self.cr[2] = v & (self.cr[2] | !OVR) & 0xc0,
            0x26 | 0x27 => put(&mut self.schmitt_off),
            0x28..=0x2b => self.limits[usize::from(off - 0x28)] = v,
            0x2c | 0x2d => {
                let old = self.status;
                put(&mut self.status);
                self.status &= old;
            }
            0x2e | 0x2f => put(&mut self.control),
            _ => {}
        }
    }
}
