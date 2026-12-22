//! SSD1306 128 × 64 OLED module on I2C (the common 0.96" board).
//!
//! Pins: SCL (input) and SDA (open drain). The chip answers at 0x3C (`SA0`
//! 0) or 0x3D; after its address comes a control byte (Co, D/C#): with Co
//! 0 every further byte is a command (D/C# 0) or display data (D/C# 1),
//! with Co 1 one byte follows and then a new control byte. Data goes to the
//! 128 × 8-page display RAM at the address pointer, which moves as the
//! page, horizontal or vertical addressing mode says (20h, 21h, 22h,
//! B0h–B7h, 00h–1Fh). Commands kept: contrast (81h), entire display on
//! (A4h/A5h), inverse (A6h/A7h), display on/off (AEh/AFh), start line
//! (40h–7Fh), segment remap (A0h/A1h; for data written after it), multiplex
//! ratio (A8h), COM scan direction (C0h/C8h), display offset (D3h), COM pin
//! configuration (DAh) and the charge pump (8Dh). Clock, precharge, VCOMH
//! and NOP are taken and do nothing; scrolling is taken and not modelled.
//!
//! The module runs the chip at 3.3 V from its own regulator (`regulated`),
//! so its input thresholds stay 0.2 / 0.8 × 3.3 V whatever VCC is.
//!
//! Verified against the SSD1306 datasheet (Rev 1.1, 2008): the address and
//! control byte (8.1.5), the command table and reset values (Table 9-1), the
//! pointer movement (10.1.3), the rows shown for each COM with offset,
//! start line, multiplex ratio and scan direction (Tables 10-1 and 10-2),
//! no reading over I2C (9.1), the charge pump command (application note)
//! and the input levels (Table 12-2).
//! Assumed: the panel is lit only with the charge pump on (the module has no
//! separate panel supply); the module's panel puts COM63 at the top and
//! SEG127 at the left, so A1h and C8h show the RAM upright (as the usual
//! libraries set it); with the sequential COM configuration (DAh bit 4 = 0)
//! the rows interleave, COM0–31 on the even rows; the COM left/right remap
//! swaps the two halves; in page addressing mode the column wraps from 127
//! to 0; a read address is not acknowledged; brightness follows contrast
//! from a quarter at 00h to full at FFh; the display RAM is clear at power-on.

use super::{ChipDef, DotScreen, Io, IoDrive, Logic, PinKind, Screen, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 1] = [param(&["SA0"], 0.0)];

/// Supply of the chip on the module (V), from its regulator.
const VDD: f64 = 3.3;
/// Lowest VCC (V) at which the module's regulator keeps the chip running
/// (assumed: the regulator's dropout below 3.3 V, the chip's 1.65 V floor).
const MIN_SUPPLY: f64 = 2.0;

const W: usize = 128;
const H: usize = 64;
const PAGES: usize = H / 8;

const SCL: usize = 0;
const SDA: usize = 1;
const IO_SDA: usize = 0;

/// Build an SSD1306 module.
pub fn build(given: &ModelParams) -> Result<ChipDef, String> {
    let [sa0] = read("ssd1306", &PARAMS, given)?;
    if !(sa0 == 0.0 || sa0 == 1.0) {
        return Err("ssd1306: need SA0 0 or 1".into());
    }
    Ok(ChipDef {
        pins: vec![
            ("SCL".to_owned(), PinKind::In),
            ("SDA".to_owned(), PinKind::Io),
        ],
        logic: Box::new(Ssd1306::new(0x3C | u8::from(sa0 == 1.0))),
        timing: Timing {
            vcc: VDD,
            vil: 0.2 * VDD,
            vih: 0.8 * VDD,
            delay: 300e-9,
            transition: 20e-9,
            rout: 30.0,
            rin: 1e9,
            rpull: 1e9,
            ron: 100.0,
        },
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Bus {
    Idle,
    /// Receiving the address byte.
    Address,
    /// Acknowledging the byte just received.
    Ack,
    /// Receiving a control, command or data byte.
    Byte,
}

/// Registers, as after reset (Table 9-1).
#[derive(Debug, Clone, PartialEq)]
struct Regs {
    /// 0 horizontal, 1 vertical, 2 page addressing.
    mode: u8,
    cols: (usize, usize),
    pages: (usize, usize),
    col: usize,
    page: usize,
    contrast: u8,
    entire_on: bool,
    inverse: bool,
    on: bool,
    start_line: usize,
    seg_remap: bool,
    com_remap: bool,
    /// Multiplex ratio N (16–64).
    mux: usize,
    offset: usize,
    com_pins: u8,
    charge_pump: bool,
}

impl Default for Regs {
    fn default() -> Self {
        Self {
            mode: 2,
            cols: (0, W - 1),
            pages: (0, PAGES - 1),
            col: 0,
            page: 0,
            contrast: 0x7F,
            entire_on: false,
            inverse: false,
            on: false,
            start_line: 0,
            seg_remap: false,
            com_remap: false,
            mux: H,
            offset: 0,
            com_pins: 0x12,
            charge_pump: false,
        }
    }
}

/// Parameter bytes after command `c`.
fn params_of(c: u8) -> usize {
    match c {
        0x81 | 0x20 | 0xA8 | 0xD3 | 0xDA | 0xD5 | 0xD9 | 0xDB | 0x8D => 1,
        0x21 | 0x22 | 0xA3 => 2,
        0x29 | 0x2A => 5,
        0x26 | 0x27 => 6,
        _ => 0,
    }
}

#[derive(Debug)]
struct Ssd1306 {
    address: u8,
    /// Display RAM by page and segment (the segment remap applies on write).
    ram: [[u8; W]; PAGES],
    regs: Regs,
    /// Command bytes received so far (a command and its parameters). A
    /// command may span transfers: many drivers send a byte in each.
    command: Vec<u8>,
    bus: Bus,
    bits: u8,
    byte: u8,
    /// The next byte is a control byte.
    control: bool,
    /// Co and D/C# of the last control byte.
    continued: bool,
    data: bool,
    sda_low: bool,
    /// SDA as last forecast (high = released) and when that takes effect.
    sent: bool,
    due: f64,
    changed: bool,
}

impl Ssd1306 {
    fn new(address: u8) -> Self {
        Self {
            address,
            ram: [[0; W]; PAGES],
            regs: Regs::default(),
            command: Vec::new(),
            bus: Bus::Idle,
            bits: 0,
            byte: 0,
            control: true,
            continued: false,
            data: false,
            sda_low: false,
            sent: true,
            due: 0.0,
            changed: true,
        }
    }

    /// A byte after the address.
    fn receive(&mut self, b: u8) {
        if self.control {
            self.continued = b & 0x80 != 0;
            self.data = b & 0x40 != 0;
            self.control = false;
            return;
        }
        if self.data {
            self.write_data(b);
        } else {
            self.command.push(b);
            if self.command.len() > params_of(self.command[0]) {
                let c = std::mem::take(&mut self.command);
                self.run(&c);
            }
        }
        self.control = self.continued;
        self.changed = true;
    }

    fn write_data(&mut self, b: u8) {
        let r = &mut self.regs;
        let seg = if r.seg_remap { W - 1 - r.col } else { r.col };
        self.ram[r.page][seg] = b;
        match r.mode {
            0 => {
                r.col += 1;
                if r.col > r.cols.1 {
                    r.col = r.cols.0;
                    r.page = if r.page >= r.pages.1 {
                        r.pages.0
                    } else {
                        r.page + 1
                    };
                }
            }
            1 => {
                r.page += 1;
                if r.page > r.pages.1 {
                    r.page = r.pages.0;
                    r.col = if r.col >= r.cols.1 {
                        r.cols.0
                    } else {
                        r.col + 1
                    };
                }
            }
            _ => r.col = (r.col + 1) % W,
        }
    }

    /// Command `c[0]` with its parameters.
    fn run(&mut self, c: &[u8]) {
        let r = &mut self.regs;
        let arg = |k: usize| usize::from(c[k]);
        match c[0] {
            0x00..=0x0F => r.col = r.col & 0x70 | arg(0) & 0x0F,
            0x10..=0x1F => r.col = r.col & 0x0F | (arg(0) & 7) << 4,
            0x20 if c[1] & 3 != 3 => r.mode = c[1] & 3,
            0x21 => {
                r.cols = (arg(1) & 0x7F, arg(2) & 0x7F);
                r.col = r.cols.0;
            }
            0x22 => {
                r.pages = (arg(1) & 7, arg(2) & 7);
                r.page = r.pages.0;
            }
            0x40..=0x7F => r.start_line = arg(0) & 0x3F,
            0x81 => r.contrast = c[1],
            0x8D => r.charge_pump = c[1] & 0x04 != 0,
            0xA0 | 0xA1 => r.seg_remap = c[0] & 1 == 1,
            0xA4 | 0xA5 => r.entire_on = c[0] & 1 == 1,
            0xA6 | 0xA7 => r.inverse = c[0] & 1 == 1,
            // 0 to 14 are invalid entries.
            0xA8 if c[1] & 0x3F >= 15 => r.mux = arg(1) % 64 + 1,
            0xAE | 0xAF => r.on = c[0] & 1 == 1,
            0xB0..=0xB7 => r.page = arg(0) & 7,
            0xC0 | 0xC8 => r.com_remap = c[0] & 8 != 0,
            0xD3 => r.offset = arg(1) & 0x3F,
            0xDA => r.com_pins = c[1] & 0x30,
            _ => {}
        }
    }

    /// The RAM row shown on COM `p` (Tables 10-1, 10-2), if it is driven.
    fn row_of(&self, p: usize) -> Option<usize> {
        let r = &self.regs;
        let scan = if r.com_remap {
            (r.mux + H - 1 - p) % H
        } else {
            p
        };
        let row = (scan + r.offset) % H;
        (row < r.mux).then_some((row + r.start_line) % H)
    }

    /// Panel row (0 = top) of COM `p`.
    fn panel_row(&self, p: usize) -> usize {
        let mut p = p;
        if self.regs.com_pins & 0x20 != 0 {
            p = (p + H / 2) % H;
        }
        if self.regs.com_pins & 0x10 == 0 {
            p = if p < H / 2 {
                2 * p
            } else {
                2 * (p - H / 2) + 1
            };
        }
        H - 1 - p
    }

    fn pixels(&self) -> Vec<u8> {
        let r = &self.regs;
        let mut px = vec![0u8; W / 8 * H];
        if !(r.on && r.charge_pump) {
            return px;
        }
        for p in 0..H {
            let Some(row) = self.row_of(p) else {
                continue;
            };
            let y = self.panel_row(p);
            for (seg, &b) in self.ram[row / 8].iter().enumerate() {
                let bit = b >> (row % 8) & 1 == 1;
                if r.entire_on || bit != r.inverse {
                    let x = W - 1 - seg;
                    px[y * W / 8 + x / 8] |= 0x80 >> (x % 8);
                }
            }
        }
        px
    }

    fn i2c(&mut self, io: &Io<'_>) {
        let (scl, sda) = (io.inputs[SCL], io.inputs[SDA]);
        if scl && !io.rose(SCL) && sda != io.prev[SDA] {
            // START (or repeated START) or STOP.
            self.bus = if sda { Bus::Idle } else { Bus::Address };
            self.bits = 0;
            self.sda_low = false;
            return;
        }
        if io.rose(SCL) {
            if matches!(self.bus, Bus::Address | Bus::Byte) && self.bits < 8 {
                self.byte = self.byte << 1 | u8::from(sda);
                self.bits += 1;
            }
            return;
        }
        if !io.fell(SCL) {
            return;
        }
        match self.bus {
            Bus::Address if self.bits == 8 => {
                // Write only: no data read in serial mode (9.1).
                if self.byte == self.address << 1 {
                    self.bus = Bus::Ack;
                    self.sda_low = true;
                    self.control = true;
                } else {
                    self.bus = Bus::Idle;
                }
            }
            Bus::Byte if self.bits == 8 => {
                let b = self.byte;
                self.receive(b);
                self.bus = Bus::Ack;
                self.sda_low = true;
            }
            Bus::Ack => {
                self.bus = Bus::Byte;
                self.bits = 0;
                self.sda_low = false;
            }
            _ => {}
        }
    }
}

impl Logic for Ssd1306 {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        self.i2c(io);
        let high = !self.sda_low;
        // Forecast SDA only when it changes, or again while the last
        // forecast is still due (and at power-on, t = 0).
        if t <= self.due || self.sent != high {
            self.sent = high;
            self.due = t + 50e-9;
            let drive = if high { IoDrive::Float } else { IoDrive::Low };
            io.forecast = Some((t, vec![(self.due, IO_SDA, drive)]));
        }
    }

    fn min_supply(&self) -> Option<f64> {
        Some(MIN_SUPPLY)
    }

    fn regulated(&self) -> bool {
        true
    }

    /// VCC lost: registers back to their reset values, RAM cleared.
    fn reset(&mut self, t: f64) -> f64 {
        *self = Self {
            due: t,
            ..Self::new(self.address)
        };
        t
    }

    fn screen(&mut self) -> Option<Screen> {
        if !std::mem::take(&mut self.changed) {
            return None;
        }
        let r = &self.regs;
        #[allow(clippy::cast_possible_truncation)]
        Some(Screen::Dots(DotScreen {
            width: W as u16,
            height: H as u16,
            pixels: self.pixels(),
            level: 0.25 + 0.75 * f32::from(r.contrast) / 255.0,
            on: r.on && r.charge_pump,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Drives SCL and SDA into a chip, one evaluation per change.
    struct Master {
        chip: Ssd1306,
        levels: [bool; 2],
        t: f64,
        acks: Vec<bool>,
    }

    impl Master {
        fn new(address: u8) -> Self {
            Self {
                chip: Ssd1306::new(address),
                levels: [true; 2],
                t: 0.0,
                acks: Vec::new(),
            }
        }

        fn set(&mut self, scl: bool, sda: bool) {
            let prev = self.levels;
            self.levels = [scl, sda && !self.chip.sda_low];
            self.t += 5e-6;
            let mut io = Io {
                time: self.t,
                inputs: &self.levels.clone(),
                prev: &prev,
                analog: &[0.0; 1],
                outputs: &mut [],
                analog_out: &mut [],
                switches: &mut [],
                wake: None,
                forecast: None,
                bursts: None,
            };
            self.chip.eval(&mut io);
        }

        fn start(&mut self) {
            self.set(true, true);
            self.set(true, false);
            self.set(false, false);
        }

        fn stop(&mut self) {
            self.set(false, false);
            self.set(true, false);
            self.set(true, true);
        }

        fn byte(&mut self, b: u8) {
            for k in (0..8).rev() {
                let bit = b >> k & 1 == 1;
                self.set(false, bit);
                self.set(true, bit);
                self.set(false, bit);
            }
            self.set(false, true);
            self.set(true, true);
            self.acks.push(!self.levels[SDA]);
            self.set(false, true);
        }

        /// One transfer: address 0x3C, control byte `control`, then `bytes`.
        fn send(&mut self, control: u8, bytes: &[u8]) {
            self.start();
            self.byte(0x78);
            self.byte(control);
            for &b in bytes {
                self.byte(b);
            }
            self.stop();
        }

        fn lit(&self, x: usize, y: usize) -> bool {
            self.chip.pixels()[y * W / 8 + x / 8] & 0x80 >> (x % 8) != 0
        }
    }

    /// The usual set-up: upright, horizontal addressing, charge pump, on.
    const INIT: [u8; 8] = [0xA1, 0xC8, 0x20, 0x00, 0x8D, 0x14, 0xAF, 0xA4];

    #[test]
    fn writes_show_upright_after_the_usual_init() {
        let mut m = Master::new(0x3C);
        m.send(0x00, &INIT);
        // Window columns 10–11, pages 2–3; four bytes fill it.
        m.send(0x00, &[0x21, 10, 11, 0x22, 2, 3]);
        m.send(0x40, &[0x01, 0x80, 0xFF, 0x00]);
        assert!(m.acks.iter().all(|&a| a), "every byte acknowledged");
        assert!(m.lit(10, 16), "bit 0 of page 2 is row 16");
        assert!(m.lit(11, 23));
        assert!((24..32).all(|y| m.lit(10, y)) && !(24..32).any(|y| m.lit(11, y)));
        assert!(!m.lit(10, 17));
    }

    #[test]
    fn nothing_shows_until_on_with_the_charge_pump() {
        let mut m = Master::new(0x3C);
        m.send(0x00, &[0xA5]);
        assert!(!m.lit(0, 0));
        m.send(0x00, &[0xAF]);
        assert!(!m.lit(0, 0), "no charge pump");
        m.send(0x00, &[0x8D, 0x14]);
        assert!((0..H).all(|y| m.lit(5, y)), "entire display on");
    }

    #[test]
    fn other_addresses_and_reads_are_not_acknowledged() {
        let mut m = Master::new(0x3D);
        for address in [0x78, 0x7B] {
            m.start();
            m.byte(address);
            m.stop();
        }
        assert_eq!(m.acks, [false, false], "0x3C, then a read of 0x3D");
    }

    #[test]
    fn co_set_takes_one_byte_per_control_byte() {
        let mut m = Master::new(0x3C);
        // Co = 1: command A1h, then a data control byte, then data.
        m.send(0x80, &[0xA1, 0xC0, 0xAF]);
        assert!(m.chip.regs.seg_remap);
        assert_eq!(m.chip.ram[0][W - 1], 0xAF, "data at column 0, remapped");
    }

    #[test]
    fn a_command_may_span_transfers() {
        let mut m = Master::new(0x3C);
        // One byte per transfer, as many small drivers send them.
        for b in INIT.into_iter().chain([0x81, 0x10, 0x21, 10, 11]) {
            m.send(0x00, &[b]);
        }
        // A transfer that ends inside a command.
        m.send(0x00, &[0x22, 2, 0xFF, 0x21, 10]);
        m.send(0x00, &[12]);
        let r = &m.chip.regs;
        assert!(r.on && r.charge_pump);
        assert_eq!((r.contrast, r.cols, r.pages), (0x10, (10, 12), (2, 7)));
        assert_eq!(r.start_line, 0);
        m.send(0x40, &[0x01]);
        assert!(m.lit(10, 16));
    }

    #[test]
    fn page_mode_wraps_within_the_page() {
        let mut m = Master::new(0x3C);
        m.send(0x00, &[0xB3, 0x0E, 0x17]);
        assert_eq!((m.chip.regs.page, m.chip.regs.col), (3, 0x7E));
        m.send(0x40, &[1, 2, 3]);
        assert_eq!(m.chip.ram[3][0x7E..], [1, 2]);
        assert_eq!((m.chip.ram[3][0], m.chip.regs.page), (3, 3));
    }

    #[test]
    fn vertical_mode_fills_columns() {
        let mut m = Master::new(0x3C);
        m.send(0x00, &[0x20, 0x01, 0x21, 4, 5, 0x22, 6, 7]);
        m.send(0x40, &[1, 2, 3, 4, 5]);
        // Down the pages, then the next column; the fifth byte is back at
        // the start of the window.
        assert_eq!(
            [
                m.chip.ram[6][4],
                m.chip.ram[7][4],
                m.chip.ram[6][5],
                m.chip.ram[7][5]
            ],
            [5, 2, 3, 4]
        );
    }

    #[test]
    fn com_rows_follow_the_datasheet_tables() {
        let mut c = Ssd1306::new(0x3C);
        // Table 10-1: MUX 56, offset 8: COM0 row 8, COM48–55 blank, COM56 row 0.
        (c.regs.mux, c.regs.offset) = (56, 8);
        assert_eq!(
            [c.row_of(0), c.row_of(48), c.row_of(56)],
            [Some(8), None, Some(0)]
        );
        c.regs.start_line = 8;
        assert_eq!(c.row_of(56), Some(8), "start line 8: RAM 8");
        // Table 10-2: remapped, MUX 64, offset 8: COM0 row 7.
        (c.regs.com_remap, c.regs.mux, c.regs.start_line) = (true, 64, 0);
        assert_eq!(c.row_of(0), Some(7));
        // Remapped, MUX 48, start line 8: COM0 row 47, RAM 55.
        (c.regs.mux, c.regs.offset, c.regs.start_line) = (48, 0, 8);
        assert_eq!(c.row_of(0), Some(55));
    }
}
