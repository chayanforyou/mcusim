//! SPI (datasheet chapter 19): master and slave, modes 0–3, either bit order.
//!
//! The master clocks SCK on PB5 and shifts MOSI (PB3) / MISO (PB4) at half
//! SCK periods from the SPDR write. The slave follows SCK edges on its pins
//! while SS (PB2) is low.

use crate::mcu::{pin, Burst, Outs};
use crate::regs::*;

const SS: u8 = pin(0, 2);
const MOSI: u8 = pin(0, 3);
const MISO: u8 = pin(0, 4);
const SCK: u8 = pin(0, 5);

const SPIF: u8 = 0x80;
const WCOL: u8 = 0x40;

#[derive(Debug, Clone, Default)]
pub(crate) struct Spi {
    /// Byte being shifted out and the one being shifted in.
    shift_out: u8,
    shift_in: u8,
    /// SCK edges done in this byte (0–16) and the cycle of the next (master).
    edges: u8,
    next: u64,
    busy: bool,
    sck: bool,
    data_line: bool,
    /// Received byte (read through SPDR).
    rx: u8,
    /// SPSR was read with SPIF set: the next SPDR access clears SPIF.
    seen: bool,
    /// Bytes may go as bursts, the byte under way does, and the ones sent.
    pub link: bool,
    quiet: bool,
    pub bursts: Vec<Burst>,
}

fn enabled(d: &[u8]) -> bool {
    d[SPCR] & 0x40 != 0
}

fn master(d: &[u8]) -> bool {
    d[SPCR] & 0x10 != 0
}

impl Spi {
    /// A device reset; who listens on the pins stays.
    pub fn reset(&mut self) {
        *self = Self {
            link: self.link,
            ..Self::default()
        };
    }

    fn cpol(d: &[u8]) -> bool {
        d[SPCR] & 0x08 != 0
    }

    fn cpha(d: &[u8]) -> bool {
        d[SPCR] & 0x04 != 0
    }

    /// Bit `k` (0–7) of `byte` in transmission order.
    fn bit(d: &[u8], byte: u8, k: u8) -> bool {
        let n = if d[SPCR] & 0x20 != 0 { k } else { 7 - k };
        byte >> n & 1 == 1
    }

    fn put_in(d: &[u8], inp: &mut u8, k: u8, v: bool) {
        let n = if d[SPCR] & 0x20 != 0 { k } else { 7 - k };
        *inp |= u8::from(v) << n;
    }

    /// A master transfer is running.
    pub fn busy(&self) -> bool {
        self.busy
    }

    /// SCK is being clocked edge by edge.
    pub fn clocking(&self) -> bool {
        self.busy && !self.quiet
    }

    /// The level SPI wants on pin `p` (`Some(None)` forces an input).
    pub fn drives(&self, d: &[u8], p: u8) -> Option<Option<bool>> {
        if !enabled(d) {
            return None;
        }
        match (master(d), p) {
            (true, MOSI) => Some(Some(self.data_line)),
            (true, SCK) => Some(Some(self.sck)),
            (true, MISO) => Some(None),
            (false, MISO) => Some(Some(self.data_line)),
            (false, MOSI | SCK | SS) => Some(None),
            _ => None,
        }
    }

    /// Cycles between SCK edges as master.
    pub(crate) fn half_period(d: &[u8]) -> u64 {
        let div = [4, 16, 64, 128][usize::from(d[SPCR] & 3)];
        let div = if d[SPSR] & 1 != 0 { div / 2 } else { div };
        div / 2
    }

    fn finish(&mut self, d: &mut [u8]) {
        self.rx = self.shift_in;
        self.busy = false;
        self.edges = 0;
        d[SPSR] |= SPIF;
    }

    fn set_line(&mut self, v: bool, p: u8, cycle: u64, outs: &mut Outs) {
        if self.data_line != v {
            self.data_line = v;
            outs.mark(cycle, p);
        }
    }

    /// One SCK edge `e` (1–16) of the current byte. Odd edges are leading.
    /// Sampling is on the leading edge when CPHA = 0, else on the trailing one.
    fn edge(&mut self, d: &mut [u8], pins: u32, e: u8, cycle: u64, outs: &mut Outs) {
        let leading = e % 2 == 1;
        let k = (e - 1) / 2;
        let out_pin = if master(d) { MOSI } else { MISO };
        let in_pin = if master(d) { MISO } else { MOSI };
        if leading != Self::cpha(d) {
            Self::put_in(d, &mut self.shift_in, k, pins >> in_pin & 1 == 1);
        } else if Self::cpha(d) || k < 7 {
            // Setup: CPHA = 1 on leading edges (bit k), CPHA = 0 on trailing (bit k + 1).
            let next = if Self::cpha(d) { k } else { k + 1 };
            let v = Self::bit(d, self.shift_out, next);
            self.set_line(v, out_pin, cycle, outs);
        }
        if e == 16 {
            self.finish(d);
        }
    }

    /// Advance over `(from, to]` (master clocking).
    pub fn tick(&mut self, d: &mut [u8], pins: u32, _from: u64, to: u64, outs: &mut Outs) {
        while self.busy && master(d) && self.next <= to {
            let at = self.next;
            if self.quiet {
                // The byte is out: MISO, which nobody drives, reads its level.
                self.shift_in = if pins >> MISO & 1 == 1 { 0xFF } else { 0 };
                let last = Self::bit(d, self.shift_out, 7);
                self.set_line(last, MOSI, at, outs);
                self.finish(d);
                return;
            }
            self.edges += 1;
            self.sck = !self.sck;
            outs.mark(at, SCK);
            let e = self.edges;
            self.edge(d, pins, e, at, outs);
            self.next += Self::half_period(d);
        }
    }

    /// An input pin changed (slave clocking, master mode fault).
    pub fn pin_changed(&mut self, d: &mut [u8], pins: u32, p: u8, cycle: u64, outs: &mut Outs) {
        if !enabled(d) {
            return;
        }
        let level = pins >> p & 1 == 1;
        if master(d) {
            // SS as an input pulled low: another master took the bus.
            if p == SS && !level && d[DDRB] & (1 << 2) == 0 {
                d[SPCR] &= !0x10;
                d[SPSR] |= SPIF;
                self.busy = false;
            }
            return;
        }
        let selected = pins >> SS & 1 == 0;
        if p == SS {
            self.edges = 0;
            self.shift_in = 0;
            if !level && !Self::cpha(d) {
                // CPHA = 0: the first bit is on MISO before the first edge.
                let v = Self::bit(d, self.shift_out, 0);
                self.set_line(v, MISO, cycle, outs);
            }
            return;
        }
        if p != SCK || !selected {
            return;
        }
        // An edge away from the idle level (CPOL) is leading.
        let leading = level != Self::cpol(d);
        if leading != (self.edges % 2 == 0) {
            return; // out of step: ignore
        }
        self.edges += 1;
        let e = self.edges;
        self.edge(d, pins, e, cycle, outs);
        if e == 16 {
            self.shift_in = 0;
            if !Self::cpha(d) {
                let v = Self::bit(d, self.shift_out, 0);
                self.set_line(v, MISO, cycle, outs);
            }
        }
    }

    /// Read SPSR or SPDR (SPIF clears by reading SPSR, then SPDR).
    pub fn read(&mut self, d: &mut [u8], a: usize) -> u8 {
        if a == SPSR {
            self.seen = d[SPSR] & SPIF != 0;
            return d[SPSR];
        }
        if std::mem::take(&mut self.seen) {
            d[SPSR] &= !(SPIF | WCOL);
        }
        self.rx
    }

    /// A CPU write to an SPI register.
    pub fn write(&mut self, d: &mut [u8], pins: u32, a: usize, v: u8, cycle: u64, outs: &mut Outs) {
        match a {
            SPCR => {
                d[SPCR] = v;
                if !enabled(d) {
                    self.busy = false;
                }
                self.sck = Self::cpol(d);
                outs.mark(cycle, SCK);
            }
            SPSR => d[SPSR] = (d[SPSR] & 0xC0) | (v & 1),
            _ => {
                if std::mem::take(&mut self.seen) {
                    d[SPSR] &= !(SPIF | WCOL);
                }
                if self.busy || (!master(d) && self.edges != 0) {
                    d[SPSR] |= WCOL;
                    return;
                }
                self.shift_out = v;
                self.shift_in = 0;
                if !enabled(d) {
                    return;
                }
                if master(d) {
                    self.busy = true;
                    self.edges = 0;
                    self.sck = Self::cpol(d);
                    let half = Self::half_period(d);
                    self.next = cycle + half;
                    // Data is good at rising edges in modes 0 and 3; both pins are outputs.
                    self.quiet =
                        self.link && Self::cpha(d) == Self::cpol(d) && d[DDRB] & 0x28 == 0x28;
                    if self.quiet {
                        self.next = cycle + 16 * half;
                        self.bursts.push(Burst {
                            cycle,
                            first: cycle + if Self::cpol(d) { 2 } else { 1 } * half,
                            period: 2 * half,
                            byte: (0..8).fold(0, |b, k| b << 1 | u8::from(Self::bit(d, v, k))),
                        });
                    } else if !Self::cpha(d) {
                        let b = Self::bit(d, v, 0);
                        self.set_line(b, MOSI, cycle, outs);
                    }
                } else if pins >> SS & 1 == 0 && !Self::cpha(d) {
                    let b = Self::bit(d, v, 0);
                    self.set_line(b, MISO, cycle, outs);
                }
            }
        }
    }
}
