//! 128 × 64 monochrome graphic LCD controllers.
//!
//! - `ks0108`: two KS0108B halves (CS1 = columns 0–63, CS2 = 64–127) on an
//!   8-bit bus. Pins RS (D/I), RW, E, D0–D7, CS1, CS2, RST. A write is taken
//!   on E falling; with RW high the chip drives the bus while E is high:
//!   status (busy 0, OFF bit 5, RESET bit 4) or data through the output
//!   register (the first read after setting an address is a dummy read).
//!   Instructions: display on/off 0x3E/0x3F, Y (column) 0x40–0x7F, page
//!   0xB8–0xBF, start line 0xC0–0xFF. Data bytes are 8 pixels down a page,
//!   bit 0 at the top; Y counts up after each data access. `CSHIGH` 1
//!   (default) selects with CS high, 0 with CS low.
//! - `st7920`: in serial mode (PSB low): CS (RS) high enables, SID (R/W)
//!   is sampled on SCLK rising: a sync byte 0xF8 (instruction) / 0xFA
//!   (data), then the byte's high and low nibbles each in the top half of a
//!   byte. Pins CS, SID, SCLK, RST. Graphics mode only: function set with
//!   RE (0x34) then G (0x36), GDRAM address (vertical, then horizontal),
//!   16-bit words that move the horizontal address; display on/off (0x08 |
//!   D << 2) in the basic set. GDRAM rows 0–31 hold the top half in words
//!   0–7 and the bottom half in words 8–15.
//!
//! RST has the module's pull-up (assumed: as on typical 128 × 64 modules),
//! so an open RST reads high.
//!
//! With the supply pins wired (`PowerPins`) the levels follow them, and below
//! the datasheet's minimum supply the module is off (blank, RAM cleared).
//!
//! Verified against the KS0108B and ST7920 datasheets (the KS0108B's TTL input
//! levels from a module guide that reprints its tables). Assumed: the KS0108's
//! RST takes the bus's TTL levels (datasheet: 0.7·VDD); no busy
//! time; the ST7920's text mode (DDRAM, its character ROMs) and serial reads
//! are not modelled, nor the KS0108's read-modify-write timing.

use super::{ChipDef, DotScreen, Io, IoDrive, Logic, PinKind, Screen, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const KS_PARAMS: [Param; 2] = [param(&["CSHIGH"], 1.0), param(&["VCC"], 5.0)];
const ST_PARAMS: [Param; 1] = [param(&["VCC"], 5.0)];

const W: usize = 128;
const H: usize = 64;

/// Lowest supplies (V) of the KS0108B and the ST7920.
const KS_MIN_SUPPLY: f64 = 4.5;
const ST_MIN_SUPPLY: f64 = 2.7;

/// Pins at `vcc` that read Low below `vil` and High above `vih` (fractions of it).
fn timing(vcc: f64, [vil, vih]: [f64; 2]) -> Timing {
    Timing {
        vcc,
        vil: vil * vcc,
        vih: vih * vcc,
        delay: 0.0,
        transition: 20e-9,
        rout: 200.0,
        rin: 1e9,
        rpull: 50e3,
        ron: 100.0,
    }
}

/// Monochrome 128 × 64 pixels as a dot screen.
fn dots(px: &[[bool; W]; H], on: bool) -> Screen {
    let mut pixels = vec![0u8; W / 8 * H];
    for (y, row) in px.iter().enumerate() {
        for (x, &lit) in row.iter().enumerate() {
            if lit {
                pixels[y * W / 8 + x / 8] |= 0x80 >> (x % 8);
            }
        }
    }
    #[allow(clippy::cast_possible_truncation)]
    Screen::Dots(DotScreen {
        width: W as u16,
        height: H as u16,
        pixels,
        level: 1.0,
        on,
    })
}

/// A KS0108 module (two controllers).
pub fn ks0108(given: &ModelParams) -> Result<ChipDef, String> {
    let [cs_high, vcc] = read("ks0108", &KS_PARAMS, given)?;
    if vcc <= 0.0 {
        return Err("ks0108: need VCC > 0".into());
    }
    let mut pins = vec![
        ("RS".to_owned(), PinKind::In),
        ("RW".to_owned(), PinKind::In),
        ("E".to_owned(), PinKind::In),
    ];
    pins.extend((0..8).map(|k| (format!("D{k}"), PinKind::Io)));
    pins.extend(["CS1", "CS2"].map(|n| (n.to_owned(), PinKind::In)));
    pins.push(("RST".to_owned(), PinKind::Io));
    Ok(ChipDef {
        pins,
        logic: Box::new(Ks0108 {
            halves: [Half::default(), Half::default()],
            cs_high: cs_high >= 0.5,
            changed: true,
            rst: Rst::default(),
        }),
        // TTL bus inputs: 0.8 V and 2.0 V at 5 V.
        timing: timing(vcc, [0.16, 0.4]),
    })
}

/// A RST pin with the module's pull-up.
#[derive(Debug, Default)]
struct Rst {
    /// The pull-up is on (set at the first evaluation).
    started: bool,
    /// Not connected: the pull-up holds it high.
    open: bool,
}

impl Rst {
    /// Whether RST is high; turns the pull-up (`Io` pin `k`) on at first.
    fn high(&mut self, io: &mut Io<'_>, pin: usize, k: usize) -> bool {
        if !std::mem::replace(&mut self.started, true) {
            io.forecast = Some((io.time, vec![(io.time, k, IoDrive::PullUp)]));
        }
        self.open || io.inputs[pin]
    }

    /// The pin after the supply was lost: the pull-up turns on again with it.
    fn unpowered(&self) -> Self {
        Self {
            started: false,
            open: self.open,
        }
    }
}

#[derive(Debug, Default, Clone)]
struct Half {
    ram: Vec<[u8; 64]>,
    on: bool,
    resetting: bool,
    page: usize,
    column: usize,
    start: usize,
    output: u8,
}

impl Half {
    fn ram(&mut self) -> &mut Vec<[u8; 64]> {
        if self.ram.is_empty() {
            self.ram = vec![[0; 64]; 8];
        }
        &mut self.ram
    }

    fn instruction(&mut self, v: u8) {
        match v {
            0x3E | 0x3F => self.on = v & 1 == 1,
            0x40..=0x7F => self.column = usize::from(v & 0x3F),
            0xB8..=0xBF => self.page = usize::from(v & 7),
            0xC0..=0xFF => self.start = usize::from(v & 0x3F),
            _ => {}
        }
    }

    fn write(&mut self, v: u8) {
        let (page, y) = (self.page, self.column);
        self.ram()[page][y] = v;
        self.column = (y + 1) % 64;
    }

    /// Data read: the output register's byte, then load the next.
    fn read(&mut self) -> u8 {
        let out = self.output;
        let (page, y) = (self.page, self.column);
        self.output = self.ram()[page][y];
        self.column = (y + 1) % 64;
        out
    }

    fn status(&self) -> u8 {
        u8::from(!self.on) << 5 | u8::from(self.resetting) << 4
    }
}

#[derive(Debug)]
struct Ks0108 {
    halves: [Half; 2],
    cs_high: bool,
    changed: bool,
    rst: Rst,
}

impl Ks0108 {
    fn selected(&self, io: &Io<'_>) -> [bool; 2] {
        [io.inputs[3 + 8], io.inputs[4 + 8]].map(|c| c == self.cs_high)
    }
}

impl Logic for Ks0108 {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        let (rs, rw) = (io.inputs[0], io.inputs[1]);
        // RST is `Io` pin 8 (after D0–D7).
        if !self.rst.high(io, 5 + 8, 8) {
            for h in &mut self.halves {
                // Reset: display off, start line 0 (RAM kept).
                (h.on, h.start, h.resetting) = (false, 0, true);
            }
            self.changed = true;
            return;
        }
        for h in &mut self.halves {
            h.resetting = false;
        }
        let sel = self.selected(io);
        if io.fell(2) {
            if io.prev[1] {
                io.forecast = Some((t, (0..8).map(|k| (t + 10e-9, k, IoDrive::Float)).collect()));
            } else {
                let v = io.word(3, 8) as u8;
                for (h, _) in self.halves.iter_mut().zip(sel).filter(|(_, s)| *s) {
                    if rs {
                        h.write(v);
                    } else {
                        h.instruction(v);
                    }
                }
                self.changed = true;
            }
        }
        if io.rose(2) && rw {
            // With both selected the bus would fight: the first one drives.
            let Some(k) = sel.iter().position(|&s| s) else {
                return;
            };
            let v = if rs {
                self.halves[k].read()
            } else {
                self.halves[k].status()
            };
            let at = t + 140e-9;
            io.forecast = Some((
                t,
                (0..8)
                    .map(|b| {
                        (
                            at,
                            b,
                            if v >> b & 1 == 1 {
                                IoDrive::High
                            } else {
                                IoDrive::Low
                            },
                        )
                    })
                    .collect(),
            ));
        }
    }

    fn unconnected(&mut self, k: usize) {
        self.rst.open |= k == 8;
    }

    fn min_supply(&self) -> Option<f64> {
        Some(KS_MIN_SUPPLY)
    }

    fn reset(&mut self, t: f64) -> f64 {
        *self = Self {
            halves: Default::default(),
            cs_high: self.cs_high,
            changed: true,
            rst: self.rst.unpowered(),
        };
        t
    }

    fn screen(&mut self) -> Option<Screen> {
        if !std::mem::take(&mut self.changed) {
            return None;
        }
        let mut px = [[false; W]; H];
        for (k, h) in self.halves.iter_mut().enumerate() {
            if !h.on {
                continue;
            }
            let start = h.start;
            let ram = h.ram().clone();
            for (row, line) in px.iter_mut().enumerate() {
                // The start line is shown at the top.
                let r = (row + start) % 64;
                for y in 0..64 {
                    line[64 * k + y] = ram[r / 8][y] >> (r % 8) & 1 == 1;
                }
            }
        }
        let on = self.halves.iter().any(|h| h.on);
        Some(dots(&px, on))
    }
}

/// An ST7920 module in serial mode.
pub fn st7920(given: &ModelParams) -> Result<ChipDef, String> {
    let [vcc] = read("st7920", &ST_PARAMS, given)?;
    if vcc <= 0.0 {
        return Err("st7920: need VCC > 0".into());
    }
    Ok(ChipDef {
        pins: ["CS", "SID", "SCLK"]
            .map(|n| (n.to_owned(), PinKind::In))
            .into_iter()
            .chain([("RST".to_owned(), PinKind::Io)])
            .collect(),
        logic: Box::new(St7920::default()),
        timing: timing(vcc, [0.3, 0.7]),
    })
}

#[derive(Debug, Default)]
struct St7920 {
    shift: u32,
    bits: u8,
    extended: bool,
    graphics: bool,
    display: bool,
    /// GDRAM: 32 rows × 16 words.
    gdram: Vec<[u16; 16]>,
    vertical: Option<usize>,
    row: usize,
    col: usize,
    /// High byte of a word being written.
    high: Option<u8>,
    changed: bool,
    rst: Rst,
}

impl St7920 {
    fn instruction(&mut self, v: u8) {
        if v & 0xE0 == 0x20 {
            // Function set: RE (bit 2) and, in the extended set, G (bit 1).
            self.extended = v & 0x04 != 0;
            if self.extended {
                self.graphics = v & 0x02 != 0;
            }
        } else if !self.extended {
            if v & 0xF8 == 0x08 {
                self.display = v & 0x04 != 0;
            }
        } else if v & 0x80 != 0 {
            // GDRAM address: vertical, then horizontal.
            match self.vertical.take() {
                None => self.vertical = Some(usize::from(v & 0x3F)),
                Some(r) => {
                    (self.row, self.col) = (r % 32, usize::from(v & 0x0F));
                    self.high = None;
                }
            }
            return;
        }
        self.vertical = None;
        self.changed = true;
    }

    fn data(&mut self, v: u8) {
        if !self.extended {
            return; // DDRAM text: not modelled
        }
        let Some(hi) = self.high.take() else {
            self.high = Some(v);
            return;
        };
        if self.gdram.is_empty() {
            self.gdram = vec![[0; 16]; 32];
        }
        self.gdram[self.row][self.col] = u16::from_be_bytes([hi, v]);
        self.col = (self.col + 1) % 16;
        self.changed = true;
    }
}

impl Logic for St7920 {
    fn eval(&mut self, io: &mut Io<'_>) {
        // RST is the only `Io` pin.
        if !self.rst.high(io, 3, 0) {
            *self = Self {
                gdram: std::mem::take(&mut self.gdram),
                changed: true,
                rst: std::mem::take(&mut self.rst),
                ..Self::default()
            };
            return;
        }
        if !io.inputs[0] {
            (self.shift, self.bits) = (0, 0);
            return;
        }
        if !io.rose(2) {
            return;
        }
        self.shift = (self.shift << 1 | u32::from(io.inputs[1])) & 0xFF_FFFF;
        self.bits += 1;
        // Resynchronise on the five 1s of a sync byte.
        if self.bits < 24 {
            return;
        }
        let [_, sync, hi, lo] = self.shift.to_be_bytes();
        if sync & 0xF9 != 0xF8 {
            // Not aligned: slide by a bit until a sync byte lines up.
            self.bits = 23;
            return;
        }
        self.bits = 0;
        let v = (hi & 0xF0) | (lo >> 4);
        if sync & 0x02 != 0 {
            self.data(v);
        } else {
            self.instruction(v);
        }
    }

    fn screen(&mut self) -> Option<Screen> {
        if !std::mem::take(&mut self.changed) {
            return None;
        }
        let mut px = [[false; W]; H];
        if self.graphics && !self.gdram.is_empty() {
            for (r, words) in self.gdram.iter().enumerate() {
                for (c, w) in words.iter().enumerate() {
                    let (row, x0) = if c < 8 {
                        (r, 16 * c)
                    } else {
                        (r + 32, 16 * (c - 8))
                    };
                    for b in 0..16 {
                        px[row][x0 + b] = w >> (15 - b) & 1 == 1;
                    }
                }
            }
        }
        Some(dots(&px, self.display))
    }

    fn unconnected(&mut self, k: usize) {
        self.rst.open |= k == 0;
    }

    fn min_supply(&self) -> Option<f64> {
        Some(ST_MIN_SUPPLY)
    }

    fn reset(&mut self, t: f64) -> f64 {
        *self = Self {
            changed: true,
            rst: self.rst.unpowered(),
            ..Self::default()
        };
        t
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(l: &mut dyn Logic, steps: &[Vec<bool>]) {
        let mut prev = steps[0].clone();
        let mut outs: Vec<Option<bool>> = Vec::new();
        for (k, s) in steps.iter().enumerate() {
            let mut io = Io {
                time: k as f64 * 1e-6,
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
            l.eval(&mut io);
            prev = s.clone();
        }
    }

    /// KS0108 inputs: RS, RW, E, D0–D7, CS1, CS2, RST.
    fn ks_write(rs: bool, v: u8, cs: [bool; 2]) -> Vec<Vec<bool>> {
        let pins = |e: bool| {
            let mut p = vec![rs, false, e];
            p.extend((0..8).map(|b| v >> b & 1 == 1));
            p.extend([cs[0], cs[1], true]);
            p
        };
        vec![pins(false), pins(true), pins(false)]
    }

    #[test]
    fn ks0108_pages_land_on_their_half() {
        let mut k = ks0108(&ModelParams::new()).unwrap().logic;
        let mut steps = Vec::new();
        for (rs, v, cs) in [
            (false, 0x3F, [true, true]),
            (false, 0xB8 | 1, [false, true]), // page 1 (rows 8–15)
            (false, 0x40 | 3, [false, true]), // column 3 of the right half
            (true, 0x81, [false, true]),      // rows 8 and 15
        ] {
            steps.extend(ks_write(rs, v, cs));
        }
        run(k.as_mut(), &steps);
        let Some(Screen::Dots(s)) = k.screen() else {
            panic!()
        };
        let lit = |x: usize, y: usize| s.pixels[y * 16 + x / 8] & 0x80 >> (x % 8) != 0;
        assert!(s.on && lit(67, 8) && lit(67, 15));
        assert!(!lit(67, 9) && !lit(3, 8));
    }

    #[test]
    fn st7920_serial_graphics_word() {
        let mut st = st7920(&ModelParams::new()).unwrap().logic;
        let mut steps = vec![vec![false, false, false, true]];
        let mut send = |rs: bool, v: u8| {
            let sync = 0xF8 | u8::from(rs) << 1;
            for byte in [sync, v & 0xF0, v << 4] {
                for b in (0..8).rev() {
                    let bit = byte >> b & 1 == 1;
                    steps.push(vec![true, bit, false, true]);
                    steps.push(vec![true, bit, true, true]);
                }
            }
        };
        for v in [0x30, 0x0C, 0x34, 0x36, 0x80 | 5, 0x80 | 9] {
            send(false, v);
        }
        send(true, 0xA5);
        send(true, 0x01);
        run(st.as_mut(), &steps);
        let Some(Screen::Dots(s)) = st.screen() else {
            panic!()
        };
        assert!(s.on);
        // Row 5 + 32, columns 16..31 (word 9 = bottom half, second word).
        let at = (37 * 128 + 16) / 8;
        assert_eq!(&s.pixels[at..at + 2], &[0xA5, 0x01]);
    }
}
