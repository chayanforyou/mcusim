//! UART0 / UART1 (ESP8266 Technical Reference, chapter 11; the ESP32's
//! UARTs have the same registers and use this model too): 128-byte FIFOs,
//! baud from CLKDIV (APB / CLKDIV, with the ESP32's 4-bit fraction in bits
//! 20–23, and its REF_TICK clock choice), data bits, parity and stop bits
//! from CONF0, the RX-full, TX-empty and RX-timeout interrupts. TX frames
//! are driven bit by bit; RX samples the pin at bit centres. Flow control,
//! autobaud and loopback are not modelled.

use std::collections::VecDeque;

const FIFO: usize = 128;
const RXFIFO_FULL: u32 = 1;
const TXFIFO_EMPTY: u32 = 1 << 1;
const PARITY_ERR: u32 = 1 << 2;
const FRM_ERR: u32 = 1 << 3;
const RXFIFO_OVF: u32 = 1 << 4;
const RXFIFO_TOUT: u32 = 1 << 8;

/// A UART.
#[derive(Debug, Clone)]
pub struct Uart {
    tx_fifo: VecDeque<u8>,
    rx_fifo: VecDeque<u8>,
    clkdiv: u32,
    conf0: u32,
    conf1: u32,
    /// Latched interrupt bits (errors, timeout).
    latched: u32,
    int_ena: u32,
    /// TX levels and the cycle each one ends.
    tx: VecDeque<(bool, u64)>,
    /// The TX line level.
    pub tx_level: bool,
    /// RX: line level, (frame start, bit time), bits, sample number.
    rx_level: bool,
    rx: Option<(u64, u64)>,
    rx_bits: u32,
    rx_sample: u32,
    /// When the RX timeout fires (no data for the threshold).
    tout_at: u64,
    /// ESP32: APB cycles per REF_TICK (1 MHz), the clock CONF0 bit 27
    /// (TICK_REF_ALWAYS_ON) = 0 selects. `None` on the ESP8266.
    pub ref_tick: Option<u64>,
    /// Console bytes waiting, and when the next one arrives.
    inbox: VecDeque<u8>,
    inbox_at: u64,
    /// Bytes sent: (cycle the start bit begins, byte).
    pub log: Vec<(u64, u8)>,
}

impl Default for Uart {
    fn default() -> Self {
        Self::new()
    }
}

impl Uart {
    /// A UART after reset (115200 baud at 80 MHz APB, 8N1).
    pub fn new() -> Self {
        Self {
            tx_fifo: VecDeque::new(),
            rx_fifo: VecDeque::new(),
            // 115200 baud (the ROM leaves 74880 for a 26 MHz crystal at
            // 52 MHz; programs set their own).
            clkdiv: 694,
            conf0: 0x1c,
            conf1: 0x6060_0160,
            latched: 0,
            int_ena: 0,
            tx: VecDeque::new(),
            tx_level: true,
            rx_level: true,
            rx: None,
            rx_bits: 0,
            rx_sample: 0,
            tout_at: u64::MAX,
            ref_tick: None,
            inbox: VecDeque::new(),
            inbox_at: u64::MAX,
            log: Vec::new(),
        }
    }

    /// An ESP32 UART: CONF0 at reset selects APB (bit 27 set), and REF_TICK
    /// can be chosen instead.
    pub fn esp32() -> Self {
        Self {
            conf0: 1 << 27 | 0x1c,
            ref_tick: Some(80),
            ..Self::new()
        }
    }

    /// Bit time in CPU cycles (`cpu_div` CPU cycles per APB cycle).
    fn bit_time(&self, cpu_div: u64) -> u64 {
        // From REF_TICK (1 MHz) small divisors are usual; from APB, at
        // least 16 is assumed.
        let (clk, min) = match self.ref_tick {
            Some(r) if self.conf0 & 1 << 27 == 0 => (cpu_div * r, 1),
            _ => (cpu_div, 16),
        };
        let sixteenths =
            u64::from((self.clkdiv & 0xf_ffff).max(min)) * 16 + u64::from(self.clkdiv >> 20 & 15);
        (sixteenths * clk + 8) / 16
    }

    fn data_bits(&self) -> u32 {
        5 + (self.conf0 >> 2 & 3)
    }

    fn parity(&self) -> bool {
        self.conf0 & 2 != 0
    }

    /// Stop bits in half bits.
    fn stop_halves(&self) -> u64 {
        match self.conf0 >> 4 & 3 {
            2 => 3,
            3 => 4,
            _ => 2,
        }
    }

    fn frame_time(&self, cpu_div: u64) -> u64 {
        let bit = self.bit_time(cpu_div);
        bit * u64::from(1 + self.data_bits() + u32::from(self.parity()))
            + bit * self.stop_halves() / 2
    }

    fn raw(&self) -> u32 {
        let full = (self.conf1 & 0x7f) as usize;
        let empty = (self.conf1 >> 8 & 0x7f) as usize;
        let mut r = self.latched;
        if full > 0 && self.rx_fifo.len() >= full {
            r |= RXFIFO_FULL;
        }
        if self.tx_fifo.len() < empty {
            r |= TXFIFO_EMPTY;
        }
        r
    }

    /// The interrupt line.
    pub fn irq(&self) -> bool {
        self.raw() & self.int_ena != 0
    }

    /// The cycle of the next TX / RX / timeout event.
    pub fn next_event(&self) -> u64 {
        let tx = self.tx.front().map_or(u64::MAX, |e| e.1);
        let rx = self.rx.map_or(u64::MAX, |(start, bit)| {
            start + bit * u64::from(2 * self.rx_sample + 1) / 2
        });
        tx.min(rx).min(self.tout_at).min(self.inbox_at)
    }

    /// Read the register at `off` (`cpu_div` CPU cycles per APB cycle).
    pub fn read(&mut self, off: u32, now: u64, cpu_div: u64) -> u32 {
        match off {
            0x00 => {
                let b = self.rx_fifo.pop_front().map_or(0, u32::from);
                if self.rx_fifo.is_empty() {
                    self.tout_at = u64::MAX;
                } else {
                    self.arm_timeout(now, cpu_div);
                }
                b
            }
            0x04 => self.raw(),
            0x08 => self.raw() & self.int_ena,
            0x0c => self.int_ena,
            0x14 => self.clkdiv,
            0x1c => {
                (self.rx_fifo.len() as u32)
                    | u32::from(self.rx_level) << 15
                    | (self.tx_fifo.len() as u32) << 16
                    | u32::from(self.tx_level) << 31
            }
            0x20 => self.conf0,
            0x24 => self.conf1,
            0x78 => 0x0006_2000,
            0x7c => 0x0500_0100,
            _ => 0,
        }
    }

    /// Write a register; true if the TX level may change.
    pub fn write(&mut self, off: u32, v: u32, now: u64, cpu_div: u64) -> bool {
        match off {
            0x00 => {
                if self.tx_fifo.len() < FIFO {
                    self.tx_fifo.push_back(v as u8);
                }
                if self.tx.is_empty() {
                    self.load(now, cpu_div);
                    return true;
                }
            }
            0x0c => self.int_ena = v & 0x1ff,
            0x10 => self.latched &= !v,
            0x14 => self.clkdiv = v & 0xff_ffff,
            0x20 => {
                if v & 1 << 17 != 0 {
                    self.rx_fifo.clear();
                    self.tout_at = u64::MAX;
                }
                if v & 1 << 18 != 0 {
                    self.tx_fifo.clear();
                }
                self.conf0 = v & !(3 << 17);
            }
            0x24 => self.conf1 = v,
            _ => {}
        }
        false
    }

    /// Start shifting the next FIFO byte.
    fn load(&mut self, now: u64, cpu_div: u64) {
        let Some(data) = self.tx_fifo.pop_front() else {
            return;
        };
        let bit = self.bit_time(cpu_div);
        let n = self.data_bits();
        let mut t = now + bit;
        self.tx.push_back((false, t));
        for k in 0..n {
            t += bit;
            self.tx.push_back((data >> k & 1 != 0, t));
        }
        if self.parity() {
            let odd = self.conf0 & 1 != 0;
            let p = ((u32::from(data) & ((1 << n) - 1)).count_ones() & 1 != 0) ^ odd;
            t += bit;
            self.tx.push_back((p, t));
        }
        t += bit * self.stop_halves() / 2;
        self.tx.push_back((true, t));
        self.tx_level = false;
        self.log.push((now, data));
    }

    fn arm_timeout(&mut self, now: u64, cpu_div: u64) {
        if self.conf1 & 1 << 31 != 0 {
            let n = u64::from((self.conf1 >> 24 & 0x7f).max(1));
            self.tout_at = now + n * self.frame_time(cpu_div);
        }
    }

    fn receive(&mut self, byte: u8, now: u64, cpu_div: u64) {
        if self.rx_fifo.len() >= FIFO {
            self.latched |= RXFIFO_OVF;
        } else {
            self.rx_fifo.push_back(byte);
        }
        self.arm_timeout(now, cpu_div);
    }

    /// Handle the events due at `now`; `rx_pin` is the RX level. True if
    /// the TX level changed.
    pub fn service(&mut self, now: u64, cpu_div: u64, rx_pin: bool) -> bool {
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
                    self.load(end, cpu_div);
                }
            }
        }
        if let Some((start, bit)) = self.rx {
            let at = start + bit * u64::from(2 * self.rx_sample + 1) / 2;
            if at <= now {
                let frame_bits = self.data_bits() + u32::from(self.parity());
                if self.rx_sample == 0 {
                    if rx_pin {
                        self.rx = None;
                    }
                } else if self.rx_sample <= frame_bits {
                    self.rx_bits |= u32::from(rx_pin) << (self.rx_sample - 1);
                } else {
                    if !rx_pin {
                        self.latched |= FRM_ERR;
                    }
                    let data_bits = self.data_bits();
                    if self.parity() {
                        let odd = self.conf0 & 1 != 0;
                        let parity_bit = self.rx_bits >> data_bits & 1 != 0;
                        if ((self.rx_bits & ((1 << data_bits) - 1)).count_ones() & 1 != 0) ^ odd
                            != parity_bit
                        {
                            self.latched |= PARITY_ERR;
                        }
                    }
                    self.receive((self.rx_bits & ((1 << data_bits) - 1)) as u8, now, cpu_div);
                    self.rx = None;
                }
                self.rx_sample += 1;
            }
        }
        if self.inbox_at <= now {
            if let Some(b) = self.inbox.pop_front() {
                self.receive(b, now, cpu_div);
            }
            self.inbox_at = if self.inbox.is_empty() {
                u64::MAX
            } else {
                now + self.frame_time(cpu_div)
            };
        }
        if self.tout_at <= now {
            self.tout_at = u64::MAX;
            if !self.rx_fifo.is_empty() {
                self.latched |= RXFIFO_TOUT;
            }
        }
        self.tx_level != before
    }

    /// The CPU clock changed at `now`, from `old` to `new` CPU cycles per APB cycle: a frame under
    /// way keeps its bit rate, which comes from APB.
    pub fn rescale(&mut self, now: u64, old: u64, new: u64) {
        if old == new {
            return;
        }
        let at = |t: u64| match t {
            u64::MAX => t,
            _ if t >= now => now + (t - now) * new / old,
            _ => now.saturating_sub((now - t) * new / old),
        };
        for step in &mut self.tx {
            step.1 = at(step.1);
        }
        if let Some((start, bit)) = &mut self.rx {
            *start = at(*start);
            *bit = *bit * new / old;
        }
        self.tout_at = at(self.tout_at);
        self.inbox_at = at(self.inbox_at);
    }

    /// The RX pin changed to `level` at `now`.
    pub fn rx_edge(&mut self, level: bool, now: u64, cpu_div: u64) {
        let fell = self.rx_level && !level;
        self.rx_level = level;
        if fell && self.rx.is_none() {
            self.rx = Some((now, self.bit_time(cpu_div)));
            self.rx_bits = 0;
            self.rx_sample = 0;
        }
    }

    /// Queue console bytes; the first arrives one frame from `now`.
    pub fn send(&mut self, bytes: &[u8], now: u64, cpu_div: u64) {
        if self.inbox.is_empty() {
            self.inbox_at = now + self.frame_time(cpu_div);
        }
        self.inbox.extend(bytes);
    }

    /// TX FIFO free (ROM `uart_tx_one_char` waits for room).
    pub fn tx_room(&self) -> bool {
        self.tx_fifo.len() < FIFO
    }

    /// Is the transmitter idle (FIFO empty, last frame sent)?
    pub fn tx_idle(&self) -> bool {
        self.tx_fifo.is_empty() && self.tx.is_empty()
    }

    /// Take a received byte (ROM `uart_rx_one_char`).
    pub fn pop_rx(&mut self) -> Option<u8> {
        self.rx_fifo.pop_front()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_frame_keeps_its_bit_rate_when_the_cpu_clock_changes() {
        let mut u = Uart::new();
        u.write(0x14, 100, 0, 1);
        u.write(0x00, 0x55, 0, 1);
        u.service(100, 1, true);
        // Half way through bit 0 (100–200 at 1 cycle per APB cycle) the CPU goes three times as fast.
        u.rescale(150, 1, 3);
        assert_eq!(u.next_event(), 150 + 3 * 50);
        u.service(300, 3, true);
        assert_eq!(u.next_event(), 300 + 3 * 100);
    }

    #[test]
    fn sends_8n1_and_receives_a_console_byte() {
        let mut u = Uart::new();
        u.write(0x14, 100, 0, 1);
        u.write(0x00, 0x41, 0, 1);
        let mut edges = Vec::new();
        while u.next_event() != u64::MAX {
            let at = u.next_event();
            if u.service(at, 1, true) {
                edges.push((at, u.tx_level));
            }
        }
        // 0x41 = 0100_0001: start 0, then bits 1,0,0,0,0,0,1,0, stop.
        assert_eq!(edges[0], (100, true));
        assert_eq!(edges.last(), Some(&(900, true)));
        assert_eq!(u.log, vec![(0, 0x41)]);
        u.send(b"z", 1000, 1);
        u.service(2000, 1, true);
        assert_eq!(u.read(0x1c, 2000, 1) & 0xff, 1);
        assert_eq!(u.read(0x00, 2000, 1), u32::from(b'z'));
    }
}
