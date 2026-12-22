//! TFT controllers of the ST7789 / ST7735 / ILI9341 family, write-only SPI.
//!
//! Pins: CS, SCL, SDA, DC, RST. `IFACE` 0 is the 4-wire interface (DC low =
//! command, 8-bit frames); 1 is the 3-wire interface (9-bit frames whose
//! first bit is D/C, 1 = data; DC unused). Bits are sampled on SCL rising
//! edges, most significant first, while CS is low; CS high restarts the frame.
//!
//! Commands: SWRESET 01, SLPIN 10, SLPOUT 11, INVOFF 20, INVON 21, DISPOFF
//! 28, DISPON 29, CASET 2A, RASET 2B, RAMWR 2C, MADCTL 36, COLMOD 3A
//! (16-bit 0x55 or 18-bit 0x66 pixels), RAMWRC 3C; others are accepted and
//! their parameters ignored. Frame memory is `WIDTH` × `HEIGHT` with MADCTL's
//! MX, MY and MV applied as in the datasheets (the column/row counters run
//! XS→XE, then the next row; mirrors first, then the exchange).
//!
//! Verified: the command set and frame formats against the ST7789V and
//! ILI9341 datasheets and the user's ESP32 3-wire driver (9-bit frames, mode
//! 0). Assumed: memory starts black (the real chip holds random data until
//! written); no panel offsets (as on 240×320 panels); BGR order and reads are
//! not modelled.
//!
//! With the supply pins wired (`PowerPins`) the module runs from
//! [`MIN_SUPPLY`]; its regulator makes the logic supply, so the levels stay
//! those of `VCC`. Off, it is dark and its memory is cleared.
//!
//! RST has the module's pull-up (assumed: as on typical breakout boards), so
//! an open RST reads high.

use super::{ChipDef, ColorScreen, Io, IoDrive, Logic, PinKind, Screen, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 4] = [
    param(&["WIDTH"], 240.0),
    param(&["HEIGHT"], 320.0),
    param(&["IFACE"], 0.0),
    param(&["VCC"], 3.3),
];

const CS: usize = 0;
const SCL: usize = 1;
const SDA: usize = 2;
const DC: usize = 3;
const RST: usize = 4;
/// RST is the only `Io` pin.
const IO_RST: usize = 0;

/// Lowest module supply (V; ST7735S VDD and ILI9341 VCI: 2.5 V; the
/// regulator's drop is left out).
const MIN_SUPPLY: f64 = 2.5;

/// Build a controller with a `WIDTH` × `HEIGHT` panel.
pub fn build(given: &ModelParams) -> Result<ChipDef, String> {
    let [width, height, iface, vcc] = read("tft", &PARAMS, given)?;
    let ok = |v: f64| v.fract() == 0.0 && (8.0..=480.0).contains(&v);
    if !(ok(width) && ok(height) && vcc > 0.0) {
        return Err("tft: need WIDTH and HEIGHT 8–480 and VCC > 0".into());
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let (width, height) = (width as u16, height as u16);
    Ok(ChipDef {
        pins: ["CS", "SCL", "SDA", "DC"]
            .map(|n| (n.to_owned(), PinKind::In))
            .into_iter()
            .chain([("RST".to_owned(), PinKind::Io)])
            .collect(),
        logic: Box::new(Tft::new(width, height, iface >= 0.5)),
        // Datasheet: VIH 0.7 VDDI, VIL 0.3 VDDI.
        timing: Timing {
            vcc,
            vil: 0.3 * vcc,
            vih: 0.7 * vcc,
            delay: 10e-9,
            transition: 5e-9,
            rout: 100.0,
            rin: 1e9,
            rpull: 50e3,
            ron: 100.0,
        },
    })
}

#[derive(Debug)]
struct Tft {
    width: u16,
    height: u16,
    nine_bit: bool,
    /// Frame memory, RGB565, row by row.
    frame: Vec<u16>,
    shift: u16,
    bits: u8,
    cmd: u8,
    /// Parameter bytes received for `cmd`.
    args: Vec<u8>,
    writing: bool,
    pixel: [u8; 3],
    filled: usize,
    cols: (u16, u16),
    rows: (u16, u16),
    col: u16,
    row: u16,
    madctl: u8,
    colmod: u8,
    sleeping: bool,
    on: bool,
    invert: bool,
    /// Changed memory since the last report: (x0, y0, x1, y1), inclusive.
    dirty: Option<(u16, u16, u16, u16)>,
    changed: bool,
    /// The RST pull-up is on (set at the first evaluation).
    started: bool,
    /// RST is not connected: the pull-up holds it high.
    rst_open: bool,
}

impl Tft {
    fn new(w: u16, h: u16, nine_bit: bool) -> Self {
        let mut t = Self {
            width: w,
            height: h,
            nine_bit,
            frame: vec![0; usize::from(w) * usize::from(h)],
            shift: 0,
            bits: 0,
            cmd: 0,
            args: Vec::new(),
            writing: false,
            pixel: [0; 3],
            filled: 0,
            cols: (0, 0),
            rows: (0, 0),
            col: 0,
            row: 0,
            madctl: 0,
            colmod: 0x66,
            sleeping: true,
            on: false,
            invert: false,
            dirty: Some((0, 0, w - 1, h - 1)),
            changed: true,
            started: false,
            rst_open: false,
        };
        t.defaults();
        t
    }

    /// Hardware or software reset: registers to defaults, memory kept.
    fn defaults(&mut self) {
        let (cols, rows) = (self.width - 1, self.height - 1);
        self.cols = (0, cols);
        self.rows = (0, rows);
        self.madctl = 0;
        self.colmod = 0x66;
        self.sleeping = true;
        self.on = false;
        self.invert = false;
        self.writing = false;
        self.changed = true;
    }

    fn command(&mut self, c: u8) {
        self.cmd = c;
        self.args.clear();
        self.writing = false;
        match c {
            0x01 => self.defaults(),
            0x10 => self.sleeping = true,
            0x11 => self.sleeping = false,
            0x20 => self.invert = false,
            0x21 => self.invert = true,
            0x28 => self.on = false,
            0x29 => self.on = true,
            0x2C => {
                self.writing = true;
                (self.col, self.row) = (self.cols.0, self.rows.0);
                self.filled = 0;
            }
            0x3C => {
                self.writing = true;
                self.filled = 0;
            }
            _ => {}
        }
        self.changed = true;
    }

    fn data(&mut self, d: u8) {
        if self.writing {
            self.pixel[self.filled] = d;
            self.filled += 1;
            let size = if self.colmod & 0x07 == 0x06 { 3 } else { 2 };
            if self.filled == size {
                self.filled = 0;
                let [a, b, c] = self.pixel;
                let rgb = if size == 3 {
                    u16::from(a >> 3) << 11 | u16::from(b >> 2) << 5 | u16::from(c >> 3)
                } else {
                    u16::from_be_bytes([a, b])
                };
                self.put(rgb);
            }
            return;
        }
        self.args.push(d);
        let word = |a: &[u8]| u16::from_be_bytes([a[0], a[1]]);
        match (self.cmd, self.args.len()) {
            (0x2A, 4) => self.cols = (word(&self.args), word(&self.args[2..])),
            (0x2B, 4) => self.rows = (word(&self.args), word(&self.args[2..])),
            (0x36, 1) => self.madctl = d,
            (0x3A, 1) => self.colmod = d,
            _ => {}
        }
    }

    /// Store one pixel at the counters and advance them.
    fn put(&mut self, rgb: u16) {
        let mv = self.madctl & 0x20 != 0;
        let (cols, rows) = if mv {
            (self.height, self.width)
        } else {
            (self.width, self.height)
        };
        let (c, r) = (self.col, self.row);
        if c < cols && r < rows {
            let c = if self.madctl & 0x40 != 0 {
                cols - 1 - c
            } else {
                c
            };
            let r = if self.madctl & 0x80 != 0 {
                rows - 1 - r
            } else {
                r
            };
            let (x, y) = if mv { (r, c) } else { (c, r) };
            self.frame[usize::from(y) * usize::from(self.width) + usize::from(x)] = rgb;
            self.dirty = Some(match self.dirty {
                None => (x, y, x, y),
                Some((x0, y0, x1, y1)) => (x0.min(x), y0.min(y), x1.max(x), y1.max(y)),
            });
        }
        if self.col >= self.cols.1 {
            self.col = self.cols.0;
            self.row = if self.row >= self.rows.1 {
                self.rows.0
            } else {
                self.row + 1
            };
        } else {
            self.col += 1;
        }
    }

    /// Take a bit at a rising clock edge, with DC at `dc`.
    fn clock_in(&mut self, bit: bool, dc: bool) {
        self.shift = self.shift << 1 | u16::from(bit);
        self.bits += 1;
        let frame = if self.nine_bit { 9 } else { 8 };
        if self.bits < frame {
            return;
        }
        self.bits = 0;
        #[allow(clippy::cast_possible_truncation)]
        let byte = self.shift as u8;
        let is_data = if self.nine_bit {
            self.shift >> 8 & 1 == 1
        } else {
            dc
        };
        self.shift = 0;
        if is_data {
            self.data(byte);
        } else {
            self.command(byte);
        }
    }
}

impl Logic for Tft {
    fn eval(&mut self, io: &mut Io<'_>) {
        if !std::mem::replace(&mut self.started, true) {
            io.forecast = Some((io.time, vec![(io.time, IO_RST, IoDrive::PullUp)]));
        }
        if !(self.rst_open || io.inputs[RST]) {
            if io.fell(RST) {
                self.defaults();
            }
            return;
        }
        if io.inputs[CS] {
            self.bits = 0;
            self.shift = 0;
            return;
        }
        if io.rose(SCL) {
            self.clock_in(io.inputs[SDA], io.inputs[DC]);
        }
    }

    fn burst_inputs(&self) -> Option<(usize, usize)> {
        Some((SCL, SDA))
    }

    fn shift_in(&mut self, bits: &[u8], range: std::ops::Range<u32>, inputs: &[bool]) {
        if inputs[CS] || !(self.rst_open || inputs[RST]) {
            return;
        }
        for k in range {
            let bit = bits[k as usize / 8] >> (7 - k % 8) & 1 == 1;
            self.clock_in(bit, inputs[DC]);
        }
    }

    fn unconnected(&mut self, k: usize) {
        self.rst_open |= k == IO_RST;
    }

    fn min_supply(&self) -> Option<f64> {
        Some(MIN_SUPPLY)
    }

    fn regulated(&self) -> bool {
        true
    }

    fn reset(&mut self, t: f64) -> f64 {
        *self = Self {
            rst_open: self.rst_open,
            ..Self::new(self.width, self.height, self.nine_bit)
        };
        t
    }

    fn screen(&mut self) -> Option<Screen> {
        let dirty = self.dirty.take();
        if !std::mem::take(&mut self.changed) && dirty.is_none() {
            return None;
        }
        let (x, y, w, h, data) = match dirty {
            None => (0, 0, 0, 0, String::new()),
            Some((x0, y0, x1, y1)) => {
                let mut bytes = Vec::new();
                for row in y0..=y1 {
                    let at = usize::from(row) * usize::from(self.width);
                    for px in &self.frame[at + usize::from(x0)..=at + usize::from(x1)] {
                        bytes.extend(px.to_be_bytes());
                    }
                }
                (x0, y0, x1 - x0 + 1, y1 - y0 + 1, base64(&bytes))
            }
        };
        Some(Screen::Color(ColorScreen {
            width: self.width,
            height: self.height,
            x,
            y,
            w,
            h,
            data,
            on: self.on && !self.sleeping,
            invert: self.invert,
        }))
    }
}

/// Standard base64 (RFC 4648) with padding.
pub(crate) fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (k, &b)| n | u32::from(b) << (16 - 8 * k));
        for k in 0..4 {
            out.push(if k <= chunk.len() {
                char::from(ABC[(n >> (18 - 6 * k) & 63) as usize])
            } else {
                '='
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Clock `frames` (9-bit values in 3-wire mode, else (dc, byte)) into `t`.
    fn send(t: &mut Tft, frames: &[(bool, u8)]) {
        let mut prev = [true, false, false, false, true];
        let mut step = |t: &mut Tft, inputs: [bool; 5]| {
            let mut io = Io {
                time: 0.0,
                inputs: &inputs,
                prev: &prev,
                analog: &[],
                outputs: &mut [],
                analog_out: &mut [],
                switches: &mut [],
                wake: None,
                forecast: None,
                bursts: None,
            };
            t.eval(&mut io);
            prev = inputs;
        };
        step(t, [false, false, false, false, true]);
        for &(dc, byte) in frames {
            let (word, n) = if t.nine_bit {
                (u16::from(dc) << 8 | u16::from(byte), 9)
            } else {
                (u16::from(byte), 8)
            };
            for b in (0..n).rev() {
                let bit = word >> b & 1 == 1;
                step(t, [false, false, bit, dc, true]);
                step(t, [false, true, bit, dc, true]);
            }
        }
        step(t, [true, false, false, false, true]);
    }

    fn cmd(c: u8, args: &[u8]) -> Vec<(bool, u8)> {
        std::iter::once((false, c))
            .chain(args.iter().map(|&a| (true, a)))
            .collect()
    }

    fn window_fill(madctl: u8, x: u16, y: u16, colour: u16) -> Vec<(bool, u8)> {
        let [xh, xl] = x.to_be_bytes();
        let [yh, yl] = y.to_be_bytes();
        let [ch, cl] = colour.to_be_bytes();
        [
            cmd(0x36, &[madctl]),
            cmd(0x2A, &[xh, xl, xh, xl]),
            cmd(0x2B, &[yh, yl, yh, yl]),
            cmd(0x2C, &[ch, cl]),
        ]
        .concat()
    }

    #[test]
    fn three_wire_pixels_land_in_memory() {
        let mut t = Tft::new(240, 320, true);
        t.screen();
        let mut frames = [cmd(0x11, &[]), cmd(0x3A, &[0x55]), cmd(0x29, &[])].concat();
        frames.extend(window_fill(0, 10, 20, 0xF800));
        send(&mut t, &frames);
        assert_eq!(t.frame[20 * 240 + 10], 0xF800);
        let Some(Screen::Color(s)) = t.screen() else {
            panic!("a colour screen")
        };
        assert!(s.on);
        assert_eq!((s.x, s.y, s.w, s.h), (10, 20, 1, 1));
        assert_eq!(s.data, "+AA=");
    }

    #[test]
    fn madctl_rotations_and_18_bit_pixels() {
        let mut t = Tft::new(240, 320, false);
        let mut frames = cmd(0x3A, &[0x55]);
        // MX|MY (180°): logical (0, 0) is the last memory pixel.
        frames.extend(window_fill(0xC0, 0, 0, 0x0001));
        // MY|MV (90°): logical column 5, row 0 → memory x 239, y 5.
        frames.extend(window_fill(0xA0, 5, 0, 0x0002));
        send(&mut t, &frames);
        assert_eq!(t.frame[319 * 240 + 239], 0x0001);
        assert_eq!(t.frame[5 * 240 + 239], 0x0002);
        // 18-bit: 3 bytes per pixel, top bits of each.
        let mut frames = cmd(0x3A, &[0x66]);
        frames.extend(cmd(0x36, &[0]));
        frames.extend(cmd(0x2A, &[0, 0, 0, 0]));
        frames.extend(cmd(0x2B, &[0, 0, 0, 0]));
        frames.extend(cmd(0x2C, &[0xFC, 0x00, 0xFC]));
        send(&mut t, &frames);
        assert_eq!(t.frame[0], 0xF81F);
    }

    #[test]
    fn window_wraps_and_reset_turns_it_off() {
        let mut t = Tft::new(16, 16, false);
        let mut frames = [cmd(0x3A, &[0x55]), cmd(0x11, &[]), cmd(0x29, &[])].concat();
        frames.extend(cmd(0x2A, &[0, 2, 0, 3]));
        frames.extend(cmd(0x2B, &[0, 4, 0, 5]));
        frames.extend(cmd(0x2C, &[0, 1, 0, 2, 0, 3, 0, 4, 0, 5]));
        send(&mut t, &frames);
        assert_eq!(&t.frame[4 * 16 + 2..4 * 16 + 4], &[5, 2]);
        assert_eq!(&t.frame[5 * 16 + 2..5 * 16 + 4], &[3, 4]);
        assert!(t.on && !t.sleeping);
        send(&mut t, &cmd(0x01, &[]));
        assert!(!t.on && t.sleeping);
        assert_eq!(t.frame[4 * 16 + 3], 2, "memory kept");
    }

    #[test]
    fn base64_pads() {
        assert_eq!(base64(b"Man"), "TWFu");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"M"), "TQ==");
    }
}
