//! HD44780 character LCD controller (16×2, 20×4, ...).
//!
//! Pins: RS, RW, E, D0–D7. Data is taken on the falling edge of E (write);
//! with RW high the controller drives D7–D0 while E is high (busy flag and
//! address counter, or RAM data). 8-bit and 4-bit interfaces, the full
//! instruction set, CGRAM characters and display shift.
//!
//! Data pins have the controller's pull-ups while it does not drive them.
//!
//! With the supply pins wired (`PowerPins`) the levels follow them, and below
//! [`MIN_SUPPLY`] the module is off and forgets everything.
//!
//! Verified against the datasheet only. Assumed: instructions are accepted
//! while the busy flag is set (some clones are faster than the 270 kHz
//! typical oscillator, and firmware tuned on a real module must not fail here);
//! the busy flag still reads as set for the typical 37 µs / 1.52 ms.

use super::{ChipDef, Io, IoDrive, Logic, PinKind, Screen, TextScreen, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 3] = [
    param(&["VDD", "VCC"], 5.0),
    param(&["COLS"], 16.0),
    param(&["ROWS"], 2.0),
];

const RS: usize = 0;
const RW: usize = 1;
const E: usize = 2;
const D0: usize = 3;

/// Typical execution times (fosc 270 kHz).
const T_SHORT: f64 = 37e-6;
const T_CLEAR: f64 = 1.52e-3;
/// Data output delay after E rises (tDDR, 160 ns max at 5 V).
const T_DDR: f64 = 120e-9;

/// Lowest supply (V; HD44780U: 2.7–5.5 V).
const MIN_SUPPLY: f64 = 2.7;

/// Build the controller.
pub fn build(given: &ModelParams) -> Result<ChipDef, String> {
    let [vdd, cols, rows] = read("hd44780", &PARAMS, given)?;
    let (cols, rows) = (cols.round() as usize, rows.round() as usize);
    if !(vdd > 0.0 && (8..=40).contains(&cols) && (1..=4).contains(&rows) && cols * rows <= 80) {
        return Err("hd44780: need VDD > 0, COLS 8–40, ROWS 1–4, COLS × ROWS ≤ 80".into());
    }
    let mut pins: Vec<(String, PinKind)> = ["RS", "RW", "E"]
        .iter()
        .map(|n| (n.to_string(), PinKind::In))
        .collect();
    pins.extend((0..8).map(|k| (format!("D{k}"), PinKind::Io)));
    Ok(ChipDef {
        pins,
        logic: Box::new(Lcd::new(cols, rows)),
        // TTL-compatible inputs at 5 V: VIL 0.6 V, VIH 2.2 V.
        timing: Timing {
            vcc: vdd,
            vil: 0.6 * vdd / 5.0,
            vih: 2.2 * vdd / 5.0,
            delay: 0.0,
            transition: 20e-9,
            rout: 600.0,
            rin: 1e9,
            // DB0–DB7 MOS pull-ups: 50–250 µA at 5 V (datasheet), about 50 kΩ.
            rpull: 50e3,
            ron: 100.0,
        },
    })
}

/// Controller state.
#[derive(Debug, Clone)]
pub struct Lcd {
    cols: usize,
    rows: usize,
    ddram: [u8; 80],
    cgram: [u8; 64],
    /// Address counter; `in_cgram` = it points into CGRAM.
    address: u8,
    in_cgram: bool,
    increment: bool,
    shift_on_write: bool,
    display: bool,
    cursor: bool,
    blink: bool,
    two_lines: bool,
    eight_bit: bool,
    /// 4-bit mode: the high nibble already received.
    nibble: Option<u8>,
    /// 4-bit reads: the next read returns the low nibble.
    read_low: bool,
    shift: u8,
    busy_until: f64,
    changed: bool,
    /// The data pins' pull-ups are on (set at the first evaluation).
    started: bool,
}

impl Lcd {
    fn new(cols: usize, rows: usize) -> Self {
        Self {
            cols,
            rows,
            ddram: [b' '; 80],
            cgram: [0; 64],
            address: 0,
            in_cgram: false,
            increment: true,
            shift_on_write: false,
            display: false,
            cursor: false,
            blink: false,
            two_lines: false,
            eight_bit: true,
            nibble: None,
            read_low: false,
            shift: 0,
            busy_until: 0.0,
            changed: true,
            started: false,
        }
    }

    /// DDRAM index of address `a`.
    /// DDRAM index of address `a`; `None` for the gap 0x28–0x3F of the
    /// 2-line mode (undefined in the datasheet; assumed: writes are lost).
    fn index(&self, a: u8) -> Option<usize> {
        if self.two_lines {
            let line = usize::from(a >= 0x40);
            let col = usize::from(a & 0x3F);
            (col < 40).then_some(line * 40 + col)
        } else {
            Some(usize::from(a) % 80)
        }
    }

    fn step_ac(&mut self) {
        if self.in_cgram {
            self.address = if self.increment {
                self.address + 1
            } else {
                self.address.wrapping_sub(1)
            } & 0x3F;
            return;
        }
        let a = self.address;
        self.address = if self.two_lines {
            match (self.increment, a) {
                (true, 0x27) => 0x40,
                (true, 0x67) => 0x00,
                (false, 0x00) => 0x67,
                (false, 0x40) => 0x27,
                // Outside the two lines (undefined in the datasheet; assumed):
                // count on, kept within the 7-bit counter.
                (true, _) => (a + 1) & 0x7F,
                (false, _) => a.wrapping_sub(1) & 0x7F,
            }
        } else if self.increment {
            (a + 1) % 80
        } else {
            (a + 79) % 80
        };
    }

    fn shift_display(&mut self, right: bool) {
        let n = if self.two_lines { 40 } else { 80 };
        self.shift = if right {
            (self.shift + n - 1) % n
        } else {
            (self.shift + 1) % n
        };
    }

    fn instruction(&mut self, v: u8, t: f64) {
        let mut busy = T_SHORT;
        if v & 0x80 != 0 {
            self.address = v & 0x7F;
            self.in_cgram = false;
        } else if v & 0x40 != 0 {
            self.address = v & 0x3F;
            self.in_cgram = true;
        } else if v & 0x20 != 0 {
            self.eight_bit = v & 0x10 != 0;
            self.two_lines = v & 0x08 != 0;
        } else if v & 0x10 != 0 {
            let right = v & 0x04 != 0;
            if v & 0x08 != 0 {
                self.shift_display(right);
            } else {
                self.in_cgram = false;
                let inc = self.increment;
                self.increment = right;
                self.step_ac();
                self.increment = inc;
            }
        } else if v & 0x08 != 0 {
            self.display = v & 0x04 != 0;
            self.cursor = v & 0x02 != 0;
            self.blink = v & 0x01 != 0;
        } else if v & 0x04 != 0 {
            self.increment = v & 0x02 != 0;
            self.shift_on_write = v & 0x01 != 0;
        } else if v & 0x02 != 0 {
            self.address = 0;
            self.in_cgram = false;
            self.shift = 0;
            busy = T_CLEAR;
        } else if v & 0x01 != 0 {
            self.ddram = [b' '; 80];
            self.address = 0;
            self.in_cgram = false;
            self.shift = 0;
            self.increment = true;
            busy = T_CLEAR;
        }
        self.busy_until = t + busy;
        self.changed = true;
    }

    fn write_data(&mut self, v: u8, t: f64) {
        if self.in_cgram {
            self.cgram[usize::from(self.address)] = v & 0x1F;
        } else {
            if let Some(i) = self.index(self.address) {
                self.ddram[i] = v;
            }
            if self.shift_on_write {
                self.shift_display(!self.increment);
            }
        }
        self.step_ac();
        self.busy_until = t + T_SHORT;
        self.changed = true;
    }

    /// Byte a read returns now.
    fn read_byte(&self, rs: bool, t: f64) -> u8 {
        if rs && self.in_cgram {
            self.cgram[usize::from(self.address)]
        } else if rs {
            self.index(self.address).map_or(b' ', |i| self.ddram[i])
        } else {
            u8::from(t < self.busy_until) << 7 | self.address & 0x7F
        }
    }

    /// DDRAM address shown at row `r`, column `c`.
    /// Rows 0 and 2 show line 1 (0x00–0x27), rows 1 and 3 line 2 (0x40–0x67);
    /// rows 2 and 3 start `cols` characters into their line, and each row
    /// wraps within its 40-character line as the display shifts.
    fn addr_at(&self, r: usize, c: usize) -> u8 {
        let c = c + usize::from(self.shift);
        if self.two_lines {
            let start = if r >= 2 { self.cols } else { 0 };
            (0x40 * (r % 2) + (start + c) % 40) as u8
        } else {
            ((r * self.cols + c) % 80) as u8
        }
    }
}

impl Logic for Lcd {
    fn eval(&mut self, io: &mut Io<'_>) {
        let now = io.time;
        if !std::mem::replace(&mut self.started, true) {
            // An idle bus reads high (firmware uses this to detect the module).
            io.forecast = Some((now, (0..8).map(|k| (now, k, IoDrive::PullUp)).collect()));
        }
        let rs = io.inputs[RS];
        let read = io.inputs[RW];
        if io.fell(E) {
            // A read cycle ends: release the bus; reading data moves the counter.
            if io.prev[RW] {
                io.forecast = Some((
                    now,
                    (0..8).map(|k| (now + 10e-9, k, IoDrive::PullUp)).collect(),
                ));
                if (self.eight_bit || self.read_low) && io.prev[RS] {
                    self.step_ac();
                }
                if !self.eight_bit {
                    self.read_low = !self.read_low;
                }
            } else {
                let bus = io.word(D0, 8) as u8;
                if self.eight_bit {
                    if rs {
                        self.write_data(bus, now);
                    } else {
                        self.instruction(bus, now);
                    }
                } else {
                    self.read_low = false;
                    let high_nibble = bus >> 4;
                    match self.nibble.take() {
                        None => self.nibble = Some(high_nibble),
                        Some(h) => {
                            let v = h << 4 | high_nibble;
                            if rs {
                                self.write_data(v, now);
                            } else {
                                self.instruction(v, now);
                            }
                        }
                    }
                }
            }
        }
        if io.rose(E) && read {
            let b = self.read_byte(rs, now);
            let v = if self.eight_bit {
                b
            } else if self.read_low {
                b << 4
            } else {
                b & 0xF0
            };
            let at = now + T_DDR;
            io.forecast = Some((
                now,
                (0..8)
                    .map(|k| {
                        (
                            at,
                            k,
                            if v >> k & 1 == 1 {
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

    fn min_supply(&self) -> Option<f64> {
        Some(MIN_SUPPLY)
    }

    fn reset(&mut self, t: f64) -> f64 {
        *self = Self::new(self.cols, self.rows);
        t
    }

    fn screen(&mut self) -> Option<Screen> {
        if !std::mem::take(&mut self.changed) {
            return None;
        }
        let rows = (0..self.rows)
            .map(|r| {
                (0..self.cols)
                    .map(|c| {
                        self.index(self.addr_at(r, c))
                            .map_or(b' ', |i| self.ddram[i])
                    })
                    .collect()
            })
            .collect();
        let cursor = (!self.in_cgram).then(|| {
            (0..self.rows)
                .flat_map(|r| (0..self.cols).map(move |c| (r, c)))
                .find(|&(r, c)| self.addr_at(r, c) == self.address)
                .map(|(r, c)| (r as u8, c as u8))
        });
        Some(Screen::Text(TextScreen {
            rows,
            cgram: self.cgram.to_vec(),
            on: self.display,
            cursor: cursor.flatten().filter(|_| self.cursor),
            blink: cursor.flatten().filter(|_| self.blink),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Evaluate `lcd` at `t` with RS, RW, E and the data bus; returns the forecast.
    fn eval(
        lcd: &mut Lcd,
        prev: &mut Vec<bool>,
        now: f64,
        rs: bool,
        rw: bool,
        e: bool,
        bus: u8,
    ) -> Vec<IoChange> {
        let mut inputs = vec![rs, rw, e];
        inputs.extend((0..8).map(|k| bus >> k & 1 == 1));
        let analog = vec![0.0; 11];
        let (mut outs, mut aouts, mut sw) = (vec![], vec![], vec![]);
        let mut io = Io {
            time: now,
            inputs: &inputs,
            prev,
            analog: &analog,
            outputs: &mut outs,
            analog_out: &mut aouts,
            switches: &mut sw,
            wake: None,
            forecast: None,
            bursts: None,
        };
        lcd.eval(&mut io);
        let f = io.forecast.map(|f| f.1).unwrap_or_default();
        *prev = inputs;
        f
    }

    use super::super::IoChange;

    fn write(lcd: &mut Lcd, prev: &mut Vec<bool>, t: f64, rs: bool, v: u8) {
        eval(lcd, prev, t, rs, false, true, v);
        eval(lcd, prev, t + 1e-6, rs, false, false, v);
    }

    #[test]
    fn busy_flag_and_address_read_back() {
        let mut lcd = Lcd::new(16, 2);
        let mut prev = vec![false; 11];
        write(&mut lcd, &mut prev, 0.0, false, 0x38); // 8-bit, 2 lines
        write(&mut lcd, &mut prev, 100e-6, false, 0xC5); // DDRAM 0x45
                                                         // Read at once: busy, AC = 0x45.
        let f = eval(&mut lcd, &mut prev, 110e-6, false, true, true, 0);
        let byte = f
            .iter()
            .fold(0u8, |b, &(_, k, d)| b | u8::from(d == IoDrive::High) << k);
        assert_eq!(byte, 0x80 | 0x45);
        assert!(f.iter().all(|e| (e.0 - 110e-6 - T_DDR).abs() < 1e-12));
        // E falls: the bus is released.
        let f = eval(&mut lcd, &mut prev, 111e-6, false, true, false, 0);
        assert!(f.iter().all(|e| e.2 == IoDrive::PullUp));
        // Later: not busy.
        let f = eval(&mut lcd, &mut prev, 200e-6, false, true, true, 0);
        let byte = f
            .iter()
            .fold(0u8, |b, &(_, k, d)| b | u8::from(d == IoDrive::High) << k);
        assert_eq!(byte, 0x45);
    }

    #[test]
    fn display_shift_moves_the_window() {
        let mut lcd = Lcd::new(16, 2);
        let mut prev = vec![false; 11];
        write(&mut lcd, &mut prev, 0.0, false, 0x38);
        write(&mut lcd, &mut prev, 1e-3, true, b'A');
        write(&mut lcd, &mut prev, 2e-3, false, 0x18); // shift display left
        let s = lcd.screen().and_then(Screen::text).unwrap();
        assert_eq!(s.rows[0][0], b' ');
        assert_eq!(s.rows[0][15], b' ');
        write(&mut lcd, &mut prev, 3e-3, false, 0x1C); // and back right
        assert_eq!(
            lcd.screen().and_then(Screen::text).unwrap().rows[0][0],
            b'A'
        );
    }

    #[test]
    fn four_rows_wrap_within_their_line_when_shifted() {
        let mut lcd = Lcd::new(20, 4);
        let mut prev = vec![false; 11];
        write(&mut lcd, &mut prev, 0.0, false, 0x38);
        // Line 1: 40 characters 'A'.. ; row 0 shows 0–19, row 2 shows 20–39.
        for k in 0..40u8 {
            write(
                &mut lcd,
                &mut prev,
                1e-3 + f64::from(k) * 1e-4,
                true,
                b'A' + k,
            );
        }
        for k in 0..25 {
            write(&mut lcd, &mut prev, 1e-2 + f64::from(k) * 1e-4, false, 0x18);
        }
        let s = lcd.screen().and_then(Screen::text).unwrap();
        let line: Vec<u8> = (0..40u8).map(|k| b'A' + k).collect();
        let shown = |from: usize| (0..20).map(|c| line[(from + c) % 40]).collect::<Vec<_>>();
        assert_eq!(s.rows[0], shown(25));
        assert_eq!(s.rows[2], shown(45));
    }

    #[test]
    fn address_counter_stays_within_7_bits() {
        let mut lcd = Lcd::new(16, 2);
        let mut prev = vec![false; 11];
        write(&mut lcd, &mut prev, 0.0, false, 0x38);
        write(&mut lcd, &mut prev, 1e-3, false, 0x80 | 0x7E);
        for k in 0..300 {
            write(&mut lcd, &mut prev, 2e-3 + f64::from(k) * 1e-4, true, b'x');
        }
        assert!(lcd.address <= 0x7F);
        write(&mut lcd, &mut prev, 0.1, false, 0x80 | 0x7F);
        write(&mut lcd, &mut prev, 0.2, true, b'x');
        assert_eq!(lcd.address, 0x00);
    }
}
