//! USART (RM0008 §27, RM0368 §19): asynchronous mode with the TX line
//! driven bit by bit, RX sampled at bit centres from the pin, and console
//! bytes delivered straight into the data register.

use std::collections::VecDeque;

const PE: u32 = 1;
const FE: u32 = 1 << 1;
const ORE: u32 = 1 << 3;
const IDLE: u32 = 1 << 4;
const RXNE: u32 = 1 << 5;
const TC: u32 = 1 << 6;
const TXE: u32 = 1 << 7;

const RE: u32 = 1 << 2;
const TE: u32 = 1 << 3;
const UE: u32 = 1 << 13;

/// A USART.
#[derive(Debug, Clone)]
pub struct Usart {
    /// Its number.
    pub number: u8,
    /// On the APB2 clock.
    pub apb2: bool,
    sr: u32,
    rdr: u32,
    brr: u32,
    cr1: u32,
    cr2: u32,
    cr3: u32,
    gtpr: u32,
    /// Byte written and not yet in the shift register.
    tdr: Option<u32>,
    /// Remaining (level, end cycle) steps of the frame being sent.
    tx: VecDeque<(bool, u64)>,
    /// Level on TX.
    pub tx_level: bool,
    /// Receiver: start-bit cycle and bit time of the frame being received.
    rx: Option<(u64, u64)>,
    rx_bits: u32,
    rx_sample: u32,
    rx_level: bool,
    /// Bytes sent: (cycle the frame started, byte).
    pub log: Vec<(u64, u8)>,
    /// Console bytes to deliver, and when the next one arrives.
    inbox: VecDeque<u8>,
    inbox_at: u64,
}

impl Usart {
    /// Port number `n` after reset; `apb2`: on the APB2 clock.
    pub fn new(number: u8, apb2: bool) -> Self {
        Self {
            number,
            apb2,
            sr: TXE | TC,
            rdr: 0,
            brr: 0,
            cr1: 0,
            cr2: 0,
            cr3: 0,
            gtpr: 0,
            tdr: None,
            tx: VecDeque::new(),
            tx_level: true,
            rx: None,
            rx_bits: 0,
            rx_sample: 0,
            rx_level: true,
            log: Vec::new(),
            inbox: VecDeque::new(),
            inbox_at: 0,
        }
    }

    /// Bit time in HCLK cycles (`pclk_div` HCLK cycles per PCLK cycle).
    fn bit_time(&self, pclk_div: u64) -> u64 {
        let pclk = if self.cr1 & 1 << 15 != 0 {
            u64::from(self.brr >> 4) * 8 + u64::from(self.brr & 7)
        } else {
            u64::from(self.brr & 0xffff)
        };
        (pclk * pclk_div).max(1)
    }

    /// Data bits per frame including parity (8 or 9).
    fn data_bits(&self) -> u32 {
        if self.cr1 & 1 << 12 != 0 {
            9
        } else {
            8
        }
    }

    /// Stop length in half bits.
    fn stop_halves(&self) -> u64 {
        [2, 1, 4, 3][(self.cr2 >> 12 & 3) as usize]
    }

    /// Whether the peripheral is on.
    pub fn enabled(&self) -> bool {
        self.cr1 & UE != 0
    }

    /// Whether TX is driven (the USART and its transmitter are on).
    pub fn drives_tx(&self) -> bool {
        self.cr1 & (UE | TE) == UE | TE
    }

    /// Whether an interrupt is requested.
    pub fn irq(&self) -> bool {
        let (sr, cr) = (self.sr, self.cr1);
        cr & 1 << 7 != 0 && sr & TXE != 0
            || cr & 1 << 6 != 0 && sr & TC != 0
            || cr & 1 << 5 != 0 && sr & (RXNE | ORE) != 0
            || cr & 1 << 4 != 0 && sr & IDLE != 0
            || cr & 1 << 8 != 0 && sr & PE != 0
    }

    /// Cycle of the next event (`u64::MAX`: none).
    pub fn next_event(&self) -> u64 {
        let mut t = self.tx.front().map_or(u64::MAX, |s| s.1);
        if let Some((start, bit)) = self.rx {
            t = t.min(start + bit * u64::from(2 * self.rx_sample + 1) / 2);
        }
        if !self.inbox.is_empty() && self.cr1 & (UE | RE) == UE | RE {
            t = t.min(self.inbox_at);
        }
        t
    }

    /// The register at offset `off`, with the side effects of reading it.
    pub fn read(&mut self, off: u32) -> u32 {
        match off {
            0x00 => self.sr,
            0x04 => {
                self.sr &= !(RXNE | ORE | FE | PE | IDLE);
                self.rdr
            }
            0x08 => self.brr,
            0x0c => self.cr1,
            0x10 => self.cr2,
            0x14 => self.cr3,
            0x18 => self.gtpr,
            _ => 0,
        }
    }

    /// Write the register at offset `off`.
    pub fn write(&mut self, off: u32, v: u32, now: u64, pclk_div: u64) {
        match off {
            // TC and RXNE clear by writing 0.
            0x00 => self.sr &= v | !(TC | RXNE),
            0x04 => {
                let mask = if self.data_bits() == 9 && self.cr1 & 1 << 10 == 0 {
                    0x1ff
                } else {
                    0xff
                };
                self.tdr = Some(v & mask);
                self.sr &= !(TXE | TC);
                self.load(now, pclk_div);
            }
            0x08 => self.brr = v & 0xffff,
            0x0c => {
                let was = self.cr1;
                self.cr1 = v;
                if !self.drives_tx() {
                    self.tx.clear();
                    self.tx_level = true;
                } else if was & (UE | TE) != UE | TE && self.tx.is_empty() {
                    // Turning the transmitter on sends an idle frame first.
                    let bit = self.bit_time(pclk_div);
                    let len = bit * u64::from(1 + self.data_bits()) + bit * self.stop_halves() / 2;
                    self.tx.push_back((true, now + len));
                }
                if v & (UE | RE) != UE | RE {
                    self.rx = None;
                }
                self.load(now, pclk_div);
            }
            0x10 => self.cr2 = v,
            0x14 => self.cr3 = v,
            0x18 => self.gtpr = v,
            _ => {}
        }
    }

    /// Move a written byte into the shift register if it is free.
    fn load(&mut self, now: u64, pclk_div: u64) {
        if !self.drives_tx() || !self.tx.is_empty() {
            return;
        }
        let Some(data) = self.tdr.take() else {
            return;
        };
        self.sr |= TXE;
        let bit = self.bit_time(pclk_div);
        let n = self.data_bits();
        let mut bits = data;
        if self.cr1 & 1 << 10 != 0 {
            // Parity replaces the most significant data bit.
            let d = data & ((1 << (n - 1)) - 1);
            let odd = self.cr1 & 1 << 9 != 0;
            let p = (d.count_ones() & 1 != 0) ^ odd;
            bits = d | u32::from(p) << (n - 1);
        }
        let mut t = now + bit;
        self.tx.push_back((false, t));
        for k in 0..n {
            t += bit;
            self.tx.push_back((bits >> k & 1 != 0, t));
        }
        t += bit * self.stop_halves() / 2;
        self.tx.push_back((true, t));
        self.tx_level = false;
        self.log.push((now, data as u8));
    }

    /// Handle the events due at `now`; `rx_pin` is the RX level. Returns
    /// true if the TX level changed.
    pub fn service(&mut self, now: u64, pclk_div: u64, rx_pin: bool) -> bool {
        let before = self.tx_level;
        while let Some(&(_, end)) = self.tx.front() {
            if end > now {
                break;
            }
            self.tx.pop_front();
            match self.tx.front() {
                Some(&(level, _)) => self.tx_level = level,
                None => {
                    self.tx_level = true;
                    if self.tdr.is_some() {
                        self.load(end, pclk_div);
                    } else {
                        self.sr |= TC;
                    }
                }
            }
        }
        if let Some((start, bit)) = self.rx {
            let at = start + bit * u64::from(2 * self.rx_sample + 1) / 2;
            if at <= now {
                let n = self.data_bits();
                if self.rx_sample == 0 {
                    if rx_pin {
                        // A glitch, not a start bit.
                        self.rx = None;
                    }
                } else if self.rx_sample <= n {
                    self.rx_bits |= u32::from(rx_pin) << (self.rx_sample - 1);
                } else {
                    if !rx_pin {
                        self.sr |= FE;
                    }
                    self.receive(self.rx_bits);
                    self.rx = None;
                }
                self.rx_sample += 1;
            }
        }
        if !self.inbox.is_empty() && self.cr1 & (UE | RE) == UE | RE && self.inbox_at <= now {
            let b = self.inbox.pop_front().unwrap_or(0);
            self.receive(u32::from(b));
            self.inbox_at = now + self.frame_time(pclk_div);
        }
        self.tx_level != before
    }

    fn receive(&mut self, bits: u32) {
        if self.sr & RXNE != 0 {
            self.sr |= ORE;
            return;
        }
        let mask = if self.cr1 & 1 << 10 != 0 {
            (1 << (self.data_bits() - 1)) - 1
        } else {
            (1 << self.data_bits()) - 1
        };
        self.rdr = bits & mask;
        self.sr |= RXNE;
    }

    fn frame_time(&self, pclk_div: u64) -> u64 {
        let bit = self.bit_time(pclk_div);
        bit * u64::from(1 + self.data_bits()) + bit * self.stop_halves() / 2
    }

    /// The RX pin changed to `level` at `now`.
    pub fn rx_edge(&mut self, level: bool, now: u64, pclk_div: u64) {
        let fell = self.rx_level && !level;
        self.rx_level = level;
        if fell && self.rx.is_none() && self.cr1 & (UE | RE) == UE | RE {
            self.rx = Some((now, self.bit_time(pclk_div)));
            self.rx_bits = 0;
            self.rx_sample = 0;
        }
    }

    /// Queue console bytes; the first arrives one frame from `now`.
    pub fn send(&mut self, bytes: &[u8], now: u64, pclk_div: u64) {
        if self.inbox.is_empty() {
            self.inbox_at = now + self.frame_time(pclk_div);
        }
        self.inbox.extend(bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sends_a_frame_and_receives_one() {
        let mut u = Usart::new(1, true);
        // 72 MHz PCLK2, 115200 baud: BRR 625 (39.0625).
        u.write(0x08, 625, 0, 1);
        u.write(0x0c, UE | TE | RE, 0, 1);
        // Idle frame first (10 bits), then 0x55.
        u.write(0x04, 0x55, 0, 1);
        assert_eq!(u.read(0) & TXE, 0);
        assert_eq!(u.next_event(), 6250);
        let mut levels = Vec::new();
        let mut t = 0;
        while t < 20 * 625 {
            t = u.next_event();
            if u.service(t, 1, true) {
                levels.push((t, u.tx_level));
            }
        }
        assert_eq!(levels[0], (6250, false));
        // 0x55 LSB first: 1,0,1,0,...: the line toggles at every bit.
        assert_eq!(levels.len(), 10);
        assert_eq!(levels.last().unwrap(), &(6250 + 9 * 625, true));
        assert_ne!(u.read(0) & TC, 0);
        assert_eq!(u.log, vec![(6250, 0x55)]);
        // Receive 0xA3 on RX.
        let byte = 0xa3u32;
        u.rx_edge(false, 100_000, 1);
        for k in 0..=9 {
            let at = u.next_event();
            let level = match k {
                0 => false,
                1..=8 => byte >> (k - 1) & 1 != 0,
                _ => true,
            };
            assert_eq!(at, 100_000 + 625 * (2 * k + 1) / 2);
            u.service(at, 1, level);
        }
        assert_ne!(u.read(0) & RXNE, 0);
        assert_eq!(u.read(4), 0xa3);
        assert_eq!(u.read(0) & RXNE, 0);
    }
}
