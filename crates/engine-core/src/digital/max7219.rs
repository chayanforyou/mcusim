//! MAX7219 LED display driver, as the common modules use it: one to eight
//! chips cascaded (DOUT of one into DIN of the next), each driving an 8×8 dot
//! matrix or eight 7-segment digits.
//!
//! Pins: DIN, CS (LOAD), CLK, DOUT. Data is shifted in on CLK rising edges
//! (most significant bit first, 16 bits per chip) and latched into every
//! chip's registers on the rising edge of CS; DOUT follows the end of the
//! chain, changing on CLK falling edges (16.5 clocks after DIN, as in the
//! datasheet). Registers: digits 0–7, decode mode (Code B font), intensity,
//! scan limit, shutdown and display test. Power-up: shut down, no decode.
//!
//! Supply: with its VCC and GND pins wired (`PowerPins`) the chip runs from
//! them; the datasheet's operating range is 4.0 V to 5.5 V. Below 4.0 V it
//! is off: DOUT floats, the display is blank and the registers return to
//! their power-up state (assumed: the datasheet does not describe
//! under-voltage behaviour). Unwired, it runs at `VCC`.
//!
//! Verified against the datasheet. Assumed for the modules: the screen puts
//! chip 0 (nearest DIN) leftmost; on a matrix digit `d` is row `d` from the
//! top with bit 7 the leftmost column (LedControl's order; the web draws its
//! default FC-16 module wiring from these registers with chip 0 rightmost,
//! max7219.tsx);
//! on a 7-segment module digit 0 is the rightmost. LED currents (supply load)
//! are not modelled.

use super::{ChipDef, DotScreen, Io, Logic, PinKind, Screen, SegmentScreen, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 3] = [
    param(&["MODULES"], 1.0),
    param(&["LAYOUT"], 0.0),
    param(&["VCC"], 5.0),
];

const DIN: usize = 0;
const CS: usize = 1;
const CLK: usize = 2;

/// Code B font: 0–9, −, E, H, L, P, blank (segments A–G in bits 6–0).
const CODE_B: [u8; 16] = [
    0x7E, 0x30, 0x6D, 0x79, 0x33, 0x5B, 0x5F, 0x70, 0x7F, 0x7B, 0x01, 0x4F, 0x37, 0x0E, 0x67, 0x00,
];

/// Lowest operating supply (V): datasheet, 4.0 V to 5.5 V.
const MIN_SUPPLY: f64 = 4.0;

/// Build a module of `MODULES` chips; `LAYOUT` 0 = 8×8 matrices, 1 = 8-digit 7-segment.
pub fn build(given: &ModelParams) -> Result<ChipDef, String> {
    let [modules, layout, vcc] = read("max7219", &PARAMS, given)?;
    if !(modules.fract() == 0.0 && (1.0..=8.0).contains(&modules) && vcc > 0.0) {
        return Err("max7219: need MODULES 1–8 and VCC > 0".into());
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let n = modules as usize;
    Ok(ChipDef {
        pins: vec![
            ("DIN".into(), PinKind::In),
            ("CS".into(), PinKind::In),
            ("CLK".into(), PinKind::In),
            ("DOUT".into(), PinKind::Out),
        ],
        logic: Box::new(Max7219 {
            chips: vec![Chip::default(); n],
            segments: layout >= 0.5,
            dout: false,
            changed: true,
        }),
        // Datasheet: VIH 3.5 V, VIL 0.8 V (at 5 V).
        timing: Timing {
            vcc,
            vil: 0.16 * vcc,
            vih: 0.7 * vcc,
            delay: 25e-9,
            transition: 10e-9,
            rout: 200.0,
            rin: 1e9,
            rpull: 35e3,
            ron: 100.0,
        },
    })
}

#[derive(Debug, Clone, Default)]
struct Chip {
    shift: u16,
    digits: [u8; 8],
    decode: u8,
    intensity: u8,
    scan_limit: u8,
    /// Normal operation (false: shut down, the power-up state).
    running: bool,
    test: bool,
}

impl Chip {
    fn latch(&mut self) {
        let [addr, data] = self.shift.to_be_bytes();
        match addr & 0x0F {
            d @ 1..=8 => self.digits[usize::from(d - 1)] = data,
            0x9 => self.decode = data,
            0xA => self.intensity = data & 0x0F,
            0xB => self.scan_limit = data & 0x07,
            0xC => self.running = data & 1 == 1,
            0xF => self.test = data & 1 == 1,
            _ => {}
        }
    }

    /// Segment or dot pattern shown for digit `d` (bit 7 DP / leftmost dot).
    fn shown(&self, d: usize) -> u8 {
        if self.test {
            return 0xFF;
        }
        if d > usize::from(self.scan_limit) {
            return 0;
        }
        let v = self.digits[d];
        if self.decode >> d & 1 == 1 {
            (v & 0x80) | CODE_B[usize::from(v & 0x0F)]
        } else {
            v
        }
    }
}

#[derive(Debug)]
struct Max7219 {
    chips: Vec<Chip>,
    segments: bool,
    dout: bool,
    changed: bool,
}

impl Logic for Max7219 {
    fn eval(&mut self, io: &mut Io<'_>) {
        if io.rose(CLK) && !io.inputs[CS] {
            let mut carry = io.inputs[DIN];
            for c in &mut self.chips {
                let out = c.shift >> 15 == 1;
                c.shift = c.shift << 1 | u16::from(carry);
                carry = out;
            }
        }
        if io.fell(CLK) {
            self.dout = self.chips.last().is_some_and(|c| c.shift >> 15 == 1);
        }
        if io.rose(CS) {
            for c in &mut self.chips {
                c.latch();
            }
            self.changed = true;
        }
        io.outputs[0] = Some(self.dout);
    }

    fn min_supply(&self) -> Option<f64> {
        Some(MIN_SUPPLY)
    }

    /// Power lost: every register back to its power-up state, the display blank.
    fn reset(&mut self, t: f64) -> f64 {
        self.chips.fill(Chip::default());
        self.dout = false;
        self.changed = true;
        t
    }

    fn screen(&mut self) -> Option<Screen> {
        if !std::mem::take(&mut self.changed) {
            return None;
        }
        // The display test lights everything even when shut down.
        let on = self.chips.iter().any(|c| c.running || c.test);
        let level = self
            .chips
            .iter()
            .map(|c| {
                if c.test {
                    1.0
                } else {
                    f32::from(c.intensity + 1) / 16.0
                }
            })
            .fold(0.0, f32::max);
        let lit = |c: &Chip| c.running || c.test;
        if self.segments {
            let digits = self
                .chips
                .iter()
                .flat_map(|c| {
                    (0..8)
                        .rev()
                        .map(move |d| if lit(c) { c.shown(d) } else { 0 })
                })
                .collect();
            return Some(Screen::Segments(SegmentScreen { digits, level, on }));
        }
        let n = self.chips.len();
        let mut pixels = vec![0u8; 8 * n];
        for (k, c) in self.chips.iter().enumerate() {
            for row in 0..8 {
                pixels[row * n + k] = if lit(c) { c.shown(row) } else { 0 };
            }
        }
        #[allow(clippy::cast_possible_truncation)]
        Some(Screen::Dots(DotScreen {
            width: (8 * n) as u16,
            height: 8,
            pixels,
            level,
            on,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Clock `words` (one 16-bit word per chip, first word for the farthest chip) into `m` and latch.
    fn send(m: &mut Max7219, t: &mut f64, words: &[u16]) {
        let mut prev = [false, true, false];
        let mut outs = [None];
        let mut step = |m: &mut Max7219, inputs: [bool; 3]| {
            *t += 1e-6;
            let mut io = Io {
                time: *t,
                inputs: &inputs,
                prev: &prev,
                analog: &[],
                outputs: &mut outs,
                analog_out: &mut [],
                switches: &mut [],
                wake: None,
                forecast: None,
                bursts: None,
            };
            m.eval(&mut io);
            prev = inputs;
        };
        step(m, [false, false, false]);
        for w in words {
            for b in (0..16).rev() {
                let bit = w >> b & 1 == 1;
                step(m, [bit, false, false]);
                step(m, [bit, false, true]);
            }
        }
        step(m, [false, false, false]);
        step(m, [false, true, false]);
    }

    fn module(n: usize, segments: bool) -> Max7219 {
        Max7219 {
            chips: vec![Chip::default(); n],
            segments,
            dout: false,
            changed: false,
        }
    }

    #[test]
    fn rows_land_on_the_matrix_of_their_chip() {
        let mut m = module(2, false);
        let mut t = 0.0;
        // Normal operation, full scan, then row 0 = 0x81 on chip 1 and 0x3C on chip 0.
        send(&mut m, &mut t, &[0x0C01, 0x0C01]);
        send(&mut m, &mut t, &[0x0B07, 0x0B07]);
        send(&mut m, &mut t, &[0x0181, 0x013C]);
        let Some(Screen::Dots(s)) = m.screen() else {
            panic!("a dot screen")
        };
        assert!(s.on);
        assert_eq!((s.width, s.height), (16, 8));
        assert_eq!(&s.pixels[..2], &[0x3C, 0x81]);
        assert!(m.screen().is_none(), "unchanged");
    }

    #[test]
    fn code_b_scan_limit_shutdown_and_test() {
        let mut m = module(1, true);
        let mut t = 0.0;
        send(&mut m, &mut t, &[0x0C01]);
        send(&mut m, &mut t, &[0x09FF]); // decode all digits
        send(&mut m, &mut t, &[0x0B01]); // digits 0 and 1 only
        send(&mut m, &mut t, &[0x0102]); // digit 0: '2'
        send(&mut m, &mut t, &[0x0287]); // digit 1: '7' with DP
        send(&mut m, &mut t, &[0x0305]); // digit 2: beyond the scan limit
        send(&mut m, &mut t, &[0x0A07]);
        let Some(Screen::Segments(s)) = m.screen() else {
            panic!("segments")
        };
        // Left to right: digits 7..0.
        assert_eq!(&s.digits[5..], &[0x00, 0xF0, 0x6D]);
        assert!((s.level - 0.5).abs() < 1e-6);
        send(&mut m, &mut t, &[0x0C00]);
        let Some(Screen::Segments(off)) = m.screen() else {
            panic!()
        };
        assert!(!off.on);
        send(&mut m, &mut t, &[0x0F01]);
        let Some(Screen::Segments(test)) = m.screen() else {
            panic!()
        };
        assert!(test.on && test.digits.iter().all(|&d| d == 0xFF));
    }
}
