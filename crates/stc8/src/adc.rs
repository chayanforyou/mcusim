//! The 10-bit ADC: sampling stops the run so the pin voltage is current.

use crate::chip::Stc8;
use crate::pins::PINS;
use crate::regs::*;

const POWER: u8 = 0x80;
const START: u8 = 0x40;
const FLAG: u8 = 0x20;
/// Channel 15: the internal reference (V).
const INTERNAL_REFERENCE: f64 = 1.19;

#[derive(Clone, Debug, Default)]
pub(crate) struct Adc {
    /// Voltage at each pin.
    pub volts: [f64; PINS],
    /// Clocks left in the conversion.
    left: u32,
    /// `left` when the sampling capacitor lets go.
    sample_at: u32,
    due: bool,
    result: u16,
    finished: bool,
}

impl Adc {
    pub fn reset(&mut self) {
        *self = Self {
            volts: self.volts,
            ..Self::default()
        };
    }

    #[inline]
    pub fn tick(&mut self) {
        if self.left > 0 {
            self.left -= 1;
            self.due |= self.left == self.sample_at;
            self.finished = self.left == 0;
        }
    }

    pub fn skip(&mut self, n: u32) {
        self.left = self.left.saturating_sub(n);
    }

    /// Clocks to the sample or the end of the conversion.
    pub fn due(&self) -> u32 {
        match self.left {
            0 => u32::MAX,
            n if n > self.sample_at => n - self.sample_at,
            n => n,
        }
    }

    pub fn sample_due(&self) -> bool {
        self.due
    }

    pub fn done(&mut self) -> bool {
        std::mem::take(&mut self.finished)
    }
}

impl Stc8 {
    pub(crate) fn write_adc(&mut self, v: u8) {
        let busy = self.adc.left > 0;
        // START stays set until the conversion ends.
        self.put(ADC_CONTR, if busy { v | START } else { v });
        if v & POWER == 0 {
            self.adc.reset();
            self.lower(ADC_CONTR, START);
        } else if v & START != 0 && !busy {
            // Set-up, sampling, hold, then 10 bits, in ADC clocks.
            let tim = u32::from(self.xsfr[usize::from(ADCTIM)]);
            let clock = 2 * (u32::from(self.sfr(ADCCFG) & 0x0F) + 1);
            let rest = (tim >> 5 & 3) + 1 + 10;
            self.adc.sample_at = rest * clock;
            self.adc.left = ((tim >> 7) + 1 + (tim & 0x1F) + 1 + rest) * clock;
        }
    }

    pub(crate) fn take_sample(&mut self) {
        self.adc.due = false;
        let channel = self.sfr(ADC_CONTR) & 0x0F;
        let volts = match channel {
            15 => INTERNAL_REFERENCE,
            k => self.adc.volts.get(usize::from(k)).copied().unwrap_or(0.0),
        };
        self.adc.result = (volts / self.vcc * 1024.0).clamp(0.0, 1023.0) as u16;
    }

    pub(crate) fn finish_conversion(&mut self) {
        let r = self.adc.result;
        // RESFMT: right aligned, else the high 8 bits first.
        let r = if self.sfr(ADCCFG) & 0x20 != 0 {
            r
        } else {
            r << 6
        };
        let [high, low] = r.to_be_bytes();
        self.put(ADC_RES, high);
        self.put(ADC_RESL, low);
        let v = self.sfr(ADC_CONTR);
        self.put(ADC_CONTR, v & !START | FLAG);
    }
}
