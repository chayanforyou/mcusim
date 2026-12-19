//! Reset and clock control: the clock tree (HSI, HSE, PLL, AHB/APB
//! prescalers) and the peripheral clock enables (RM0008 §7.3 for the F1,
//! RM0368 §6.3 for the F401). Oscillators and the PLL are ready as soon as
//! they are switched on.

use crate::chip::Family;

/// Bus clocks, from the RCC registers.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Clocks {
    /// Core and AHB clock (Hz).
    pub hclk: f64,
    /// APB1 and APB2 prescalers (HCLK / PCLK).
    pub ppre1: u32,
    pub ppre2: u32,
}

impl Clocks {
    /// HCLK cycles per tick of an APB1 (`apb2` false) or APB2 timer clock:
    /// timers run at twice PCLK when the APB prescaler is not 1.
    pub fn timer_div(&self, apb2: bool) -> u64 {
        let p = if apb2 { self.ppre2 } else { self.ppre1 };
        u64::from(if p == 1 { 1 } else { p / 2 })
    }

    /// HCLK cycles per PCLK cycle of APB1 or APB2.
    pub fn pclk_div(&self, apb2: bool) -> u64 {
        u64::from(if apb2 { self.ppre2 } else { self.ppre1 })
    }
}

/// RCC registers, as words by offset / 4.
#[derive(Debug, Clone)]
pub(crate) struct Rcc {
    family: Family,
    pub r: [u32; 36],
    /// HSE crystal frequency of the board (Hz).
    pub hse: f64,
}

/// HCLK prescaler of an HPRE field.
fn hpre(v: u32) -> u32 {
    if v & 8 == 0 {
        1
    } else {
        [2, 4, 8, 16, 64, 128, 256, 512][(v & 7) as usize]
    }
}

/// APB prescaler of a PPRE field.
fn ppre(v: u32) -> u32 {
    if v & 4 == 0 {
        1
    } else {
        2 << (v & 3)
    }
}

impl Rcc {
    pub fn new(family: Family, hse: f64) -> Self {
        let mut r = [0; 36];
        r[0] = 0x83;
        match family {
            Family::F1 => {
                r[5] = 0x14;
                r[9] = 0x0c00_0000;
            }
            Family::F4 => {
                r[1] = 0x2400_3010;
                r[0x74 / 4] = 0x0e00_0000;
            }
        }
        Self { family, r, hse }
    }

    fn hsi(&self) -> f64 {
        match self.family {
            Family::F1 => 8e6,
            Family::F4 => 16e6,
        }
    }

    /// The clocks the registers select.
    pub fn clocks(&self) -> Clocks {
        let (cr, cfgr) = (self.r[0], self.cfgr());
        let pll = match self.family {
            Family::F1 => {
                let input = if cfgr & 1 << 16 == 0 {
                    self.hsi() / 2.0
                } else if cfgr & 1 << 17 != 0 {
                    self.hse / 2.0
                } else {
                    self.hse
                };
                let mul = (cfgr >> 18 & 15) + 2;
                input * f64::from(mul.min(16))
            }
            Family::F4 => {
                let c = self.r[1];
                let input = if c & 1 << 22 != 0 {
                    self.hse
                } else {
                    self.hsi()
                };
                let m = f64::from((c & 63).max(2));
                let n = f64::from(c >> 6 & 0x1ff);
                let p = f64::from(2 * ((c >> 16 & 3) + 1));
                input / m * n / p
            }
        };
        let sys = match cfgr & 3 {
            1 if cr & 1 << 16 != 0 => self.hse,
            2 if cr & 1 << 24 != 0 => pll,
            _ => self.hsi(),
        };
        let (p1, p2) = match self.family {
            Family::F1 => (cfgr >> 8 & 7, cfgr >> 11 & 7),
            Family::F4 => (cfgr >> 10 & 7, cfgr >> 13 & 7),
        };
        Clocks {
            hclk: sys / f64::from(hpre(cfgr >> 4 & 15)),
            ppre1: ppre(p1),
            ppre2: ppre(p2),
        }
    }

    fn cfgr(&self) -> u32 {
        match self.family {
            Family::F1 => self.r[1],
            Family::F4 => self.r[2],
        }
    }

    /// F1 ADC prescaler (PCLK2 / ADCCLK).
    pub fn adcpre(&self) -> u32 {
        2 * ((self.r[1] >> 14 & 3) + 1)
    }

    pub fn read(&self, off: u32) -> u32 {
        let k = (off / 4) as usize;
        let v = *self.r.get(k).unwrap_or(&0);
        match (k, self.family) {
            // Ready flags follow the enables.
            (0, _) => {
                v & !(1 << 1 | 1 << 17 | 1 << 25 | 1 << 27)
                    | (v & 1) << 1
                    | (v >> 16 & 1) << 17
                    | (v >> 24 & 1) << 25
                    | (v >> 26 & 1) << 27
            }
            // SWS follows SW.
            (1, Family::F1) | (2, Family::F4) => v & !0xc | (v & 3) << 2,
            // LSE / LSI ready.
            (8, Family::F1) | (28, Family::F4) => v & !2 | (v & 1) << 1,
            (9, Family::F1) | (29, Family::F4) => v & !2 | (v & 1) << 1,
            _ => v,
        }
    }

    /// Write a register; true if the clock tree changed.
    pub fn write(&mut self, off: u32, v: u32) -> bool {
        let k = (off / 4) as usize;
        let before = self.clocks();
        if let Some(r) = self.r.get_mut(k) {
            *r = match k {
                // Reset flags: RMVF clears them.
                9 | 29 if v & 1 << 24 != 0 => v & 0x00ff_ffff,
                _ => v,
            };
        }
        self.clocks() != before
    }

    /// Whether a peripheral's clock is enabled: `reg` is the enable
    /// register's offset and `bit` its bit.
    pub fn enabled(&self, reg: u32, bit: u32) -> bool {
        self.r[(reg / 4) as usize] >> bit & 1 != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blue_pill_72_mhz() {
        let mut rcc = Rcc::new(Family::F1, 8e6);
        assert_eq!(rcc.clocks().hclk, 8e6);
        // HSE on, PLL = HSE x 9, APB1 /2, then switch to the PLL.
        rcc.write(0, 1 << 16 | 1);
        rcc.write(4, 7 << 18 | 1 << 16 | 4 << 8);
        rcc.write(0, 1 << 24 | 1 << 16 | 1);
        assert_eq!(rcc.read(0) >> 25 & 1, 1);
        rcc.write(4, 7 << 18 | 1 << 16 | 4 << 8 | 2);
        let c = rcc.clocks();
        assert_eq!((c.hclk, c.ppre1, c.ppre2), (72e6, 2, 1));
        assert_eq!(rcc.read(4) & 0xc, 8);
        assert_eq!((c.timer_div(false), c.timer_div(true)), (1, 1));
    }

    #[test]
    fn black_pill_84_mhz() {
        let mut rcc = Rcc::new(Family::F4, 25e6);
        assert_eq!(rcc.clocks().hclk, 16e6);
        // PLLM 25, PLLN 336, PLLP 4, HSE.
        rcc.write(4, 1 << 22 | 1 << 16 | 336 << 6 | 25);
        rcc.write(0, 1 << 24 | 1 << 16 | 1);
        rcc.write(8, 4 << 10 | 2);
        let c = rcc.clocks();
        assert_eq!((c.hclk, c.ppre1, c.ppre2), (84e6, 2, 1));
    }
}
