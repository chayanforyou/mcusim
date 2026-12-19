//! The SAR ADCs and the two 8-bit DACs (ESP32 Technical Reference Manual,
//! chapter "On-Chip Sensors and Analog Signal Processing"; registers of
//! ESP-IDF's `sens_reg.h` and `rtc_io_reg.h`), as ESP-IDF's `adc_oneshot`
//! and `dac_oneshot` drivers use them.
//!
//! ADC: one-shot conversions of the RTC controller on both units. SENS
//! SAR_MEAS_START1 / START2: with MEAS_START_FORCE set (software start), a
//! rising MEAS_START_SAR samples the input at once, clears MEAS_DONE, and
//! sets it with the result in MEAS_DATA [`CONVERSION_US`] later. The
//! channel is the lowest bit of the pad bitmap EN_PAD (ADC1 channels 0–7
//! are GPIO36, 37, 38, 39, 32, 33, 34, 35; ADC2 channels 0–9 are GPIO4, 0,
//! 2, 15, 13, 12, 14, 27, 25, 26); none reads 0 V. The attenuation is the
//! channel's two bits of SAR_ATTEN1 / ATTEN2, the width SAR1 / SAR2
//! BIT_WIDTH of SAR_START_FORCE (9–12 bits: the top bits of the 12-bit
//! code), and the data are inverted unless SAR1 / SAR2 DATA_INV is set
//! (the drivers set it). A unit whose DIG_FORCE gives it to the digital
//! controller ignores the start. ADC2 is always free (no Wi-Fi arbiter).
//!
//! Transfer: the inverse of ESP-IDF's line-fitting calibration (ESP-IDF
//! `adc_cali_line_fitting.c`, Apache-2.0: per-unit gain and offset of each
//! attenuation, and at 11 dB the look-up table above code 2880) for a chip
//! whose eFuse Vref is 1100 mV, which the chip model burns (see
//! `crate::chip`): the code is the one whose calibrated voltage is nearest
//! the input, so `analogReadMilliVolts` returns the input to within a code
//! step. That gives about 75 mV (ADC1, 0 dB) to 142 mV (ADC1, 11 dB) of dead
//! band at the bottom and full scales of about 1.04 / 1.36 / 1.88 / 3.13 V
//! at 0 / 2.5 / 6 / 11 dB. Assumed: that a real chip of that Vref follows
//! the calibration exactly (no noise, offset spread or non-linearity
//! beyond the table), an input clipped to 0 V, the conversion time, an
//! ideal input (no sampling capacitor or input current).
//!
//! DAC: RTCIO PAD_DAC1 / PAD_DAC2 (GPIO25 / GPIO26). With XPD_DAC and
//! DAC_XPD_FORCE set the pad is driven to VDD · PDAC_DAC / 256 (the
//! datasheet's 0 … VDD · 255 / 256), over the digital function; the source
//! must be that register (SENS DAC_CW_EN clear, DAC_DIG_FORCE clear).
//!
//! Not modelled: the hall sensor, touch pads, temperature sensor, the ULP
//! / FSM-controlled starts and power-ups, the digital controller (I2S /
//! DMA continuous mode, pattern tables), the DAC's cosine generator and
//! DMA source (a DAC fed by them does not drive the pad), sample-cycle and
//! clock-divider settings, the ADC2 / Wi-Fi arbiter.

use crate::gpio::PINS;

/// SENS registers (0x3FF48800–0x3FF488FF).
pub(crate) const SENS: std::ops::RangeInclusive<u32> = 0x3ff4_8800..=0x3ff4_88ff;
/// RTCIO PAD_DAC1 and PAD_DAC2.
pub(crate) const PAD_DAC: [u32; 2] = [0x3ff4_8484, 0x3ff4_8488];
/// The pins of the two DACs.
pub(crate) const DAC_PINS: [usize; 2] = [25, 26];
/// GPIO of each channel of ADC1 and ADC2.
pub(crate) const ADC_PINS: [&[usize]; 2] = [
    &[36, 37, 38, 39, 32, 33, 34, 35],
    &[4, 0, 2, 15, 13, 12, 14, 27, 25, 26],
];
/// Time from the start to MEAS_DONE (assumed).
pub(crate) const CONVERSION_US: u64 = 8;

// SENS register offsets.
const READ_CTRL: u32 = 0x00;
const START_FORCE: u32 = 0x2c;
const ATTEN: [u32; 2] = [0x34, 0x38];
const MEAS_START: [u32; 2] = [0x54, 0x94];
const READ_CTRL2: u32 = 0x90;
const DAC_CTRL1: u32 = 0x98;
const DAC_CTRL2: u32 = 0x9c;
const MEAS_CTRL2: u32 = 0xa0;

/// eFuse Vref (mV) the calibration is evaluated for.
const VREF: u32 = 1100;
/// ESP-IDF line fitting (Vref characterization): gain per attenuation
/// (× Vref / 2^28 mV per code) and offset (mV) of ADC1 and ADC2.
const SCALE: [[u32; 4]; 2] = [
    [57431, 76236, 105481, 196602],
    [57236, 76175, 105678, 197170],
];
const OFFSET: [[u32; 4]; 2] = [[75, 78, 107, 142], [63, 66, 89, 128]];
/// ESP-IDF's 11 dB look-up tables (mV at codes 2880, 2944, … 4096) for
/// Vref 1000 and 1200 mV, of ADC1 and ADC2.
const LUT: [[[u32; 20]; 2]; 2] = [
    [
        [
            2240, 2297, 2352, 2405, 2457, 2512, 2564, 2616, 2664, 2709, 2754, 2795, 2832, 2868,
            2903, 2937, 2969, 3000, 3030, 3060,
        ],
        [
            2667, 2706, 2745, 2780, 2813, 2844, 2873, 2901, 2928, 2956, 2982, 3006, 3032, 3059,
            3084, 3110, 3135, 3160, 3184, 3209,
        ],
    ],
    [
        [
            2238, 2293, 2347, 2399, 2451, 2507, 2561, 2613, 2662, 2710, 2754, 2792, 2831, 2869,
            2904, 2937, 2968, 2999, 3029, 3059,
        ],
        [
            2657, 2698, 2738, 2774, 2807, 2838, 2867, 2894, 2921, 2946, 2971, 2996, 3020, 3043,
            3067, 3092, 3116, 3139, 3162, 3185,
        ],
    ],
];

/// The voltage (mV) ESP-IDF's line-fitting calibration gives for 12-bit
/// code `raw` of `unit` (0, 1) at attenuation `atten` (0–3), Vref
/// [`VREF`]: its integer maths, step by step.
fn calibrated_mv(unit: usize, atten: usize, raw: u32) -> u32 {
    let raw = raw.min(4095);
    let a = (VREF * SCALE[unit][atten]) >> 12;
    let line = ((a * raw + 0x8000) >> 16) + OFFSET[unit][atten];
    if atten != 3 || raw < 2880 {
        return line;
    }
    let (i, x1) = ((raw >> 6) as usize - 45, raw & !63);
    let (lo, hi) = (&LUT[unit][0], &LUT[unit][1]);
    let at = |k: usize| (1200 - VREF) * lo[k] + (VREF - 1000) * hi[k];
    let lut = (at(i) * (x1 + 64 - raw) + at(i + 1) * (raw - x1) + 6400) / 12800;
    if raw > 2944 {
        lut
    } else {
        let w = raw - 2880;
        (line * (64 - w) + lut * w + 32) >> 6
    }
}

/// The 12-bit code whose calibrated voltage is nearest `mv`.
fn code_of(unit: usize, atten: usize, mv: f64) -> u32 {
    let f = |raw| f64::from(calibrated_mv(unit, atten, raw));
    let (mut k, mut hi) = (0, 4096);
    while k < hi {
        let m = (k + hi) / 2;
        if f(m) < mv {
            k = m + 1;
        } else {
            hi = m;
        }
    }
    match k {
        0 => 0,
        4096 => 4095,
        k if mv - f(k - 1) < f(k) - mv => k - 1,
        k => k,
    }
}

/// One SAR unit's conversion.
#[derive(Debug, Clone, Copy, Default)]
struct Unit {
    /// Cycle the pending sample is due at.
    sample_at: Option<u64>,
    /// Cycle MEAS_DONE sets at (`None`: never started).
    done_at: Option<u64>,
    /// MEAS_DATA before and after the conversion.
    old: u32,
    data: u32,
}

#[derive(Debug, Clone)]
pub(crate) struct Analog {
    /// SENS registers by word (read / write fields).
    sens: Vec<u32>,
    pad_dac: [u32; 2],
    units: [Unit; 2],
    /// Voltage at each pin.
    pub volts: Vec<f64>,
}

impl Analog {
    pub fn new() -> Self {
        let mut sens = vec![0; 64];
        // Reset values (sens_reg.h): 12-bit widths, 11 dB everywhere, the
        // DACs' cosine generator selected.
        for (off, v) in [
            (READ_CTRL, 3 << 16),
            (READ_CTRL2, 3 << 16),
            (START_FORCE, 0xf),
            (ATTEN[0], u32::MAX),
            (ATTEN[1], u32::MAX),
            (DAC_CTRL2, 3 << 24),
            (MEAS_CTRL2, 3),
        ] {
            sens[off as usize / 4] = v;
        }
        Self {
            sens,
            pad_dac: [0; 2],
            units: [Unit::default(); 2],
            volts: vec![0.0; PINS],
        }
    }

    fn reg(&self, off: u32) -> u32 {
        self.sens[(off as usize & 0xff) / 4]
    }

    /// Read SENS register at offset `off` at cycle `now`.
    pub fn read(&self, off: u32, now: u64) -> u32 {
        match MEAS_START.iter().position(|&o| o == off) {
            Some(n) => {
                let u = &self.units[n];
                let done = u.sample_at.is_none() && u.done_at.is_some_and(|d| now >= d);
                let data = if done { u.data } else { u.old };
                self.reg(off) & !0x1_ffff | u32::from(done) << 16 | data
            }
            // MEAS_STATUS (SAR_SLAVE_ADDR1 bits 22–29) reads idle.
            _ => self.reg(off),
        }
    }

    /// Write SENS register at offset `off` at cycle `now`; `cycles_per_us`
    /// sets the conversion time. True if a DAC may have changed.
    pub fn write(&mut self, off: u32, v: u32, now: u64, cycles_per_us: u64) -> bool {
        let old = self.reg(off);
        if let Some(n) = MEAS_START.iter().position(|&o| o == off) {
            let rtc = self.reg([READ_CTRL, READ_CTRL2][n]) >> [27, 28][n] & 1 == 0;
            let start = v & !old & 1 << 17 != 0 && v & 1 << 18 != 0;
            if start && rtc {
                let old = self.read(off, now) & 0xffff;
                let u = &mut self.units[n];
                u.old = old;
                u.sample_at = Some(now);
                u.done_at = Some(now + CONVERSION_US * cycles_per_us);
            }
        }
        self.sens[(off as usize & 0xff) / 4] = v;
        matches!(off, DAC_CTRL1 | DAC_CTRL2)
    }

    pub fn read_pad_dac(&self, n: usize) -> u32 {
        self.pad_dac[n]
    }

    pub fn write_pad_dac(&mut self, n: usize, v: u32) {
        self.pad_dac[n] = v;
    }

    /// The code DAC `n` puts on its pad, if it is on.
    pub fn dac(&self, n: usize) -> Option<u8> {
        let p = self.pad_dac[n];
        let powered = p & (1 << 18 | 1 << 10) == 1 << 18 | 1 << 10;
        let cw = self.reg(DAC_CTRL2) >> (24 + n) & 1 != 0;
        let dma = self.reg(DAC_CTRL1) >> 22 & 1 != 0;
        (powered && !cw && !dma).then_some((p >> 19) as u8)
    }

    /// The earliest cycle a sample is due at, if one is pending.
    pub fn sample_due(&self) -> Option<u64> {
        self.units.iter().filter_map(|u| u.sample_at).min()
    }

    /// Take the samples due at or before `now`.
    pub fn sample(&mut self, now: u64) {
        for n in 0..2 {
            if self.units[n].sample_at.is_some_and(|at| at <= now) {
                self.units[n].data = self.convert(n);
                self.units[n].sample_at = None;
            }
        }
    }

    /// MEAS_DATA of a conversion of unit `n` now.
    fn convert(&self, n: usize) -> u32 {
        let start = self.reg(MEAS_START[n]);
        let pads = start >> 19 & 0xfff;
        let ch = pads.trailing_zeros() as usize;
        let volts = ADC_PINS[n].get(ch).map_or(0.0, |&p| self.volts[p]);
        let atten = (self.reg(ATTEN[n]) >> (2 * ch % 32) & 3) as usize;
        let bits = 9 + (self.reg(START_FORCE) >> (2 * n) & 3);
        let code = code_of(n, atten, volts.max(0.0) * 1000.0) >> (12 - bits);
        let inv = self.reg([READ_CTRL, READ_CTRL2][n]) >> [28, 29][n] & 1 != 0;
        if inv {
            code
        } else {
            !code & ((1 << bits) - 1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Convert `volts` on ADC `unit` channel `ch` with attenuation `atten`
    /// and `bits`, as the oneshot driver sets it up.
    fn read(a: &mut Analog, unit: usize, ch: u32, atten: u32, bits: u32, volts: f64) -> u32 {
        a.volts.fill(0.0);
        a.volts[ADC_PINS[unit][ch as usize]] = volts;
        a.write(READ_CTRL, 1 << 28, 0, 80);
        a.write(READ_CTRL2, 1 << 29, 0, 80);
        a.write(START_FORCE, (bits - 9) * 5, 0, 80);
        a.write(ATTEN[unit], atten << (2 * ch), 0, 80);
        let off = MEAS_START[unit];
        a.write(off, 1 << 31 | 1 << (19 + ch) | 1 << 18, 0, 80);
        a.write(off, 1 << 31 | 1 << (19 + ch) | 1 << 18 | 1 << 17, 100, 80);
        assert_eq!(a.read(off, 100) >> 16 & 1, 0);
        assert_eq!(a.sample_due(), Some(100));
        a.sample(100);
        let end = 100 + CONVERSION_US * 80;
        assert_eq!(a.read(off, end - 1) >> 16 & 1, 0, "done early");
        let r = a.read(off, end);
        assert_eq!(r >> 16 & 1, 1);
        r & 0xffff
    }

    #[test]
    fn codes_follow_the_calibration_for_each_attenuation_and_unit() {
        let mut a = Analog::new();
        for unit in 0..2 {
            for atten in 0..4 {
                let top = f64::from(calibrated_mv(unit, atten as usize, 4095)) / 1000.0;
                for k in 1..10 {
                    let v = 0.15 + (top - 0.2) * f64::from(k) / 10.0;
                    let code = read(&mut a, unit, 0, atten, 12, v);
                    let mv = f64::from(calibrated_mv(unit, atten as usize, code));
                    assert!((mv - v * 1000.0).abs() <= 1.0, "{unit} {atten} {v}: {mv}");
                }
                assert_eq!(read(&mut a, unit, 0, atten, 12, 0.0), 0);
                assert_eq!(read(&mut a, unit, 0, atten, 12, 3.3), 4095);
            }
        }
        // Full scales (mV at code 4095) and the dead band.
        let full: Vec<u32> = (0..4).map(|k| calibrated_mv(0, k, 4095)).collect();
        assert_eq!(full, [1039, 1357, 1877, 3134]);
        assert_eq!(calibrated_mv(0, 3, 0), 142);
        assert_eq!(read(&mut a, 0, 0, 3, 12, 0.1), 0);
        // 1.0 V at 11 dB: (1000 − 142) / 0.8056 mV per code.
        assert_eq!(read(&mut a, 0, 0, 3, 12, 1.0), 1065);
    }

    /// The driver's maths dip by 1 mV twice in ADC2's 11 dB blend.
    /// Convert again on unit `unit` channel `ch` with the voltages as they
    /// are.
    fn convert_again(a: &mut Analog, unit: usize, ch: u32) -> u32 {
        let off = MEAS_START[unit];
        a.write(off, 1 << 31 | 1 << (19 + ch) | 1 << 18, 0, 80);
        a.write(off, 1 << 31 | 1 << (19 + ch) | 1 << 18 | 1 << 17, 0, 80);
        a.sample(0);
        a.read(off, 1 << 20) & 0xffff
    }

    #[test]
    fn calibration_never_falls_more_than_a_millivolt() {
        for unit in 0..2 {
            for atten in 0..4 {
                for raw in 1..4096 {
                    let (a, b) = (
                        calibrated_mv(unit, atten, raw - 1),
                        calibrated_mv(unit, atten, raw),
                    );
                    assert!(b + 1 >= a, "{unit} {atten} {raw}");
                }
            }
        }
    }

    #[test]
    fn channels_widths_and_inversion() {
        let mut a = Analog::new();
        // Channel → GPIO (TRM, "RTC_MUX Pin List"), each pin at its own
        // voltage.
        let gpios: [&[usize]; 2] = [
            &[36, 37, 38, 39, 32, 33, 34, 35],
            &[4, 0, 2, 15, 13, 12, 14, 27, 25, 26],
        ];
        for (unit, pins) in gpios.iter().enumerate() {
            for (ch, &p) in pins.iter().enumerate() {
                let v = 0.2 + 0.02 * p as f64;
                let c = read(&mut a, unit, ch as u32, 0, 12, v);
                a.volts = (0..PINS).map(|k| 0.2 + 0.02 * k as f64).collect();
                let c2 = convert_again(&mut a, unit, ch as u32);
                assert_eq!(c, c2, "{unit} {ch}");
                assert_eq!(c, code_of(unit, 0, v * 1000.0), "{unit} {ch}");
            }
        }
        let c12 = read(&mut a, 0, 6, 3, 12, 2.0);
        assert_eq!(read(&mut a, 0, 6, 3, 9, 2.0), c12 >> 3);
        assert_eq!(read(&mut a, 0, 6, 3, 10, 2.0), c12 >> 2);
        // Without DATA_INV the raw data are inverted.
        a.write(READ_CTRL, 0, 0, 80);
        a.write(START_FORCE, 0xf, 0, 80);
        let off = MEAS_START[0];
        a.write(off, 1 << 31 | 1 << 25 | 1 << 18, 0, 80);
        a.write(off, 1 << 31 | 1 << 25 | 1 << 18 | 1 << 17, 0, 80);
        a.sample(0);
        assert_eq!(a.read(off, 1 << 20) & 0xffff, !c12 & 0xfff);
        // Without the software start force nothing starts.
        a.write(off, 0, 0, 80);
        a.write(off, 1 << 17, 0, 80);
        assert_eq!(a.sample_due(), None);
    }

    #[test]
    fn dac_drives_when_powered_from_its_register() {
        let mut a = Analog::new();
        let on = |code: u32| code << 19 | 1 << 18 | 1 << 17 | 1 << 10;
        a.write_pad_dac(0, on(200));
        // Reset: the cosine generator is the source.
        assert_eq!(a.dac(0), None);
        a.write(DAC_CTRL2, 0, 0, 80);
        assert_eq!(a.dac(0), Some(200));
        assert_eq!(a.dac(1), None);
        a.write_pad_dac(1, on(17) & !(1 << 18));
        assert_eq!(a.dac(1), None);
        a.write_pad_dac(1, on(17));
        assert_eq!(a.dac(1), Some(17));
        a.write(DAC_CTRL1, 1 << 22, 0, 80);
        assert_eq!(a.dac(1), None);
    }
}
