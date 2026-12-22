//! SPI master (RM0008 §25, RM0368 §20): 8- and 16-bit frames, both clock
//! polarities and phases, MSB or LSB first, at PCLK / 2^(BR+1). Slave mode,
//! CRC, I2S and DMA are not modelled.

const RXNE: u32 = 1;
const TXE: u32 = 1 << 1;
const OVR: u32 = 1 << 6;
const BSY: u32 = 1 << 7;

/// One frame being shifted.
#[derive(Debug, Clone, Copy)]
struct Shift {
    out: u32,
    input: u32,
    bits: u32,
    /// Clock edges done so far (2 per bit).
    edge: u32,
    next_at: u64,
    half: u64,
}

/// An SPI port.
#[derive(Debug, Clone)]
pub struct Spi {
    /// Its number.
    pub number: u8,
    /// On the APB2 clock.
    pub apb2: bool,
    cr1: u32,
    cr2: u32,
    sr: u32,
    rdr: u32,
    other: [u32; 5],
    tdr: Option<u32>,
    /// DR was read while OVR was set: the next SR read clears OVR.
    ovr_dr_read: bool,
    shift: Option<Shift>,
    /// Level of SCK.
    pub sck: bool,
    /// Level of MOSI.
    pub mosi: bool,
}

impl Spi {
    /// Port number `n` after reset; `apb2`: on the APB2 clock.
    pub fn new(number: u8, apb2: bool) -> Self {
        Self {
            number,
            apb2,
            cr1: 0,
            cr2: 0,
            sr: TXE,
            rdr: 0,
            other: [7, 0, 0, 0, 2],
            tdr: None,
            ovr_dr_read: false,
            shift: None,
            sck: false,
            mosi: false,
        }
    }

    fn enabled_master(&self) -> bool {
        self.cr1 & (1 << 6 | 1 << 2) == 1 << 6 | 1 << 2
    }

    fn cpol(&self) -> bool {
        self.cr1 & 2 != 0
    }

    fn cpha(&self) -> bool {
        self.cr1 & 1 != 0
    }

    /// Whether SCK, MOSI and NSS are driven.
    pub fn drives(&self) -> bool {
        self.enabled_master()
    }

    /// NSS output: low while enabled with SSOE set.
    pub fn nss(&self) -> Option<bool> {
        (self.enabled_master() && self.cr2 & 4 != 0).then_some(false)
    }

    /// Whether an interrupt is requested.
    pub fn irq(&self) -> bool {
        self.cr2 & 1 << 7 != 0 && self.sr & TXE != 0
            || self.cr2 & 1 << 6 != 0 && self.sr & RXNE != 0
            || self.cr2 & 1 << 5 != 0 && self.sr & OVR != 0
    }

    /// Cycle of the next event (`u64::MAX`: none).
    pub fn next_event(&self) -> u64 {
        self.shift.map_or(u64::MAX, |s| s.next_at)
    }

    fn bit_out(&self, s: &Shift) -> bool {
        let k = s.edge / 2;
        let idx = if self.cr1 & 1 << 7 != 0 {
            k
        } else {
            s.bits - 1 - k
        };
        s.out >> idx & 1 != 0
    }

    fn load(&mut self, now: u64, pclk_div: u64) {
        if !self.enabled_master() || self.shift.is_some() {
            return;
        }
        let Some(out) = self.tdr.take() else {
            return;
        };
        self.sr |= TXE | BSY;
        let half = pclk_div << (self.cr1 >> 3 & 7);
        let mut s = Shift {
            out,
            input: 0,
            bits: if self.cr1 & 1 << 11 != 0 { 16 } else { 8 },
            edge: 0,
            next_at: now + half,
            half,
        };
        if self.cpha() {
            // The first edge comes at once and shifts the first bit out.
            s.next_at = now;
        } else {
            self.mosi = self.bit_out(&s);
        }
        self.shift = Some(s);
    }

    /// Handle the edge due at `now`; `miso` is the MISO level. True if SCK
    /// or MOSI changed.
    pub fn service(&mut self, now: u64, pclk_div: u64, miso: bool) -> bool {
        let Some(mut s) = self.shift else {
            return false;
        };
        if s.next_at > now {
            return false;
        }
        let before = (self.sck, self.mosi);
        let leading = s.edge % 2 == 0;
        self.sck = if leading { !self.cpol() } else { self.cpol() };
        // Sample on the first edge of a bit with CPHA 0, on the second with
        // CPHA 1; shift out on the other.
        let sample = leading != self.cpha();
        if sample {
            let k = s.edge / 2;
            let idx = if self.cr1 & 1 << 7 != 0 {
                k
            } else {
                s.bits - 1 - k
            };
            s.input |= u32::from(miso) << idx;
        } else if self.cpha() {
            self.mosi = self.bit_out(&s);
        }
        s.edge += 1;
        if !leading && !self.cpha() && s.edge < 2 * s.bits {
            self.mosi = self.bit_out(&s);
        }
        if s.edge == 2 * s.bits {
            // With CPHA 1 the frame ends half a period after the last edge.
            let end = if self.cpha() {
                s.next_at + s.half
            } else {
                s.next_at
            };
            self.shift = None;
            if self.sr & RXNE != 0 {
                // Overrun: the new frame is lost, DR keeps the old one.
                self.sr |= OVR;
                self.ovr_dr_read = false;
            } else {
                self.rdr = s.input;
                self.sr |= RXNE;
            }
            if self.tdr.is_none() {
                self.sr &= !BSY;
            }
            self.load(end, pclk_div);
        } else {
            s.next_at += s.half;
            self.shift = Some(s);
        }
        (self.sck, self.mosi) != before
    }

    /// The register at offset `off`, with the side effects of reading it.
    pub fn read(&mut self, off: u32) -> u32 {
        match off {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => {
                let sr = self.sr;
                // OVR clears by a DR read followed by an SR read.
                if self.ovr_dr_read {
                    self.ovr_dr_read = false;
                    self.sr &= !OVR;
                }
                sr
            }
            0x0c => {
                self.ovr_dr_read = self.sr & OVR != 0;
                self.sr &= !RXNE;
                self.rdr
            }
            0x10..=0x20 => self.other[((off - 0x10) / 4) as usize],
            _ => 0,
        }
    }

    /// Write a register; true if SCK or MOSI may have changed.
    pub fn write(&mut self, off: u32, v: u32, now: u64, pclk_div: u64) -> bool {
        let before = (self.sck, self.mosi, self.drives(), self.nss());
        match off {
            0x00 => {
                self.cr1 = v & 0xffff;
                if !self.enabled_master() {
                    self.shift = None;
                    self.sr &= !BSY;
                } else if self.shift.is_none() {
                    self.sck = self.cpol();
                }
                self.load(now, pclk_div);
            }
            0x04 => self.cr2 = v,
            0x08 => {
                // CRCERR clears by writing 0.
                if v & 0x10 == 0 {
                    self.sr &= !0x10;
                }
            }
            0x0c => {
                let mask = if self.cr1 & 1 << 11 != 0 {
                    0xffff
                } else {
                    0xff
                };
                self.tdr = Some(v & mask);
                self.sr &= !TXE;
                self.load(now, pclk_div);
            }
            0x10..=0x20 => self.other[((off - 0x10) / 4) as usize] = v,
            _ => {}
        }
        (self.sck, self.mosi, self.drives(), self.nss()) != before
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_0_shifts_msb_first() {
        let mut s = Spi::new(1, true);
        // Master, BR 0 (PCLK/2), SPE.
        s.write(0, 1 << 2 | 1 << 6 | 1 << 9 | 1 << 8, 0, 1);
        s.write(0x0c, 0xa5, 10, 1);
        assert!(s.mosi);
        let mut sck_rises = Vec::new();
        let mut mosi = Vec::new();
        let echo = 0x3cu32;
        let mut bit = 0;
        while s.next_event() != u64::MAX {
            let at = s.next_event();
            let rising = !s.sck;
            if rising {
                mosi.push(s.mosi);
            }
            s.service(at, 1, echo >> (7 - bit.min(7)) & 1 != 0);
            if rising {
                sck_rises.push(at);
                bit += 1;
            }
        }
        assert_eq!(sck_rises, vec![11, 13, 15, 17, 19, 21, 23, 25]);
        let sent = mosi.iter().fold(0, |v, b| v << 1 | u32::from(*b));
        assert_eq!(sent, 0xa5);
        assert_eq!(s.read(0x0c), 0x3c);
        assert_eq!(s.read(8) & BSY, 0);
    }

    #[test]
    fn overrun_clears_by_reading_dr_then_sr() {
        let mut s = Spi::new(1, true);
        s.write(0, 1 << 2 | 1 << 6 | 1 << 9 | 1 << 8, 0, 1);
        s.write(4, 1 << 5, 0, 1); // ERRIE
        let frame = |s: &mut Spi, v: u32, miso: bool| {
            s.write(0x0c, v, 0, 1);
            while s.next_event() != u64::MAX {
                s.service(s.next_event(), 1, miso);
            }
        };
        // Transmit-only: the second frame overruns; DR keeps the first byte.
        frame(&mut s, 1, true);
        frame(&mut s, 2, false);
        assert_ne!(s.read(8) & OVR, 0);
        assert!(s.irq());
        // SR alone does not clear it.
        assert_ne!(s.read(8) & OVR, 0);
        assert_eq!(s.read(0x0c), 0xff);
        assert_ne!(s.read(8) & OVR, 0, "the SR read still shows OVR");
        assert_eq!(s.read(8) & (OVR | RXNE), 0);
        assert!(!s.irq());
        // The next frame is received normally.
        frame(&mut s, 3, false);
        assert_eq!(s.read(8) & (OVR | RXNE), RXNE);
        assert_eq!(s.read(0x0c), 0);
    }
}
