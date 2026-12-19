//! 10-bit ADC (datasheet chapter 24).
//!
//! A conversion takes 13 ADC clocks (25 for the first after enabling) and
//! samples its input 1.5 clocks after the start (13.5 for the first). The
//! channel and reference are latched when a conversion starts. Auto
//! triggering is modelled for free-running mode only.

use crate::regs::*;

/// Internal bandgap reference (V).
const BANDGAP: f64 = 1.1;
/// Temperature-sensor channel voltage at 25 °C (V), typical.
const TEMP_SENSOR: f64 = 0.314;

#[derive(Debug, Clone, Default)]
pub(crate) struct Adc {
    /// Conversion in progress: (sample cycle, done cycle).
    busy: Option<(u64, u64)>,
    /// Channel and reference latched at the start.
    mux: u8,
    refs: u8,
    held: Option<u16>,
    /// The first conversion after ADEN is set takes longer.
    warm: bool,
    /// ADCL was read; ADCH is not updated until ADCH is read.
    locked: bool,
    /// Set by the run loop once a [`crate::Stop::Sample`] was returned.
    pub sample_allowed: bool,
}

impl Adc {
    fn clocks_div(d: &[u8]) -> u64 {
        match d[ADCSRA] & 7 {
            0 | 1 => 2,
            k => 1 << k,
        }
    }

    fn start(&mut self, d: &[u8], cycle: u64) {
        let div = Self::clocks_div(d);
        let (hold, len) = if self.warm { (3, 26) } else { (27, 50) }; // half clocks
        self.warm = true;
        self.mux = d[ADMUX] & 0x0F;
        self.refs = d[ADMUX] >> 6;
        self.held = None;
        self.busy = Some((cycle + hold * div / 2, cycle + len * div / 2));
    }

    /// A conversion is running.
    pub fn busy(&self) -> bool {
        self.busy.is_some()
    }

    /// The channel to sample now, if a conversion is at its sample point.
    pub fn wants_sample(&self, cycle: u64) -> Option<u8> {
        match self.busy {
            Some((at, _)) if self.held.is_none() && cycle >= at => Some(self.mux),
            _ => None,
        }
    }

    /// Take the sample from the given voltages.
    pub fn sample(&mut self, _d: &[u8], analog: [f64; 8], aref: f64, vcc: f64) {
        let vref = match self.refs {
            0 => aref,
            3 => BANDGAP,
            _ => vcc,
        };
        let vin = match self.mux {
            m @ 0..=7 => analog[m as usize],
            8 => TEMP_SENSOR,
            14 => BANDGAP,
            _ => 0.0,
        };
        let code = if vref > 0.0 {
            (vin / vref * 1024.0).floor().clamp(0.0, 1023.0) as u16
        } else {
            1023
        };
        self.held = Some(code);
        self.sample_allowed = false;
    }

    /// Advance over `(from, to]`.
    pub fn tick(&mut self, d: &mut [u8], _from: u64, to: u64) {
        let Some((_, done)) = self.busy else { return };
        if done > to {
            return;
        }
        let code = self.held.unwrap_or(0);
        if !self.locked {
            let v = if d[ADMUX] & 0x20 != 0 {
                code << 6
            } else {
                code
            };
            [d[ADCL], d[ADCH]] = v.to_le_bytes();
        }
        d[ADCSRA] |= 0x10; // ADIF
        self.busy = None;
        // Free running (ADATE with ADTS = 0) starts the next conversion at once.
        if d[ADCSRA] & 0xA0 == 0xA0 && d[ADCSRB] & 7 == 0 {
            self.start(d, done);
        } else {
            d[ADCSRA] &= !0x40; // ADSC
        }
    }

    /// Read ADCL / ADCH (ADCL locks the result registers until ADCH is read).
    pub fn read(&mut self, d: &[u8], a: usize) -> u8 {
        self.locked = a == ADCL;
        d[a]
    }

    /// A CPU write to an ADC register.
    pub fn write(&mut self, d: &mut [u8], a: usize, v: u8, cycle: u64) {
        match a {
            ADCSRA => {
                let old = d[ADCSRA];
                let flag = old & 0x10 & !(v & 0x10); // ADIF clears on writing 1
                let mut new = (v & !0x50) | flag | (old & 0x40);
                if v & 0x80 == 0 {
                    // Disabled: aborts any conversion.
                    self.busy = None;
                    self.warm = false;
                    new &= !0x40;
                } else if v & 0x40 != 0 && self.busy.is_none() {
                    new |= 0x40;
                    d[ADCSRA] = new;
                    self.start(d, cycle);
                }
                d[ADCSRA] = new;
            }
            ADCL | ADCH => {}
            _ => d[a] = v,
        }
    }
}
