//! The SAR ADC on the TOUT pin (Arduino's A0), as the NONOS SDK's
//! `system_adc_read` drives it (read from its disassembly, `test_tout` and
//! `read_sar_dout`): it sets bit 1 of SAR_CTRL (0x60000D50) from 0 to 1,
//! waits while bits 24–26 (the SAR state) are not 0, then reads eight
//! samples from 0x60000D80–0x60000D9C. Each word holds an inverted 11-bit
//! sample; the SDK keeps bits 8–10, corrects the low byte to
//! `min((lo − 21)·279 / 256, 255)`, averages the eight as
//! `(sum + 8) >> 4` and scales by 12 / 11, capped at 1024.
//!
//! Modelled: the conversion is started by that edge, samples the pin once,
//! at the start, and is busy for [`CONVERSION_US`]; the eight words hold the
//! sample `code = 1875.5 · V` (11 bits) encoded so that the SDK's
//! correction gives it back (to within one code). 1875.5 per volt makes
//! `system_adc_read` return 1023 at 1.0 V (the datasheet's 0–1.0 V
//! range), saturating at 1024 above about 1.0 V.
//!
//! Assumed: the scale (fitted to the documented range, not measured), the
//! conversion time, one sample for all eight words, an ideal input (no
//! noise, offset or input current). Not modelled: VDD33 measurement
//! (`ADC_MODE(ADC_VCC)`), `system_adc_read_fast` timing, the analog I2C
//! settings the SDK writes around the conversion.

/// SAR_CTRL: start (bit 1), state (bits 24–26).
pub(crate) const CTRL: u32 = 0x6000_0d50;
/// The eight sample words.
pub(crate) const RESULTS: std::ops::RangeInclusive<u32> = 0x6000_0d80..=0x6000_0d9f;
/// Conversion time of the eight samples (assumed).
pub(crate) const CONVERSION_US: u64 = 64;
/// Linear 11-bit code per volt at TOUT (assumed; see the module notes).
const CODE_PER_VOLT: f64 = 1875.5;

#[derive(Debug, Clone, Default)]
pub(crate) struct Sar {
    ctrl: u32,
    /// Cycle the pending sample is due at.
    sample_at: Option<u64>,
    /// Cycle the conversion ends at.
    done_at: u64,
    words: [u32; 8],
    /// Voltage at TOUT.
    pub volts: f64,
}

impl Sar {
    /// Write SAR_CTRL at cycle `now`; `cycles_per_us` sets the conversion
    /// time.
    pub fn write_ctrl(&mut self, v: u32, now: u64, cycles_per_us: u64) {
        if v & 2 != 0 && self.ctrl & 2 == 0 {
            self.sample_at = Some(now);
            self.done_at = now + CONVERSION_US * cycles_per_us;
        }
        self.ctrl = v & !(7 << 24);
    }

    pub fn read_ctrl(&self, now: u64) -> u32 {
        let busy = self.sample_at.is_some() || now < self.done_at;
        self.ctrl | u32::from(busy) << 24
    }

    pub fn read_result(&self, addr: u32) -> u32 {
        self.words[((addr - RESULTS.start()) / 4) as usize]
    }

    /// The cycle a sample is due at, if one is pending.
    pub fn sample_due(&self) -> Option<u64> {
        self.sample_at
    }

    /// Take the pending sample of `volts`.
    pub fn sample(&mut self) {
        self.sample_at = None;
        let code = (self.volts * CODE_PER_VOLT).round().clamp(0.0, 2047.0) as u32;
        self.words = [!encode(code); 8];
    }
}

/// The raw sample whose SDK correction gives `code` (or the next code up,
/// where the correction skips it).
fn encode(code: u32) -> u32 {
    let lo = code & 0xff;
    code & 0x700 | (21 + (lo * 256).div_ceil(279)).min(255)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `system_adc_read`'s maths on the eight words (see the module notes).
    fn sdk_read(words: &[u32]) -> u32 {
        let sum: u32 = words
            .iter()
            .map(|w| {
                let raw = !w & 0x7ff;
                let lo = (((raw & 0xff).saturating_sub(21) * 279) >> 8).min(255);
                raw & 0x700 | lo
            })
            .sum();
        let r = (sum + 8) >> 4;
        (12 * r / 11).min(1024)
    }

    #[test]
    fn sdk_reads_1023_per_volt() {
        let mut s = Sar::default();
        let mut worst = 0i32;
        for mv in 0..=1000 {
            s.volts = f64::from(mv) / 1000.0;
            s.write_ctrl(0, 0, 80);
            s.write_ctrl(2, 0, 80);
            assert!(s.read_ctrl(0) >> 24 & 7 != 0);
            s.sample();
            assert_eq!(s.read_ctrl(64 * 80) >> 24 & 7, 0);
            let got = sdk_read(&s.words) as i32;
            let want = (1023.0 * s.volts).round() as i32;
            worst = worst.max((got - want).abs());
        }
        assert!(worst <= 1, "{worst}");
        s.volts = 1.2;
        s.sample();
        assert_eq!(sdk_read(&s.words), 1024);
    }
}
