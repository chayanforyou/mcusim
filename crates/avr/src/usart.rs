//! USART0 in asynchronous mode (datasheet chapter 20).
//!
//! The transmitter drives TXD (PD1) bit by bit; finished bytes are also
//! collected for the serial monitor. The receiver samples RXD (PD0) at the
//! middle of each bit after a start edge; bytes from the serial monitor
//! arrive as if on an idle line, one frame time each. Synchronous and
//! multi-processor modes are not modelled.

use crate::mcu::{pin, Outs};
use crate::regs::*;
use std::collections::VecDeque;

const TXD: u8 = pin(2, 1);
const RXD: u8 = pin(2, 0);

/// UCSR0A bits.
const RXC: u8 = 0x80;
const TXC: u8 = 0x40;
const UDRE: u8 = 0x20;
const FE: u8 = 0x10;
const DOR: u8 = 0x08;
const UPE: u8 = 0x04;

#[derive(Debug, Clone)]
struct Frame {
    /// Bits in line order (start, data LSB first, parity, stop).
    bits: u16,
    len: u8,
    /// Index of the bit on the line now.
    bit_index: u8,
    /// Cycle the current bit ends.
    next: u64,
    byte: u8,
}

#[derive(Debug, Clone)]
struct Rx {
    /// Cycle the start bit began.
    start: u64,
    /// Data bits and parity (as [`format`]) when the byte began.
    format: (u8, u8),
    bits: u16,
    sampled: u8,
}

/// A received byte with its error flags (FE, DOR, UPE) and ninth bit.
type Received = (u8, u8, bool);

#[derive(Debug, Clone, Default)]
pub(crate) struct Usart {
    tx: Option<Frame>,
    tx_buf: Option<u16>,
    /// TXD level while transmitting (idle high).
    line: bool,
    rx: Option<Rx>,
    fifo: VecDeque<Received>,
    /// A byte from the serial monitor in flight: (done cycle, byte).
    virtual_rx: Option<(u64, u8)>,
    /// Bytes waiting to be sent by the serial monitor.
    pub inbox: VecDeque<u8>,
    /// Bytes fully transmitted, with the cycle each finished (for the
    /// serial monitor).
    pub sent: Vec<(u64, u8)>,
    /// RXD is not connected to anything: only serial-monitor bytes arrive.
    pub rx_unconnected: bool,
}

/// Frame format from UCSR0B/C: (data bits, parity: 0 none / 2 even / 3 odd, stop bits).
fn format(d: &[u8]) -> (u8, u8, u8) {
    let size = (d[UCSR0C] >> 1 & 3) | (d[UCSR0B] & 4);
    let data = match size {
        0..=3 => 5 + size,
        _ => 9,
    };
    (data, d[UCSR0C] >> 4 & 3, 1 + (d[UCSR0C] >> 3 & 1))
}

fn bit_cycles(d: &[u8]) -> u64 {
    let ubrr = u64::from(u16::from_le_bytes([d[UBRR0L], d[UBRR0H] & 0x0F]));
    (ubrr + 1) * if d[UCSR0A] & 2 != 0 { 8 } else { 16 }
}

impl Usart {
    /// Power-on values: UDRE set, 8N1 format.
    pub fn reset_regs(d: &mut [u8]) {
        d[UCSR0A] = UDRE;
        d[UCSR0C] = 0x06;
    }

    fn tx_on(d: &[u8]) -> bool {
        d[UCSR0B] & 0x08 != 0
    }

    fn rx_on(d: &[u8]) -> bool {
        d[UCSR0B] & 0x10 != 0
    }

    /// TXD and RXD: `Some(Some(level))` drives, `Some(None)` forces an input.
    pub fn drives(&self, d: &[u8], p: u8) -> Option<Option<bool>> {
        if p == TXD && Self::tx_on(d) {
            Some(Some(self.tx.is_none() || self.line))
        } else if p == RXD && Self::rx_on(d) {
            Some(None)
        } else {
            None
        }
    }

    fn start_tx(&mut self, d: &mut [u8], value: u16, cycle: u64, outs: &mut Outs) {
        let (data, parity, stop) = format(d);
        let value = value & ((1 << data) - 1);
        let mut bits = value << 1; // start bit 0
        let mut len = 1 + data;
        if parity >= 2 {
            let odd = value.count_ones() % 2 == 1;
            bits |= u16::from(odd ^ (parity == 3)) << len;
            len += 1;
        }
        for _ in 0..stop {
            bits |= 1 << len;
            len += 1;
        }
        self.tx = Some(Frame {
            bits,
            len,
            bit_index: 0,
            next: cycle + bit_cycles(d),
            byte: value as u8,
        });
        self.line = false;
        outs.mark(cycle, TXD);
    }

    fn deliver(&mut self, d: &mut [u8], r: Received) {
        if self.fifo.len() >= 2 {
            if let Some(last) = self.fifo.back_mut() {
                last.1 |= DOR;
            }
            return;
        }
        self.fifo.push_back(r);
        self.show(d);
    }

    /// Reflect the head of the FIFO in UCSR0A / RXB8.
    fn show(&self, d: &mut [u8]) {
        d[UCSR0A] &= !(RXC | FE | DOR | UPE);
        if let Some(&(_, flags, b8)) = self.fifo.front() {
            d[UCSR0A] |= RXC | flags;
            d[UCSR0B] = d[UCSR0B] & !2 | u8::from(b8) << 1;
        }
    }

    /// Advance over `(from, to]`.
    pub fn tick(&mut self, d: &mut [u8], pins: u32, from: u64, to: u64, outs: &mut Outs) {
        while let Some(f) = self.tx.as_mut() {
            if f.next > to {
                break;
            }
            let at = f.next;
            f.bit_index += 1;
            if f.bit_index < f.len {
                f.next += bit_cycles(d);
                let level = f.bits >> f.bit_index & 1 == 1;
                if level != self.line {
                    self.line = level;
                    outs.mark(at, TXD);
                }
                continue;
            }
            self.sent.push((at, f.byte));
            self.tx = None;
            match self.tx_buf.take() {
                Some(v) => {
                    d[UCSR0A] |= UDRE;
                    self.start_tx(d, v, at, outs);
                }
                None => d[UCSR0A] |= TXC,
            }
        }
        if !Self::rx_on(d) {
            self.rx = None;
            return;
        }
        let (data, parity, _) = format(d);
        let bit = bit_cycles(d);
        let low = !self.rx_unconnected && pins >> RXD & 1 == 0;
        if self.rx.is_none() && self.virtual_rx.is_none() && low {
            self.rx = Some(Rx {
                start: from,
                format: (data, parity),
                bits: 0,
                sampled: 0,
            });
        }
        // Sample each bit in its middle: start, data, parity, first stop.
        while let Some(rx) = self.rx.as_mut() {
            let (data, parity) = rx.format;
            let total = 2 + data + u8::from(parity >= 2);
            let at = rx.start + bit / 2 + u64::from(rx.sampled) * bit;
            if at > to {
                break;
            }
            let level = self.rx_unconnected || pins >> RXD & 1 == 1;
            if rx.sampled == 0 && level {
                self.rx = None; // a glitch, not a start bit
                break;
            }
            rx.bits |= u16::from(level) << rx.sampled;
            rx.sampled += 1;
            if rx.sampled == total {
                let value = rx.bits >> 1 & ((1 << data) - 1);
                let mut flags = 0;
                if rx.bits >> (total - 1) & 1 == 0 {
                    flags |= FE;
                }
                if parity >= 2 {
                    let p = rx.bits >> (1 + data) & 1 == 1;
                    if p != ((value.count_ones() % 2 == 1) ^ (parity == 3)) {
                        flags |= UPE;
                    }
                }
                self.rx = None;
                self.deliver(d, (value as u8, flags, value >> 8 & 1 == 1));
            }
        }
        // Serial-monitor bytes, one frame time each, while the line is idle.
        if self.virtual_rx.is_none() && self.rx.is_none() {
            if let Some(b) = self.inbox.pop_front() {
                let frame = u64::from(2 + data + u8::from(parity >= 2));
                self.virtual_rx = Some((from + frame * bit, b));
            }
        }
        if let Some((done, b)) = self.virtual_rx {
            if done <= to {
                self.virtual_rx = None;
                self.deliver(d, (b, 0, false));
            }
        }
    }

    /// Read UDR0: pops the receive FIFO.
    pub fn read_udr(&mut self, d: &mut [u8]) -> u8 {
        let v = self.fifo.pop_front().map_or(0, |r| r.0);
        self.show(d);
        v
    }

    /// A CPU write to a USART register.
    pub fn write(&mut self, d: &mut [u8], a: usize, v: u8, cycle: u64, outs: &mut Outs) {
        match a {
            UDR0 => {
                if !Self::tx_on(d) {
                    return;
                }
                let value = u16::from(v) | u16::from(d[UCSR0B] & 1) << 8;
                if self.tx.is_none() {
                    self.start_tx(d, value, cycle, outs);
                } else if self.tx_buf.is_none() {
                    self.tx_buf = Some(value);
                    d[UCSR0A] &= !UDRE;
                }
            }
            UCSR0A => {
                // TXC clears on writing 1; U2X and MPCM are writable.
                let keep = d[UCSR0A] & (RXC | UDRE | FE | DOR | UPE);
                let txc = d[UCSR0A] & TXC & !(v & TXC);
                d[UCSR0A] = keep | txc | (v & 3);
            }
            UCSR0B => {
                let was_tx = Self::tx_on(d);
                d[UCSR0B] = (d[UCSR0B] & 2) | (v & !2);
                if was_tx && !Self::tx_on(d) {
                    self.tx = None;
                    self.tx_buf = None;
                    d[UCSR0A] |= UDRE;
                }
                if !Self::rx_on(d) {
                    self.fifo.clear();
                    self.virtual_rx = None;
                    self.show(d);
                }
            }
            _ => d[a] = v,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The frame format changed during a byte takes effect with the next one,
    /// and the receiver does not lose its place.
    #[test]
    fn a_format_change_waits_for_the_byte_under_way() {
        let mut data = vec![0u8; 0x900];
        Usart::reset_regs(&mut data);
        data[UCSR0B] = 0x10; // receiver on, 8N1 at 16 cycles per bit
        let mut usart = Usart::default();
        let mut outs = Outs::default();
        // 0x5A, least significant bit first, between a start and a stop bit.
        let line = |bit: u64| bit > 8 || bit > 0 && 0x5A >> (bit - 1) & 1 == 1;
        for cycle in 0..16 * 11 {
            if cycle == 16 * 8 {
                data[UCSR0C] = 0x00; // 5 data bits
            }
            let pins = u32::from(line(cycle / 16)) << RXD;
            usart.tick(&mut data, pins, cycle, cycle + 1, &mut outs);
        }
        assert_eq!(data[UCSR0A] & (RXC | FE), RXC);
        assert_eq!(usart.read_udr(&mut data), 0x5A);
        assert!(usart.rx.is_none());
    }
}
