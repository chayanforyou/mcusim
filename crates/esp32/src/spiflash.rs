//! The SPI flash chip and the SPI1 controller ESP-IDF drives it through
//! (ESP32 Technical Reference Manual, chapter "SPI"; register layout from
//! ESP-IDF's `spi_struct.h` / `spi_flash_ll.h`, Apache-2.0).
//!
//! Both the native commands (CMD register bits 20–31: READ, WREN, WRDI,
//! RDID, RDSR, WRSR, PP, SE, BE, CE, DP, RES) and user commands (USR,
//! bit 18: command, address, MOSI and MISO phases from USER / USER1 /
//! USER2 / MOSI_DLEN / MISO_DLEN, data in W0–W15) finish at once.
//!
//! The chip: 4 MB NOR flash with JEDEC ID EF 40 16 (a Winbond W25Q32, as on
//! many ESP32-WROOM-32 modules; assumed), status registers 1 and 2, write
//! enable latch. Programming only clears bits; erasing sets them. Program
//! and erase take no time (WIP never reads set). Not modelled: SPI0 (the
//! cache's own port), the SFDP table, suspend / resume, protection bits.

use std::sync::Arc;

/// Flash size (4 MB).
pub const FLASH_SIZE: u32 = 4 << 20;
/// JEDEC manufacturer, memory type and capacity bytes.
const JEDEC_ID: [u8; 3] = [0xef, 0x40, 0x16];

// Register word indices (byte offset / 4).
const CMD: usize = 0;
const ADDR: usize = 1;
const RD_STATUS: usize = 4;
const USER: usize = 7;
const USER1: usize = 8;
const USER2: usize = 9;
const MOSI_DLEN: usize = 10;
const MISO_DLEN: usize = 11;
const W0: usize = 32;

/// The flash chip and its SPI1 controller.
#[derive(Debug, Clone)]
pub struct SpiFlash {
    mem: Arc<Vec<u8>>,
    regs: [u32; 64],
    /// Status registers 1 (bits 0–7) and 2 (bits 8–15).
    status: u16,
}

impl SpiFlash {
    /// Take the contents of `other`, keeping the registers.
    pub(crate) fn keep_contents_of(&mut self, other: &Self) {
        self.mem = Arc::clone(&other.mem);
    }

    /// A chip holding `image` (the rest erased).
    pub fn new(image: &[u8]) -> Self {
        Self {
            mem: Arc::new(image.to_vec()),
            regs: [0; 64],
            status: 0,
        }
    }

    /// The byte at `off`; `None` past the chip.
    pub fn at(&self, off: u32) -> Option<u8> {
        (off < FLASH_SIZE).then(|| self.mem.get(off as usize).copied().unwrap_or(0xff))
    }

    /// Program one byte (bits only go from 1 to 0).
    pub fn program(&mut self, off: u32, b: u8) {
        if off < FLASH_SIZE {
            let f = Arc::make_mut(&mut self.mem);
            if f.len() <= off as usize {
                f.resize(off as usize + 1, 0xff);
            }
            f[off as usize] &= b;
        }
    }

    /// Erase `len` bytes from `off` (aligned down to `len`).
    pub fn erase(&mut self, off: u32, len: u32) {
        let start = (off & !(len - 1)) as usize;
        let f = Arc::make_mut(&mut self.mem);
        let end = (start + len as usize).min(f.len());
        if start < end {
            f[start..end].fill(0xff);
        }
    }

    /// SPI1 register at `off` (from 0x3FF42000).
    pub fn read(&self, off: u32) -> u32 {
        self.regs.get(off as usize / 4).copied().unwrap_or(0)
    }

    /// Write an SPI1 register; a write to CMD runs the command.
    pub fn write(&mut self, off: u32, v: u32) {
        let Some(r) = self.regs.get_mut(off as usize / 4) else {
            return;
        };
        *r = v;
        if off as usize / 4 == CMD && v != 0 {
            if v & 1 << 18 != 0 {
                self.user_command();
            } else {
                self.native_command(v);
            }
            self.regs[CMD] = 0;
        }
    }

    fn buf_byte(&self, k: usize) -> u8 {
        (self.regs[W0 + k / 4 % 16] >> (8 * (k % 4))) as u8
    }

    fn set_buf(&mut self, bytes: &[u8]) {
        for (k, &b) in bytes.iter().enumerate().take(64) {
            let w = &mut self.regs[W0 + k / 4];
            let sh = 8 * (k % 4);
            *w = *w & !(0xff << sh) | u32::from(b) << sh;
        }
    }

    /// The native command bits of CMD.
    fn native_command(&mut self, v: u32) {
        let addr = self.regs[ADDR] & 0xff_ffff;
        let len = (self.regs[ADDR] >> 24).min(64) as usize;
        let op = match (20..32).rev().find(|&b| v & 1 << b != 0) {
            Some(31) => 0x03,
            Some(30) => 0x06,
            Some(29) => 0x04,
            Some(28) => 0x9f,
            Some(27) => 0x05,
            Some(26) => 0x01,
            Some(25) => 0x02,
            Some(24) => 0x20,
            Some(23) => 0xd8,
            Some(22) => 0xc7,
            _ => return,
        };
        match op {
            0x05 => self.regs[RD_STATUS] = u32::from(self.status),
            0x01 => {
                let w = self.regs[RD_STATUS] as u16;
                self.flash_op(0x01, addr, &w.to_le_bytes(), 0);
            }
            0x02 => {
                let data: Vec<u8> = (0..len).map(|k| self.buf_byte(k)).collect();
                self.flash_op(0x02, addr, &data, 0);
            }
            _ => {
                let out = self.flash_op(op, addr, &[], if op == 0x9f { 3 } else { len });
                self.set_buf(&out);
            }
        }
    }

    /// A user command: command, address, MOSI and MISO phases.
    fn user_command(&mut self) {
        let user = self.regs[USER];
        if user & 1 << 31 == 0 {
            return;
        }
        let op = (self.regs[USER2] & 0xff) as u8;
        let addr = if user & 1 << 30 != 0 {
            let bits = (self.regs[USER1] >> 26) + 1;
            if bits >= 32 {
                self.regs[ADDR]
            } else {
                self.regs[ADDR] >> (32 - bits)
            }
        } else {
            0
        };
        let mosi = if user & 1 << 27 != 0 {
            let n = ((self.regs[MOSI_DLEN] & 0xff_ffff) as usize + 8) / 8;
            (0..n.min(64)).map(|k| self.buf_byte(k)).collect()
        } else {
            Vec::new()
        };
        let miso = if user & 1 << 28 != 0 {
            ((self.regs[MISO_DLEN] & 0xff_ffff) as usize + 8) / 8
        } else {
            0
        };
        let out = self.flash_op(op, addr, &mosi, miso.min(64));
        if miso > 0 {
            self.set_buf(&out);
        }
    }

    /// The flash chip's response to command `op`: `n` bytes out.
    fn flash_op(&mut self, op: u8, addr: u32, data: &[u8], n: usize) -> Vec<u8> {
        let wel = self.status & 2 != 0;
        let mut out = vec![0xff; n];
        match op {
            0x9f => {
                for (o, b) in out.iter_mut().zip(JEDEC_ID) {
                    *o = b;
                }
            }
            0x05 => out.fill(self.status as u8),
            0x35 => out.fill((self.status >> 8) as u8),
            0x06 => self.status |= 2,
            0x04 => self.status &= !2,
            0x01 | 0x31 if wel => {
                // WRSR (one or two bytes) or WRSR2.
                let (lo, hi) = (self.status & 0xff, self.status >> 8);
                self.status = match (op, data) {
                    (0x31, [b, ..]) => lo | u16::from(*b) << 8,
                    (_, [a, b, ..]) => u16::from(*a) | u16::from(*b) << 8,
                    (_, [a]) => u16::from(*a) | hi << 8,
                    _ => self.status,
                } & !3;
            }
            // Reads: plain, fast, dual / quad output and I/O.
            0x03 | 0x0b | 0x3b | 0x6b | 0xbb | 0xeb => {
                for (k, o) in out.iter_mut().enumerate() {
                    *o = self.at(addr + k as u32).unwrap_or(0xff);
                }
            }
            0x02 if wel => {
                // Page program wraps within the 256-byte page.
                for (k, &b) in data.iter().enumerate() {
                    let off = addr & !0xff | (addr + k as u32) & 0xff;
                    self.program(off, b);
                }
                self.status &= !2;
            }
            0x20 | 0x52 | 0xd8 | 0xc7 | 0x60 if wel => {
                let len = match op {
                    0x20 => 0x1000,
                    0x52 => 0x8000,
                    0xd8 => 0x1_0000,
                    _ => FLASH_SIZE,
                };
                self.erase(addr, len);
                self.status &= !2;
            }
            // Unique ID: a fixed, assumed value.
            0x4b => {
                for (k, o) in out.iter_mut().enumerate() {
                    *o = 0x10 + k as u8;
                }
            }
            _ => {}
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(f: &mut SpiFlash, op: u32, addr: Option<u32>, mosi: &[u32], miso_bits: u32) {
        f.write(
            0x1c,
            1 << 31
                | u32::from(addr.is_some()) << 30
                | u32::from(!mosi.is_empty()) << 27
                | u32::from(miso_bits > 0) << 28,
        );
        f.write(0x24, 7 << 28 | op);
        f.write(0x20, 23 << 26);
        f.write(0x04, addr.unwrap_or(0) << 8);
        for (k, &w) in mosi.iter().enumerate() {
            f.write(0x80 + 4 * k as u32, w);
        }
        f.write(0x28, (32 * mosi.len() as u32).max(1) - 1);
        f.write(0x2c, miso_bits.max(1) - 1);
        f.write(0, 1 << 18);
    }

    #[test]
    fn id_program_read_and_erase() {
        let mut f = SpiFlash::new(&[0x55; 16]);
        user(&mut f, 0x9f, None, &[], 24);
        assert_eq!(f.read(0x80) & 0xff_ffff, 0x16_40ef);
        assert_eq!(f.read(0), 0);
        // Without WREN a program does nothing.
        user(&mut f, 0x02, Some(0x100), &[0x1234_5678], 0);
        assert_eq!(f.at(0x100), Some(0xff));
        user(&mut f, 0x06, None, &[], 8);
        user(&mut f, 0x05, None, &[], 8);
        assert_eq!(f.read(0x80) & 0xff, 2);
        user(&mut f, 0x02, Some(0x100), &[0x1234_5678], 0);
        user(&mut f, 0x03, Some(0x100), &[], 32);
        assert_eq!(f.read(0x80), 0x1234_5678);
        // Native SE erases the 4 KB sector, after WREN.
        f.write(0, 1 << 30);
        f.write(0x04, 0x10);
        f.write(0, 1 << 24);
        assert_eq!((f.at(0), f.at(0x100)), (Some(0xff), Some(0xff)));
        // Native READ: address in bits 0–23, length in 24–31.
        f.write(0x04, 4 << 24 | 0x20);
        f.write(0, 1 << 31);
        assert_eq!(f.read(0x80), u32::MAX);
    }
}
