//! Reset and clock control: the clock tree (HSI, HSE, PLL, AHB/APB
//! prescalers) and the peripheral clock enables (RM0008 §7.3 for the F1,
//! RM0368 §6.3 for the F401, RM0390 §6.3 for the F446, PY32F002A reference manual §8.5 for the
//! PY32, which has no PLL and one APB bus, CH32V003 reference manual V1.9 §3.4
//! for the CH32V003: the F1's registers with its own dividers). Oscillators and the PLL are
//! ready as soon as they are switched on.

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
    pub regs: [u32; 38],
    /// HSE crystal frequency of the board (Hz).
    pub hse: f64,
}

/// HCLK prescaler of an HPRE field.
fn ahb_prescaler(v: u32) -> u32 {
    if v & 8 == 0 {
        1
    } else {
        [2, 4, 8, 16, 64, 128, 256, 512][(v & 7) as usize]
    }
}

/// HCLK prescaler of the CH32V003's HPRE field: 1 to 8, then powers of 2.
fn ch32_hpre(v: u32) -> u32 {
    if v & 8 == 0 {
        (v & 7) + 1
    } else {
        2 << (v & 7)
    }
}

/// APB prescaler of a PPRE field.
fn apb_prescaler(v: u32) -> u32 {
    if v & 4 == 0 {
        1
    } else {
        2 << (v & 3)
    }
}

impl Rcc {
    pub fn new(family: Family, hse: f64) -> Self {
        let mut r = [0; 38];
        r[0] = 0x83;
        match family {
            Family::F1 => {
                r[5] = 0x14;
                r[9] = 0x0c00_0000;
            }
            Family::Ch32 => {
                // HCLK is HSI / 3 after reset.
                r[1] = 0x20;
                r[5] = 0x4;
                r[9] = 0x0c00_0000;
            }
            Family::F4 => {
                r[1] = 0x2400_3010;
                r[0x74 / 4] = 0x0e00_0000;
            }
            Family::Py32 => {
                // HSION; ICSCR as the factory 8 MHz trim leaves it (HSI_FS
                // 001); ECSCR; CSR power-on reset flag.
                r[0] = 0x0100;
                r[1] = 0x00ff_30ff;
                r[4] = 0x0001_0000;
                r[0x60 / 4] = 0x0800_0000;
            }
        }
        Self {
            family,
            regs: r,
            hse,
        }
    }

    fn hsi(&self) -> f64 {
        match self.family {
            Family::F1 => 8e6,
            Family::F4 => 16e6,
            Family::Ch32 => 24e6,
            // ICSCR.HSI_FS picks the frequency.
            Family::Py32 => match self.regs[1] >> 13 & 7 {
                0 => 4e6,
                2 => 16e6,
                3 => 22.12e6,
                4 => 24e6,
                _ => 8e6,
            },
        }
    }

    /// PY32 SYSCLK: HSISYS (HSI / HSIDIV), HSE or LSI.
    fn py32_sysclk(&self) -> f64 {
        let (cr, cfgr) = (self.regs[0], self.regs[2]);
        match cfgr & 7 {
            1 if cr & 1 << 16 != 0 => self.hse,
            3 if self.regs[0x60 / 4] & 1 != 0 => 32_768.0,
            _ => self.hsi() / f64::from(1u32 << (cr >> 11 & 7)),
        }
    }

    /// The clocks the registers select.
    pub fn clocks(&self) -> Clocks {
        let (cr, cfgr) = (self.regs[0], self.cfgr());
        if self.family == Family::Py32 {
            let p = apb_prescaler(cfgr >> 12 & 7);
            return Clocks {
                hclk: self.py32_sysclk() / f64::from(ahb_prescaler(cfgr >> 8 & 15)),
                ppre1: p,
                ppre2: p,
            };
        }
        if self.family == Family::Ch32 {
            // The PLL doubles HSI or HSE; timers and peripherals run at HCLK.
            let input = if cfgr & 1 << 16 != 0 {
                self.hse
            } else {
                self.hsi()
            };
            let sys = match cfgr & 3 {
                1 if cr & 1 << 16 != 0 => self.hse,
                2 if cr & 1 << 24 != 0 => 2.0 * input,
                _ => self.hsi(),
            };
            return Clocks {
                hclk: sys / f64::from(ch32_hpre(cfgr >> 4 & 15)),
                ppre1: 1,
                ppre2: 1,
            };
        }
        // The PLL's outputs P and, on the F446, R.
        let (pll, pll_r) = match self.family {
            Family::F1 => {
                let input = if cfgr & 1 << 16 == 0 {
                    self.hsi() / 2.0
                } else if cfgr & 1 << 17 != 0 {
                    self.hse / 2.0
                } else {
                    self.hse
                };
                let mul = (cfgr >> 18 & 15) + 2;
                (input * f64::from(mul.min(16)), 0.0)
            }
            Family::F4 => {
                let c = self.regs[1];
                let input = if c & 1 << 22 != 0 {
                    self.hse
                } else {
                    self.hsi()
                };
                let m = f64::from((c & 63).max(2));
                let n = f64::from(c >> 6 & 0x1ff);
                let p = f64::from(2 * ((c >> 16 & 3) + 1));
                let r = f64::from((c >> 28 & 7).max(2));
                let vco = input / m * n;
                (vco / p, vco / r)
            }
            Family::Py32 | Family::Ch32 => unreachable!("handled above"),
        };
        let sys = match cfgr & 3 {
            1 if cr & 1 << 16 != 0 => self.hse,
            2 if cr & 1 << 24 != 0 => pll,
            3 if self.family == Family::F4 && cr & 1 << 24 != 0 => pll_r,
            _ => self.hsi(),
        };
        let (p1, p2) = match self.family {
            Family::F1 => (cfgr >> 8 & 7, cfgr >> 11 & 7),
            _ => (cfgr >> 10 & 7, cfgr >> 13 & 7),
        };
        Clocks {
            hclk: sys / f64::from(ahb_prescaler(cfgr >> 4 & 15)),
            ppre1: apb_prescaler(p1),
            ppre2: apb_prescaler(p2),
        }
    }

    fn cfgr(&self) -> u32 {
        match self.family {
            Family::F1 | Family::Ch32 => self.regs[1],
            Family::F4 | Family::Py32 => self.regs[2],
        }
    }

    /// PY32 HSI frequency (Hz), a possible ADC clock.
    pub fn hsi_hz(&self) -> f64 {
        self.hsi()
    }

    /// F1 ADC prescaler (PCLK2 / ADCCLK).
    pub fn adcpre(&self) -> u32 {
        2 * ((self.regs[1] >> 14 & 3) + 1)
    }

    /// CH32V003 ADC prescaler (HCLK / ADCCLK), CFGR0 bits 15:11 in this
    /// order (assumed: the manual's text puts bits 13:11 first, which would
    /// not agree with the F1's ADCPRE in bits 15:14).
    pub fn ch32_adcpre(&self) -> u32 {
        let v = self.regs[1] >> 11 & 31;
        let base = 2 * ((v >> 3) + 1);
        if v & 4 == 0 {
            base
        } else {
            base << ((v & 3) + 1)
        }
    }

    pub fn read(&self, off: u32) -> u32 {
        let k = (off / 4) as usize;
        let v = *self.regs.get(k).unwrap_or(&0);
        match (k, self.family) {
            // PY32: HSIRDY and HSERDY follow the enables, SWS follows SW,
            // LSIRDY follows LSION.
            (0, Family::Py32) => {
                v & !(1 << 10 | 1 << 17) | (v >> 8 & 1) << 10 | (v >> 16 & 1) << 17
            }
            (2, Family::Py32) => v & !0x38 | (v & 7) << 3,
            (24, Family::Py32) => v & !2 | (v & 1) << 1,
            (_, Family::Py32) => v,
            // Ready flags follow the enables.
            (0, _) => {
                v & !(1 << 1 | 1 << 17 | 1 << 25 | 1 << 27 | 1 << 29)
                    | (v & 1) << 1
                    | (v >> 16 & 1) << 17
                    | (v >> 24 & 1) << 25
                    | (v >> 26 & 1) << 27
                    | (v >> 28 & 1) << 29
            }
            // SWS follows SW.
            (1, Family::F1 | Family::Ch32) | (2, Family::F4) => v & !0xc | (v & 3) << 2,
            // LSE / LSI ready.
            (8, Family::F1) | (28, Family::F4) => v & !2 | (v & 1) << 1,
            (9, Family::F1 | Family::Ch32) | (29, Family::F4) => v & !2 | (v & 1) << 1,
            _ => v,
        }
    }

    /// Write a register; true if the clock tree changed.
    pub fn write(&mut self, off: u32, v: u32) -> bool {
        let k = (off / 4) as usize;
        let before = self.clocks();
        if let Some(r) = self.regs.get_mut(k) {
            *r = match k {
                // Reset flags: RMVF clears them.
                24 if self.family == Family::Py32 && v & 1 << 23 != 0 => v & 0x007f_ffff,
                9 | 29 if self.family != Family::Py32 && v & 1 << 24 != 0 => v & 0x00ff_ffff,
                _ => v,
            };
        }
        self.clocks() != before
    }

    /// Whether a peripheral's clock is enabled: `reg` is the enable
    /// register's offset and `bit` its bit.
    pub fn enabled(&self, reg: u32, bit: u32) -> bool {
        self.regs[(reg / 4) as usize] >> bit & 1 != 0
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
    fn py32_hsi_24_mhz() {
        let mut rcc = Rcc::new(Family::Py32, 8e6);
        assert_eq!(rcc.clocks().hclk, 8e6);
        assert_eq!(rcc.read(0) >> 10 & 1, 1);
        // HSI_FS 24 MHz, then HSIDIV /2 and APB /2.
        rcc.write(4, 4 << 13 | 0x123);
        assert_eq!(rcc.clocks().hclk, 24e6);
        rcc.write(0, 1 << 8 | 1 << 11);
        rcc.write(8, 4 << 12);
        let c = rcc.clocks();
        assert_eq!((c.hclk, c.ppre1, c.timer_div(true)), (12e6, 2, 1));
        assert_eq!(rcc.read(8) >> 3 & 7, 0);
    }

    #[test]
    fn ch32v003_48_mhz() {
        let mut rcc = Rcc::new(Family::Ch32, 24e6);
        assert_eq!(rcc.clocks().hclk, 8e6);
        // PLL from HSI, no prescaler.
        rcc.write(0, 1 | 1 << 24);
        rcc.write(4, 2);
        assert_eq!(rcc.clocks().hclk, 48e6);
        assert_eq!((rcc.read(0) >> 25 & 1, rcc.read(4) >> 2 & 3), (1, 2));
        // HPRE 1001: / 4. ADCPRE by the register's table.
        rcc.write(4, 2 | 9 << 4);
        assert_eq!(rcc.clocks().hclk, 12e6);
        for (v, d) in [
            (0, 2),
            (0b11000, 8),
            (0b00100, 4),
            (0b10101, 24),
            (0b11111, 128),
        ] {
            rcc.write(4, v << 11);
            assert_eq!(rcc.ch32_adcpre(), d, "{v:05b}");
        }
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

    #[test]
    fn nucleo_f446_180_mhz() {
        let mut rcc = Rcc::new(Family::F4, 8e6);
        // PLLM 4, PLLN 180, PLLP 2 and PLLR 3, HSE.
        rcc.write(4, 3 << 28 | 1 << 22 | 180 << 6 | 4);
        rcc.write(0, 1 << 24 | 1 << 16 | 1);
        rcc.write(8, 5 << 10 | 4 << 13 | 2);
        let c = rcc.clocks();
        assert_eq!((c.hclk, c.ppre1, c.ppre2), (180e6, 4, 2));
        rcc.write(8, 3);
        assert_eq!((rcc.clocks().hclk, rcc.read(8) >> 2 & 3), (120e6, 3));
    }
}
