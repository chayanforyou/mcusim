//! MDU16: 32-bit shifts and normalisation, 16-bit multiply and divide.

const ARCON: usize = 6;
const OPCON: usize = 7;
const MDOV: u8 = 0x40;

#[derive(Clone, Debug, Default)]
pub(crate) struct Mdu {
    /// MD3, MD2, MD1, MD0, MD5, MD4, ARCON, OPCON at FCF0h–FCF7h.
    regs: [u8; 8],
    /// Clocks left in the operation.
    left: u8,
}

impl Mdu {
    pub fn read(&self, a: u8) -> u8 {
        self.regs[usize::from(a & 7)]
    }

    pub fn write(&mut self, a: u8, v: u8) {
        let a = usize::from(a & 7);
        self.regs[a] = v;
        if a == OPCON {
            if v & 2 != 0 {
                *self = Self::default();
            } else if v & 1 != 0 {
                self.left = self.clocks();
            }
        }
    }

    /// Clocks an operation takes. A shift takes 3–18, normalisation 3–20,
    /// by the bits moved (two per clock, assumed).
    fn clocks(&self) -> u8 {
        let by = self.regs[ARCON] & 0x1F;
        match self.regs[ARCON] >> 5 {
            1 | 2 => 3 + by / 2,
            3 => 3 + (self.long().leading_zeros() as u8).min(31) / 2,
            4 => 10,
            5 => 9,
            6 => 17,
            _ => 1,
        }
    }

    fn long(&self) -> u32 {
        u32::from_be_bytes([self.regs[0], self.regs[1], self.regs[2], self.regs[3]])
    }

    fn set_long(&mut self, v: u32) {
        self.regs[..4].copy_from_slice(&v.to_be_bytes());
    }

    fn word(&self) -> u32 {
        u32::from(u16::from_be_bytes([self.regs[4], self.regs[5]]))
    }

    pub fn skip(&mut self, n: u32) {
        self.left = self.left.saturating_sub(n as u8);
    }

    /// Clocks to the end of the operation.
    pub fn due(&self) -> u32 {
        match self.left {
            0 => u32::MAX,
            n => n.into(),
        }
    }

    #[inline]
    pub fn tick(&mut self) {
        if self.left > 0 {
            self.left -= 1;
            if self.left == 0 {
                self.finish();
            }
        }
    }

    fn finish(&mut self) {
        self.regs[OPCON] &= !(1 | MDOV);
        let (v, by, w) = (self.long(), u32::from(self.regs[ARCON] & 0x1F), self.word());
        match self.regs[ARCON] >> 5 {
            1 => self.set_long(v >> by),
            2 => self.set_long(v << by),
            3 => {
                let by = v.leading_zeros().min(31);
                self.set_long(v << by);
                self.regs[ARCON] = 3 << 5 | by as u8;
            }
            4 => {
                let r = (v & 0xFFFF) * w;
                self.set_long(r);
                // Overflow: the product does not fit in 16 bits (assumed).
                if r > 0xFFFF {
                    self.regs[OPCON] |= MDOV;
                }
            }
            mode @ (5 | 6) => {
                let n = if mode == 5 { v & 0xFFFF } else { v };
                match n.checked_div(w) {
                    Some(q) => {
                        let kept = if mode == 5 { v & 0xFFFF_0000 } else { 0 };
                        self.set_long(kept | q);
                        self.regs[4..6].copy_from_slice(&((n % w) as u16).to_be_bytes());
                    }
                    // Division by zero: only the flag (assumed).
                    None => self.regs[OPCON] |= MDOV,
                }
            }
            _ => {}
        }
    }
}
