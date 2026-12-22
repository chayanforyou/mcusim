//! HUB75 RGB LED matrix panel (`hub75`): WIDTH × HEIGHT, scanning two rows
//! at a time (row r and r + HEIGHT/2, 1/8, 1/16 or 1/32 scan).
//!
//! Pins R1 G1 B1 R2 G2 B2, A B C D E (row address), CLK, LAT, OE (all In).
//! Each CLK rising edge shifts the six colour bits in; after WIDTH clocks the
//! first one sits in column 0 (left). LAT rising copies the shift registers
//! to the outputs. While OE is low the outputs light the addressed rows.
//!
//! The picture is what an eye (or camera) sees: each LED's share of the time
//! it was lit, over the time since the last picture, scaled so a row lit for
//! its whole scan slot is full brightness. So the binary-coded modulation
//! that drivers (PxMatrix, Protomatter) use gives their colour depth.
//!
//! Verified against the common HUB75 driver behaviour (ICN2037 / FM6124:
//! 16-bit constant-current shift registers, latch, output enable). Assumed:
//! a plain 2-row scan (no outdoor 1/4-scan mappings), ghosting and LED
//! current not modelled; a picture covers at least 1 ms.

use super::st77xx::base64;
use super::{ChipDef, ColorScreen, Io, Logic, PinKind, Screen, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 3] = [
    param(&["WIDTH"], 64.0),
    param(&["HEIGHT"], 32.0),
    param(&["VCC"], 5.0),
];
const NAMES: [&str; 14] = [
    "R1", "G1", "B1", "R2", "G2", "B2", "A", "B", "C", "D", "E", "CLK", "LAT", "OE",
];
const ADDR: usize = 6;
const CLK: usize = 11;
const LAT: usize = 12;
const OE: usize = 13;

/// A HUB75 panel.
pub fn build(given: &ModelParams) -> Result<ChipDef, String> {
    let [width, height, vcc] = read("hub75", &PARAMS, given)?;
    if !(8.0..=128.0).contains(&width) || ![16.0, 32.0, 64.0].contains(&height) {
        return Err("hub75: WIDTH 8–128, HEIGHT 16, 32 or 64".into());
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let (width, height) = (width as usize, height as usize);
    Ok(ChipDef {
        pins: NAMES
            .iter()
            .map(|n| ((*n).to_owned(), PinKind::In))
            .collect(),
        logic: Box::new(Hub75 {
            width,
            height,
            shift: vec![[false; 6]; width],
            out: vec![[false; 6]; width],
            lit_time: vec![[0.0; 3]; width * height],
            since: None,
            last: 0.0,
            shown: Vec::new(),
        }),
        timing: Timing {
            vcc,
            vil: 0.3 * vcc,
            vih: 0.7 * vcc,
            delay: 0.0,
            transition: 20e-9,
            rout: 100.0,
            rin: 1e9,
            rpull: 50e3,
            ron: 100.0,
        },
    })
}

#[derive(Debug)]
struct Hub75 {
    width: usize,
    height: usize,
    shift: Vec<[bool; 6]>,
    out: Vec<[bool; 6]>,
    /// Seconds each LED (R, G, B) was lit since the last picture.
    lit_time: Vec<[f64; 3]>,
    /// Start of the present picture's time.
    since: Option<f64>,
    /// Time of the last change on the inputs.
    last: f64,
    /// Last picture sent (RGB565), to send only changes.
    shown: Vec<u16>,
}

impl Hub75 {
    /// Credit the time since the last change to the LEDs that were lit.
    fn credit(&mut self, t: f64, prev: &[bool]) {
        let dt = t - self.last;
        self.last = t;
        if dt <= 0.0 || prev[OE] {
            return;
        }
        let half = self.height / 2;
        let row = (0..5)
            .filter(|&k| prev[ADDR + k])
            .map(|k| 1 << k)
            .sum::<usize>()
            % half;
        for (x, bits) in self.out.iter().enumerate() {
            for (half_k, y) in [row, row + half].into_iter().enumerate() {
                let led = &mut self.lit_time[y * self.width + x];
                for c in 0..3 {
                    if bits[3 * half_k + c] {
                        led[c] += dt;
                    }
                }
            }
        }
    }
}

impl Logic for Hub75 {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        self.since.get_or_insert(t);
        self.credit(t, io.prev);
        if io.rose(CLK) {
            self.shift.rotate_left(1);
            let mut bits = [false; 6];
            bits.copy_from_slice(&io.inputs[..6]);
            self.shift[self.width - 1] = bits;
        }
        if io.rose(LAT) {
            self.out.clone_from(&self.shift);
        }
    }

    fn screen(&mut self) -> Option<Screen> {
        let since = self.since?;
        let window = self.last - since;
        if window < 1e-3 {
            return None;
        }
        // A row pair is lit at most 1 / (HEIGHT / 2) of the time.
        #[allow(clippy::cast_precision_loss)]
        let full = window / (self.height / 2) as f64;
        let level = |s: f64| (s / full).clamp(0.0, 1.0);
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let pixels: Vec<u16> = self
            .lit_time
            .iter()
            .map(|[r, g, b]| {
                let (r, g, b) = (level(*r), level(*g), level(*b));
                ((r * 31.0).round() as u16) << 11
                    | ((g * 63.0).round() as u16) << 5
                    | (b * 31.0).round() as u16
            })
            .collect();
        self.lit_time.iter_mut().for_each(|l| *l = [0.0; 3]);
        self.since = Some(self.last);
        if pixels == self.shown {
            return None;
        }
        let bytes: Vec<u8> = pixels.iter().flat_map(|p| p.to_be_bytes()).collect();
        self.shown = pixels;
        #[allow(clippy::cast_possible_truncation)]
        let (w, h) = (self.width as u16, self.height as u16);
        Some(Screen::Color(ColorScreen {
            width: w,
            height: h,
            x: 0,
            y: 0,
            w,
            h,
            data: base64(&bytes),
            on: true,
            invert: false,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Inputs: colours (6), address (5), CLK, LAT, OE.
    fn pins(colours: [bool; 6], row: usize, clk: bool, lat: bool, oe: bool) -> Vec<bool> {
        let mut p = colours.to_vec();
        p.extend((0..5).map(|k| row >> k & 1 == 1));
        p.extend([clk, lat, oe]);
        p
    }

    fn unbase64(s: &str) -> Vec<u8> {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = Vec::new();
        let (mut acc, mut bits) = (0u32, 0);
        for c in s.bytes().filter(|&c| c != b'=') {
            acc = acc << 6 | A.iter().position(|&a| a == c).unwrap() as u32;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((acc >> bits) as u8);
            }
        }
        out
    }

    #[test]
    fn a_scanned_column_lights_its_rows() {
        let mut panel = build(&ModelParams::from([
            ("WIDTH".to_owned(), 8.0),
            ("HEIGHT".to_owned(), 16.0),
        ]))
        .unwrap()
        .logic;
        let mut steps = Vec::new();
        // Each 1 ms frame: 8 row pairs of 125 µs; column 0 red on the top
        // half, column 7 blue on the bottom half; OE low for each whole slot.
        for _frame in 0..4 {
            for row in 0..8 {
                for x in 0..8 {
                    let c = [x == 0, false, false, false, false, x == 7];
                    steps.push(pins(c, row, false, false, true));
                    steps.push(pins(c, row, true, false, true));
                }
                steps.push(pins([false; 6], row, false, true, true));
                steps.push(pins([false; 6], row, false, false, false));
            }
        }
        let mut prev = steps[0].clone();
        let mut t = 0.0;
        for s in &steps {
            // Shifting takes no time; each OE-low step lasts a scan slot.
            let mut outs: Vec<Option<bool>> = Vec::new();
            let mut io = Io {
                time: t,
                inputs: s,
                prev: &prev,
                analog: &[],
                outputs: &mut outs,
                analog_out: &mut [],
                switches: &mut [],
                wake: None,
                forecast: None,
                bursts: None,
            };
            panel.eval(&mut io);
            if !s[OE] {
                t += 125e-6;
            }
            prev = s.clone();
        }
        let Some(Screen::Color(c)) = panel.screen() else {
            panic!()
        };
        assert_eq!((c.width, c.height, c.w), (8, 16, 8));
        // Column 0, row 3: full red; column 7, row 12: full blue; others dark.
        let px = |x: usize, y: usize| {
            let b = unbase64(&c.data);
            u16::from_be_bytes([b[2 * (y * 8 + x)], b[2 * (y * 8 + x) + 1]])
        };
        assert_eq!(px(0, 3), 0xF800);
        assert_eq!(px(7, 12), 0x001F);
        assert_eq!(px(1, 3), 0);
        assert_eq!(px(0, 12), 0);
    }
}
