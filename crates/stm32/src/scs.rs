//! The System Control Space (0xE000_0000–0xE00F_FFFF): NVIC, System Control
//! Block, SysTick, the DWT cycle counter and the FPU control registers.

use crate::cpu::{Core, Cpu, BUSFAULT, MEMMANAGE, NMI, PENDSV, SVCALL, SYSTICK, USAGEFAULT};

/// Number of exception numbers modelled: 16 system + 96 IRQs.
pub(crate) const EXCEPTIONS: usize = 112;

/// SysTick (ARMv7-M B3.3). The external reference clock of STM32 parts is
/// HCLK/8.
#[derive(Debug, Clone, Default)]
pub(crate) struct SysTick {
    pub ctrl: u32,
    pub load: u32,
    pub val: u32,
    /// HCLK cycles not yet counted while on the HCLK/8 reference.
    sub: u32,
    pub calib: u32,
}

impl SysTick {
    fn divider(&self) -> u32 {
        if self.ctrl & 4 != 0 {
            1
        } else {
            8
        }
    }

    /// Advance by `cycles` HCLK cycles; true if the counter reached zero.
    pub fn advance(&mut self, cycles: u32) -> bool {
        if self.ctrl & 1 == 0 {
            return false;
        }
        let mut t = if self.ctrl & 4 != 0 {
            u64::from(cycles)
        } else {
            self.sub += cycles;
            let t = self.sub / 8;
            self.sub %= 8;
            u64::from(t)
        };
        if t == 0 {
            return false;
        }
        // Each tick: 0 reloads LOAD, otherwise count down (1 -> 0 fires).
        let load = u64::from(self.load);
        let mut val = u64::from(self.val);
        if val == 0 {
            if load == 0 {
                return false;
            }
            val = load;
            t -= 1;
        }
        let fired = t >= val;
        if fired {
            t -= val;
            let p = load + 1;
            let k = t % p;
            val = if k == 0 { 0 } else { p - k };
            self.ctrl |= 1 << 16;
        } else {
            val -= t;
        }
        self.val = val as u32;
        fired && self.ctrl & 2 != 0
    }

    /// HCLK cycles until the next interrupt, if one is coming.
    pub fn cycles_to_interrupt(&self) -> Option<u64> {
        if self.ctrl & 3 != 3 || (self.load == 0 && self.val == 0) {
            return None;
        }
        let ticks = if self.val == 0 {
            u64::from(self.load) + 1
        } else {
            u64::from(self.val)
        };
        Some((ticks * u64::from(self.divider())).saturating_sub(u64::from(self.sub)))
    }
}

/// Registers of the System Control Space.
#[derive(Debug, Clone)]
pub(crate) struct Scs {
    /// Pending, active and (IRQ) enabled bits, by exception number.
    pub pending: u128,
    pub active: u128,
    pub enabled: u128,
    /// Priority of exceptions 4.. (SHPR and NVIC_IPR), upper bits only.
    pub prio: [u8; EXCEPTIONS],
    /// Implemented priority bits mask (STM32: 4 bits).
    pub prio_mask: u8,
    pub vtor: u32,
    pub prigroup: u32,
    pub scr: u32,
    pub ccr: u32,
    pub shcsr: u32,
    pub cfsr: u32,
    pub hfsr: u32,
    pub mmfar: u32,
    pub bfar: u32,
    pub cpacr: u32,
    pub fpccr: u32,
    pub fpcar: u32,
    pub fpdscr: u32,
    pub actlr: u32,
    pub cpuid: u32,
    pub systick: SysTick,
    pub demcr: u32,
    pub dwt_ctrl: u32,
    /// CYCCNT = `cyccnt` + cycles since `cyccnt_at` while it counts.
    pub cyccnt: u32,
    pub cyccnt_at: u64,
    /// Number of IRQs the device has.
    pub irqs: u32,
    /// AIRCR.SYSRESETREQ was written.
    pub reset_request: bool,
}

impl Scs {
    /// After reset, for `core`.
    pub fn new(core: Core, irqs: u32, calib: u32) -> Self {
        let m4 = core == Core::M4F;
        Self {
            pending: 0,
            active: 0,
            enabled: 0,
            prio: [0; EXCEPTIONS],
            // Implemented priority bits: 2 on the Cortex-M0+, 4 on the STM32s.
            prio_mask: if core == Core::M0Plus { 0xc0 } else { 0xf0 },
            vtor: 0,
            prigroup: 0,
            scr: 0,
            // STKALIGN resets to 0 on the r1p1 Cortex-M3 of the STM32F1,
            // to 1 on the Cortex-M4. ARMv6-M fixes STKALIGN and
            // UNALIGN_TRP to 1: every unaligned access faults.
            ccr: match core {
                Core::M0Plus => 0x208,
                Core::M3 => 0,
                Core::M4F => 0x200,
            },
            shcsr: 0,
            cfsr: 0,
            hfsr: 0,
            mmfar: 0,
            bfar: 0,
            cpacr: 0,
            // ASPEN and LSPEN set.
            fpccr: if m4 { 0xc000_0000 } else { 0 },
            fpcar: 0,
            fpdscr: 0,
            actlr: 0,
            cpuid: match core {
                Core::M0Plus => 0x410c_c601,
                Core::M3 => 0x411f_c231,
                Core::M4F => 0x410f_c241,
            },
            systick: SysTick {
                calib,
                ..Default::default()
            },
            demcr: 0,
            dwt_ctrl: 0x4000_0000,
            cyccnt: 0,
            cyccnt_at: 0,
            irqs,
            reset_request: false,
        }
    }

    /// Priority of exception `e` (reset -3, NMI -2, HardFault -1).
    pub fn priority(&self, e: u32) -> i32 {
        match e {
            1 => -3,
            2 => -2,
            3 => -1,
            _ => i32::from(self.prio[e as usize]),
        }
    }

    /// The group (pre-emption) part of priority `p`.
    pub fn group(&self, p: i32) -> i32 {
        if p < 0 {
            p
        } else {
            p & !((2 << self.prigroup) - 1)
        }
    }

    /// Whether exception `e` may become active when pending.
    pub fn can_take(&self, e: u32) -> bool {
        match e {
            MEMMANAGE => self.shcsr & 1 << 16 != 0,
            BUSFAULT => self.shcsr & 1 << 17 != 0,
            USAGEFAULT => self.shcsr & 1 << 18 != 0,
            16.. => self.enabled >> e & 1 != 0,
            _ => true,
        }
    }

    /// Highest-priority pending exception that may be taken: (number, priority).
    pub fn highest_pending(&self) -> Option<(u32, i32)> {
        let mut best: Option<(u32, i32)> = None;
        let mut bits = self.pending;
        while bits != 0 {
            let e = bits.trailing_zeros();
            bits &= bits - 1;
            if !self.can_take(e) {
                continue;
            }
            let p = self.priority(e);
            if best.map_or(true, |b| p < b.1) {
                best = Some((e, p));
            }
        }
        best
    }

    fn cycle_counter(&self, now: u64) -> u32 {
        if self.dwt_ctrl & 1 != 0 && self.demcr & 1 << 24 != 0 {
            self.cyccnt.wrapping_add((now - self.cyccnt_at) as u32)
        } else {
            self.cyccnt
        }
    }
}

/// NVIC register word at byte `offset` of a bank (IRQ 32·offset/4 on).
fn word_at(bits: u128, offset: u32) -> u32 {
    let shift = 16 + offset * 8;
    if shift >= 128 {
        0
    } else {
        (bits >> shift) as u32
    }
}

impl Cpu {
    /// Read a System Control Space word (byte and halfword reads use it).
    pub(crate) fn scs_read(&mut self, addr: u32, size: u32) -> u32 {
        let word = self.scs_read_word(addr & !3);
        let shift = (addr & 3) * 8;
        let mask = if size == 4 {
            u32::MAX
        } else {
            (1 << (size * 8)) - 1
        };
        word >> shift & mask
    }

    fn scs_read_word(&mut self, addr: u32) -> u32 {
        let s = &mut self.scs;
        match addr {
            0xe000_1000 => s.dwt_ctrl,
            0xe000_1004 => s.cycle_counter(self.cycles),
            0xe000_e004 => (s.irqs.saturating_sub(1)) / 32,
            0xe000_e008 => s.actlr,
            0xe000_e010 => {
                let v = s.systick.ctrl;
                s.systick.ctrl &= !(1 << 16);
                v
            }
            0xe000_e014 => s.systick.load,
            0xe000_e018 => s.systick.val,
            0xe000_e01c => s.systick.calib,
            0xe000_e100..=0xe000_e11c => word_at(s.enabled, addr - 0xe000_e100),
            0xe000_e180..=0xe000_e19c => word_at(s.enabled, addr - 0xe000_e180),
            0xe000_e200..=0xe000_e21c => word_at(s.pending, addr - 0xe000_e200),
            0xe000_e280..=0xe000_e29c => word_at(s.pending, addr - 0xe000_e280),
            0xe000_e300..=0xe000_e31c => word_at(s.active, addr - 0xe000_e300),
            0xe000_e400..=0xe000_e4ec => {
                let e = (16 + addr - 0xe000_e400) as usize;
                u32::from_le_bytes([0, 1, 2, 3].map(|k| *s.prio.get(e + k).unwrap_or(&0)))
            }
            0xe000_ed00 => s.cpuid,
            0xe000_ed04 => self.icsr(),
            0xe000_ed08 => s.vtor,
            0xe000_ed0c => 0xfa05_0000 | s.prigroup << 8,
            0xe000_ed10 => s.scr,
            0xe000_ed14 => s.ccr,
            0xe000_ed18..=0xe000_ed20 => {
                let e = (4 + addr - 0xe000_ed18) as usize;
                u32::from_le_bytes([0, 1, 2, 3].map(|k| s.prio[e + k]))
            }
            0xe000_ed24 => self.shcsr(),
            0xe000_ed28 => s.cfsr,
            0xe000_ed2c => s.hfsr,
            0xe000_ed34 => s.mmfar,
            0xe000_ed38 => s.bfar,
            0xe000_ed88 => s.cpacr,
            0xe000_edfc => s.demcr,
            0xe000_ef34 => s.fpccr,
            0xe000_ef38 => s.fpcar,
            0xe000_ef3c => s.fpdscr,
            // MVFR0/1 of the FPv4-SP (single precision only).
            0xe000_ef40 if self.is_m4 => 0x1011_0021,
            0xe000_ef44 if self.is_m4 => 0x1100_0011,
            _ => 0,
        }
    }

    /// Write a System Control Space register (`size` bytes at `addr`).
    pub(crate) fn scs_write(&mut self, addr: u32, size: u32, value: u32) {
        // Byte-addressed priority registers.
        if (0xe000_e400..0xe000_e4f0).contains(&addr) || (0xe000_ed18..0xe000_ed24).contains(&addr)
        {
            let base = if addr >= 0xe000_ed18 {
                4 + addr - 0xe000_ed18
            } else {
                16 + addr - 0xe000_e400
            } as usize;
            for k in 0..size as usize {
                if let Some(p) = self.scs.prio.get_mut(base + k) {
                    *p = (value >> (8 * k)) as u8 & self.scs.prio_mask;
                }
            }
            return;
        }
        let shifted = value << ((addr & 3) * 8);
        let addr = addr & !3;
        let irq_mask = ((1u128 << self.scs.irqs) - 1) << 16;
        let irq_bits = move |a: u32, base: u32| -> u128 {
            let shift = 16 + (a - base) * 8;
            if shift >= 128 {
                0
            } else {
                (u128::from(shifted) << shift) & irq_mask
            }
        };
        match addr {
            0xe000_1000 => {
                self.scs.cyccnt = self.scs.cycle_counter(self.cycles);
                self.scs.cyccnt_at = self.cycles;
                self.scs.dwt_ctrl = self.scs.dwt_ctrl & !1 | shifted & 1;
            }
            0xe000_1004 => {
                self.scs.cyccnt = shifted;
                self.scs.cyccnt_at = self.cycles;
            }
            0xe000_e008 => self.scs.actlr = shifted & 7,
            0xe000_e010 => {
                let systick = &mut self.scs.systick;
                systick.ctrl = systick.ctrl & 1 << 16 | shifted & 7;
            }
            0xe000_e014 => self.scs.systick.load = shifted & 0x00ff_ffff,
            0xe000_e018 => {
                self.scs.systick.val = 0;
                self.scs.systick.ctrl &= !(1 << 16);
            }
            0xe000_e100..=0xe000_e11c => self.scs.enabled |= irq_bits(addr, 0xe000_e100),
            0xe000_e180..=0xe000_e19c => self.scs.enabled &= !irq_bits(addr, 0xe000_e180),
            0xe000_e200..=0xe000_e21c => self.scs.pending |= irq_bits(addr, 0xe000_e200),
            0xe000_e280..=0xe000_e29c => self.scs.pending &= !irq_bits(addr, 0xe000_e280),
            0xe000_ed04 => {
                let scs = &mut self.scs;
                if shifted & 1 << 31 != 0 {
                    scs.pending |= 1 << NMI;
                }
                if shifted & 1 << 28 != 0 {
                    scs.pending |= 1 << PENDSV;
                } else if shifted & 1 << 27 != 0 {
                    scs.pending &= !(1 << PENDSV);
                }
                if shifted & 1 << 26 != 0 {
                    scs.pending |= 1 << SYSTICK;
                } else if shifted & 1 << 25 != 0 {
                    scs.pending &= !(1 << SYSTICK);
                }
            }
            0xe000_ed08 => self.scs.vtor = shifted & 0xffff_ff80,
            0xe000_ed0c if shifted >> 16 == 0x05fa => {
                self.scs.prigroup = shifted >> 8 & 7;
                if shifted & 4 != 0 {
                    self.scs.reset_request = true;
                }
            }
            0xe000_ed10 => self.scs.scr = shifted & 0x16,
            // Read-only on ARMv6-M.
            0xe000_ed14 if self.core != Core::M0Plus => self.scs.ccr = shifted & 0x31b,
            0xe000_ed24 => {
                self.scs.shcsr = shifted & 0x7_0000;
            }
            0xe000_ed28 => self.scs.cfsr &= !shifted,
            0xe000_ed2c => self.scs.hfsr &= !shifted,
            0xe000_ed34 => self.scs.mmfar = shifted,
            0xe000_ed38 => self.scs.bfar = shifted,
            0xe000_ed88 => self.scs.cpacr = shifted & 0x00f0_0000,
            0xe000_edfc => {
                self.scs.cyccnt = self.scs.cycle_counter(self.cycles);
                self.scs.cyccnt_at = self.cycles;
                self.scs.demcr = shifted;
            }
            0xe000_ef00 => {
                let n = shifted & 0x1ff;
                if n < self.scs.irqs {
                    self.scs.pending |= 1 << (16 + n);
                }
            }
            0xe000_ef34 => self.scs.fpccr = self.scs.fpccr & 0x3fff_ffff | shifted & 0xc000_0000,
            0xe000_ef38 => self.scs.fpcar = shifted & !7,
            0xe000_ef3c => self.scs.fpdscr = shifted & 0x07c0_0000,
            _ => {}
        }
    }

    fn icsr(&self) -> u32 {
        let s = &self.scs;
        let mut v = self.ipsr;
        if let Some((e, _)) = s.highest_pending() {
            v |= e << 12;
        }
        if s.pending >> 16 != 0 {
            v |= 1 << 22;
        }
        if s.active.count_ones() <= 1 {
            v |= 1 << 11;
        }
        if s.pending >> PENDSV & 1 != 0 {
            v |= 1 << 28;
        }
        if s.pending >> SYSTICK & 1 != 0 {
            v |= 1 << 26;
        }
        if s.pending >> NMI & 1 != 0 {
            v |= 1 << 31;
        }
        v
    }

    fn shcsr(&self) -> u32 {
        let s = &self.scs;
        let a = |e: u32| (s.active >> e & 1) as u32;
        let p = |e: u32| (s.pending >> e & 1) as u32;
        s.shcsr
            | a(MEMMANAGE)
            | a(BUSFAULT) << 1
            | a(USAGEFAULT) << 3
            | a(SVCALL) << 7
            | a(12) << 8
            | a(PENDSV) << 10
            | a(SYSTICK) << 11
            | p(USAGEFAULT) << 12
            | p(MEMMANAGE) << 13
            | p(BUSFAULT) << 14
            | p(SVCALL) << 15
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn systick_counts_down_reloads_and_fires() {
        let mut st = SysTick {
            ctrl: 7,
            load: 9,
            ..Default::default()
        };
        // First tick loads 9, nine more reach zero.
        assert!(!st.advance(9));
        assert_eq!(st.val, 1);
        assert!(st.advance(1));
        assert_eq!(st.val, 0);
        // Period 10: 25 ticks from zero reach zero twice, end 5 short.
        assert!(st.advance(25));
        assert_eq!(st.val, 5);
        assert_eq!(st.cycles_to_interrupt(), Some(5));
        // HCLK/8.
        let mut st = SysTick {
            ctrl: 3,
            load: 1,
            val: 1,
            ..Default::default()
        };
        assert!(!st.advance(7));
        assert!(st.advance(1));
    }
}
