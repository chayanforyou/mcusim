//! The programmable counter array: capture, compare, high-speed output and
//! PWM on three modules.

use crate::chip::Stc8;
use crate::pins::{P31, P32, P33, P54, P55};
use crate::regs::*;

pub(crate) const MODULES: usize = 3;

// CCAPMn bits.
const ECCF: u8 = 0x01;
const PWM: u8 = 0x02;
const TOG: u8 = 0x04;
const MAT: u8 = 0x08;
const CAPN: u8 = 0x10;
const CAPP: u8 = 0x20;
const ECOM: u8 = 0x40;

#[derive(Clone, Debug, Default)]
pub(crate) struct Pca {
    prescaler: u8,
    output: [bool; MODULES],
}

/// Register of module `n` in a block that starts at `first`.
fn module_reg(first: u8, n: usize) -> u8 {
    first + n as u8
}

impl Stc8 {
    pub(crate) fn pca_pin(&self, n: usize) -> usize {
        let select = self.sfr(P_SW1) >> 4 & 3;
        match n {
            0 if select == 1 => P31,
            0 => P32,
            1 => P33,
            _ if select == 2 => P55,
            _ => P54,
        }
    }

    /// Levels the modules drive (`None`: the module leaves its pin alone).
    pub(crate) fn pca_outputs(&self) -> [Option<bool>; MODULES] {
        std::array::from_fn(|n| {
            (self.sfr(module_reg(CCAPM0, n)) & (PWM | TOG) != 0).then_some(self.pca.output[n])
        })
    }

    /// Writes to CCAPMn, CCAPnL, PCA_PWMn and CCAPnH. The low compare byte
    /// stops the comparator until the high one is written.
    pub(crate) fn write_pca(&mut self, a: u8, v: u8) {
        self.put(a, v);
        let n = usize::from(a & 0x0F).saturating_sub(0x0A);
        match a {
            0xEA..=0xEC => self.lower(module_reg(CCAPM0, n), ECOM),
            0xFA..=0xFC => self.raise(module_reg(CCAPM0, n), ECOM),
            0xDA..=0xDC => self.refresh(),
            _ => {}
        }
    }

    pub(crate) fn pca_request(&self) -> bool {
        if self.sfr(IE) & 0x80 == 0 {
            return false;
        }
        let ccon = self.sfr(CCON);
        ccon & 0x80 != 0 && self.sfr(CMOD) & 1 != 0
            || (0..MODULES)
                .any(|n| ccon >> n & 1 == 1 && self.sfr(module_reg(CCAPM0, n)) & ECCF != 0)
    }

    fn pca_runs(&self) -> bool {
        self.sfr(CCON) & 0x40 != 0 && !(self.idle() && self.sfr(CMOD) & 0x80 != 0)
    }

    /// Clocks per count, if the counter runs from the system clock.
    fn pca_clocks(&self) -> Option<u32> {
        let every = [12, 2, 0, 0, 1, 4, 6, 8][usize::from(self.sfr(CMOD) >> 1 & 7)];
        (every > 0 && self.pca_runs()).then_some(every)
    }

    /// (count, prescaler) after `n` clocks in which nothing matches.
    fn pca_after(&self, n: u32) -> (u16, u8) {
        let (count, prescaler) = (self.pca_count(), self.pca.prescaler);
        match self.pca_clocks() {
            Some(every) if n > 0 => {
                let clocks = u32::from(prescaler) + n;
                (
                    count.wrapping_add((clocks / every) as u16),
                    (clocks % every) as u8,
                )
            }
            _ => (count, prescaler),
        }
    }

    pub(crate) fn read_pca_count(&self, a: u8) -> u8 {
        self.pca_after(self.lag).0.to_be_bytes()[usize::from(a == CL)]
    }

    pub(crate) fn skip_pca(&mut self, n: u32) {
        let (count, prescaler) = self.pca_after(n);
        let [h, l] = count.to_be_bytes();
        self.put(CH, h);
        self.put(CL, l);
        self.pca.prescaler = prescaler;
    }

    /// Clocks to the next count that a module or the overflow flag needs.
    pub(crate) fn pca_due(&self) -> u32 {
        let Some(every) = self.pca_clocks() else {
            return u32::MAX;
        };
        let count = self.pca_count();
        let mut counts = 0x10000 - u32::from(count);
        for n in 0..MODULES {
            let mode = self.sfr(module_reg(CCAPM0, n));
            if mode & ECOM == 0 {
                continue;
            }
            let next = if mode & PWM != 0 {
                let (bits, compare) = self.pwm_compare(n);
                let c = count & ((1 << bits) - 1);
                if self.pca.output[n] != (c >= compare) {
                    1
                } else if c < compare {
                    (u32::from(compare)).min(1 << bits) - u32::from(c)
                } else {
                    (1 << bits) - u32::from(c)
                }
            } else {
                let at = self.pca_match(n).wrapping_sub(count);
                if at == 0 {
                    0x10000
                } else {
                    at.into()
                }
            };
            counts = counts.min(next);
        }
        counts * every - u32::from(self.pca.prescaler)
    }

    /// The compare value of module `n` outside PWM.
    fn pca_match(&self, n: usize) -> u16 {
        u16::from_be_bytes([module_reg(CCAP0H, n), module_reg(CCAP0L, n)].map(|a| self.sfr(a)))
    }

    /// Bits and compare value of PWM module `n`. The extra top bit EPCnL
    /// lets the output stay low all along.
    fn pwm_compare(&self, n: usize) -> (u32, u16) {
        let v = u16::from(self.sfr(module_reg(PCA_PWM0, n)));
        let bits = [8, 7, 6, 10][usize::from(v >> 6)];
        let compare = u16::from(self.sfr(module_reg(CCAP0L, n))) & ((1 << bits.min(8)) - 1)
            | if bits == 10 { (v >> 2 & 3) << 8 } else { 0 }
            | (v & 1) << bits;
        (bits, compare)
    }

    #[inline]
    pub(crate) fn tick_pca(&mut self) {
        let Some(every) = self.pca_clocks() else {
            return;
        };
        self.pca.prescaler += 1;
        if u32::from(self.pca.prescaler) >= every {
            self.pca.prescaler = 0;
            self.count_pca();
        }
    }

    pub(crate) fn pca_timer0(&mut self) {
        if self.pca_runs() && self.sfr(CMOD) >> 1 & 7 == 2 {
            self.count_pca();
        }
    }

    fn pca_count(&self) -> u16 {
        u16::from_be_bytes([self.sfr(CH), self.sfr(CL)])
    }

    fn count_pca(&mut self) {
        let count = self.pca_count().wrapping_add(1);
        let [h, l] = count.to_be_bytes();
        self.put(CH, h);
        self.put(CL, l);
        if count == 0 {
            self.raise(CCON, 0x80);
        }
        let mut changed = false;
        for n in 0..MODULES {
            let mode = self.sfr(module_reg(CCAPM0, n));
            if mode & ECOM == 0 {
                continue;
            }
            let was = self.pca.output[n];
            if mode & PWM != 0 {
                let level = self.pwm_level(n, count);
                self.pca.output[n] = level;
                // PWM with an interrupt on its own edges.
                if level != was && mode & if level { CAPP } else { CAPN } != 0 {
                    self.raise(CCON, 1 << n);
                }
            } else if count == self.pca_match(n) {
                if mode & MAT != 0 {
                    self.raise(CCON, 1 << n);
                }
                self.pca.output[n] ^= mode & TOG != 0;
            }
            changed |= self.pca.output[n] != was;
        }
        if changed {
            self.refresh();
        }
    }

    /// PWM: low while the counter is below the compare value, which is
    /// reloaded from its high registers when the counter wraps.
    fn pwm_level(&mut self, n: usize, count: u16) -> bool {
        let (bits, _) = self.pwm_compare(n);
        let count = count & ((1 << bits) - 1);
        if count == 0 {
            self.put(module_reg(CCAP0L, n), self.sfr(module_reg(CCAP0H, n)));
            // XCCAPnH → XCCAPnL, EPCnH → EPCnL.
            let pwm = module_reg(PCA_PWM0, n);
            let v = self.sfr(pwm);
            self.put(pwm, v & 0xF2 | v >> 2 & 0x0C | v >> 1 & 1);
        }
        count >= self.pwm_compare(n).1
    }

    /// Capture on the module pins; count ECI (falling edges, assumed).
    pub(crate) fn pca_edge(&mut self, pin: usize, rising: bool) {
        for n in 0..MODULES {
            let mode = self.sfr(module_reg(CCAPM0, n));
            let edge = if rising { CAPP } else { CAPN };
            if mode & edge != 0 && mode & (PWM | ECOM) == 0 && self.pca_pin(n) == pin {
                let [h, l] = self.pca_count().to_be_bytes();
                self.put(module_reg(CCAP0H, n), h);
                self.put(module_reg(CCAP0L, n), l);
                self.raise(CCON, 1 << n);
            }
        }
        let eci = if self.sfr(P_SW1) >> 4 & 3 == 2 {
            P31
        } else {
            P55
        };
        if !rising && pin == eci && self.pca_runs() && self.sfr(CMOD) >> 1 & 7 == 3 {
            self.count_pca();
        }
    }
}
