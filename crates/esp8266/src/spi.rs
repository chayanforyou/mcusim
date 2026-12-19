//! HSPI (SPI1) master: the user transaction Arduino's `SPI` library uses.
//! Writing SPI_USR (CMD bit 18) shifts the MOSI phase out of W0–W15
//! (`(U1 >> 17) + 1` bits) and, in duplex mode, samples MISO into the same
//! bits; a MISO-only phase reads `(U1 >> 8) + 1` bits. Bytes go W0 low byte
//! first, MSB first unless CTRL bit 26 (write) / 25 (read) asks for LSB
//! first. Clock: 80 MHz with CLK bit 31, else 80 MHz / ((PRE + 1)·(N + 1)).
//! Polarity is PIN bit 29; the edge is USER bit 7 (SPI_CK_OUT_EDGE) XOR the
//! polarity, as Arduino's `setDataMode` sets them. Hardware CS (GPIO15)
//! goes low during the transfer when CS0 is enabled (PIN bit 0 clear).
//!
//! Checked with Arduino's SPI library (tests/spi.rs): transfer, transfer16,
//! multi-byte transfer and writeBytes (W0–W15, MOSI-only), modes 0 and 3,
//! MSB / LSB first, 1 MHz and 500 kHz. The library uses only the user
//! MOSI / MISO phases, never the command, address or dummy phases or the
//! MISO high part. Edges fall on whole CPU cycles, so a clock faster than
//! half the CPU clock (80 MHz at an 80 MHz CPU) comes out slower.
//! Not modelled: the command, address and dummy phases, the high-part
//! buffers, the CS setup / hold times, the clock's H / L duty fields,
//! slave mode and the SPI interrupt.

use std::collections::VecDeque;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ev {
    Sck(bool),
    Mosi(bool),
    Cs(bool),
    /// Sample MISO into bit `n`.
    Sample(u32),
    Done,
}

/// SPI1.
#[derive(Debug, Clone)]
pub(crate) struct Spi {
    regs: [u32; 64],
    queue: VecDeque<(u64, Ev)>,
    pub sck: bool,
    pub mosi: bool,
    pub cs: bool,
    busy: bool,
}

const CMD: usize = 0; // 0x00
const CTRL: usize = 0x08 / 4;
const CLK: usize = 0x18 / 4;
const USER: usize = 0x1c / 4;
const USER1: usize = 0x20 / 4;
const PIN: usize = 0x2c / 4;
const W0: usize = 0x40 / 4;

impl Spi {
    pub fn new() -> Self {
        let mut regs = [0; 64];
        regs[PIN] = 0x0000_0006;
        Self {
            regs,
            queue: VecDeque::new(),
            sck: false,
            mosi: true,
            cs: true,
            busy: false,
        }
    }

    pub fn next_event(&self) -> u64 {
        self.queue.front().map_or(u64::MAX, |e| e.0)
    }

    pub fn read(&self, off: u32) -> u32 {
        let k = (off as usize & 0xff) / 4;
        if k == CMD {
            self.regs[CMD] & !(1 << 18) | u32::from(self.busy) << 18
        } else {
            self.regs[k]
        }
    }

    /// Write a register; true if the pins may change.
    pub fn write(&mut self, off: u32, v: u32, now: u64, cpu_div: u64) -> bool {
        let k = (off as usize & 0xff) / 4;
        self.regs[k] = v;
        if k == PIN && !self.busy {
            self.sck = v & 1 << 29 != 0;
            return true;
        }
        if k == CMD && v & 1 << 18 != 0 && !self.busy {
            self.start(now, cpu_div);
            return true;
        }
        false
    }

    fn bit(&self, n: u32, lsb_first: bool) -> bool {
        let byte = n / 8;
        let b = if lsb_first { n % 8 } else { 7 - n % 8 };
        self.regs[W0 + (byte / 4) as usize] >> (8 * (byte % 4) + b) & 1 != 0
    }

    fn start(&mut self, now: u64, cpu_div: u64) {
        let clk = self.regs[CLK];
        let period = if clk & 1 << 31 != 0 {
            cpu_div
        } else {
            cpu_div * u64::from((clk >> 18 & 0x1fff) + 1) * u64::from((clk >> 12 & 0x3f) + 1)
        };
        let half = (period / 2).max(1);
        let user = self.regs[USER];
        let (mosi_on, miso_on) = (user & 1 << 27 != 0, user & 1 << 28 != 0 || user & 1 != 0);
        let u1 = self.regs[USER1];
        let n = if mosi_on {
            (u1 >> 17 & 0x1ff) + 1
        } else if miso_on {
            (u1 >> 8 & 0x1ff) + 1
        } else {
            0
        };
        let cpol = self.regs[PIN] & 1 << 29 != 0;
        let cpha = (user & 1 << 7 != 0) ^ cpol;
        let lsb_out = self.regs[CTRL] & 1 << 26 != 0;
        let hw_cs = self.regs[PIN] & 1 == 0;
        self.busy = true;
        let bits: Vec<bool> = (0..n).map(|i| self.bit(i, lsb_out)).collect();
        let q = &mut self.queue;
        if hw_cs {
            q.push_back((now, Ev::Cs(false)));
        }
        for i in 0..n {
            let lead = now + half + 2 * half * u64::from(i);
            let trail = lead + half;
            let out = mosi_on.then(|| bits[i as usize]);
            let (set_at, sample_at) = if cpha {
                (lead, trail)
            } else {
                (if i == 0 { now } else { lead - half }, lead)
            };
            if let Some(b) = out {
                q.push_back((set_at, Ev::Mosi(b)));
            }
            q.push_back((lead, Ev::Sck(!cpol)));
            if miso_on {
                q.push_back((sample_at, Ev::Sample(i)));
            }
            q.push_back((trail, Ev::Sck(cpol)));
        }
        let end = now + half + 2 * half * u64::from(n);
        if hw_cs {
            q.push_back((end, Ev::Cs(true)));
        }
        q.push_back((end, Ev::Done));
        q.make_contiguous().sort_by_key(|e| e.0);
    }

    /// Handle the events due at `now`; `miso` is the MISO level. True if
    /// an output changed.
    pub fn service(&mut self, now: u64, miso: bool) -> bool {
        let mut changed = false;
        while let Some(&(at, ev)) = self.queue.front() {
            if at > now {
                break;
            }
            self.queue.pop_front();
            match ev {
                Ev::Sck(l) => {
                    changed |= self.sck != l;
                    self.sck = l;
                }
                Ev::Mosi(l) => {
                    changed |= self.mosi != l;
                    self.mosi = l;
                }
                Ev::Cs(l) => {
                    changed |= self.cs != l;
                    self.cs = l;
                }
                Ev::Sample(n) => {
                    let lsb = self.regs[CTRL] & 1 << 25 != 0;
                    let byte = n / 8;
                    let b = if lsb { n % 8 } else { 7 - n % 8 };
                    let (w, s) = (W0 + (byte / 4) as usize, 8 * (byte % 4) + b);
                    self.regs[w] = self.regs[w] & !(1 << s) | u32::from(miso) << s;
                }
                Ev::Done => {
                    self.busy = false;
                    self.regs[CMD] &= !(1 << 18);
                }
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Mode 0, 8 bits MSB first, duplex, SCK = 80 MHz / 8 at 1 CPU cycle
    /// per APB cycle: 0xA5 out, MISO high reads 0xFF.
    #[test]
    fn shifts_a_byte_in_mode_0() {
        let mut s = Spi::new();
        s.write(0x18, 7 << 12, 0, 1);
        s.write(0x1c, 1 << 27 | 1, 0, 1);
        s.write(0x20, 7 << 17 | 7 << 8, 0, 1);
        s.write(0x40, 0xa5, 0, 1);
        s.write(0x2c, 6, 0, 1);
        s.write(0x00, 1 << 18, 0, 1);
        assert_eq!(s.read(0x00) & 1 << 18, 1 << 18);
        let (mut rises, mut bits) = (Vec::new(), 0u32);
        while s.next_event() != u64::MAX {
            let t = s.next_event();
            let before = s.sck;
            s.service(t, true);
            if s.sck && !before {
                rises.push(t);
                bits = bits << 1 | u32::from(s.mosi);
            }
        }
        assert_eq!(rises, vec![4, 12, 20, 28, 36, 44, 52, 60]);
        assert_eq!(bits, 0xa5);
        assert_eq!(s.read(0x40) & 0xff, 0xff);
        assert_eq!(s.read(0x00) & 1 << 18, 0);
    }
}
