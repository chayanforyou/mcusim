//! The QingKe V2A's own peripherals: the interrupt controller PFIC and the
//! 32-bit system timer SysTick (QingKe V2 manual V1.3, chapters 3 and 4).
//!
//! An interrupt line that is high sets its pending bit until the interrupt
//! is entered, and again after it ends if the line is still high (assumed;
//! the manual only says that a request is pending until served or cleared).

/// Interrupt numbers of the core.
pub(crate) const NMI: u32 = 2;
/// Every exception.
pub(crate) const EXC: u32 = 3;
const SYSTICK: u32 = 12;
const SOFTWARE: u32 = 14;

// STK_CTLR.
const STE: u32 = 1;
const STIE: u32 = 1 << 1;
const STCLK: u32 = 1 << 2;
const STRE: u32 = 1 << 3;
const SWIE: u32 = 1 << 31;

// PFIC_SCTLR.
const SLEEP_ON_EXIT: u32 = 1 << 1;
const WFI_TO_WFE: u32 = 1 << 3;
const SEV_ON_PEND: u32 = 1 << 4;
const SET_EVENT: u32 = 1 << 5;
const SYS_RESET: u32 = 1 << 31;

/// The system timer: counts up at HCLK or HCLK / 8.
#[derive(Debug, Clone, Default)]
struct SysTick {
    ctlr: u32,
    flag: bool,
    count: u32,
    compare: u32,
    /// HCLK cycles towards the next count at HCLK / 8.
    part: u32,
}

impl SysTick {
    fn divider(&self) -> u32 {
        if self.ctlr & STCLK != 0 {
            1
        } else {
            8
        }
    }

    fn advance(&mut self, cycles: u32) {
        if self.ctlr & STE == 0 {
            return;
        }
        let d = self.divider();
        let all = self.part + cycles;
        self.part = all % d;
        let mut ticks = all / d;
        while ticks > 0 {
            if self.ctlr & STRE != 0 && self.count == self.compare {
                // From the compare value the count starts again.
                self.count = 0;
                ticks -= 1;
                if self.compare == 0 {
                    self.flag = true;
                    return;
                }
                continue;
            }
            let to_match = self.compare.wrapping_sub(self.count);
            if to_match != 0 && ticks >= to_match {
                self.count = self.compare;
                self.flag = true;
                ticks -= to_match;
            } else {
                self.count = self.count.wrapping_add(ticks);
                ticks = 0;
            }
        }
    }

    /// Cycles until the count next reaches the compare value.
    fn cycles_to_match(&self) -> Option<u64> {
        if self.ctlr & STE == 0 {
            return None;
        }
        let d = u64::from(self.divider());
        let ticks = match self.compare.wrapping_sub(self.count) {
            0 if self.ctlr & STRE != 0 => u64::from(self.compare) + 1,
            0 => 1 << 32,
            n => u64::from(n),
        };
        Some(ticks * d - u64::from(self.part))
    }
}

/// PFIC and SysTick registers. Bit `n` of a set is interrupt number `n`;
/// the CH32V003 has 39 of them.
#[derive(Debug, Clone)]
pub(crate) struct Pfic {
    enabled: u64,
    pending: u64,
    active: u64,
    priority: [u8; 64],
    threshold: u8,
    /// VTF: interrupt number and handler address (bit 0: on) of each channel.
    vtf_id: [u8; 2],
    vtf_address: [u32; 2],
    sctlr: u32,
    /// An event for WFE.
    pub event: bool,
    pub reset_request: bool,
    systick: SysTick,
}

impl Pfic {
    pub fn new() -> Self {
        Self {
            enabled: 1 << NMI | 1 << EXC,
            pending: 0,
            active: 0,
            priority: [0; 64],
            threshold: 0,
            vtf_id: [0; 2],
            vtf_address: [0; 2],
            sctlr: 0,
            event: false,
            reset_request: false,
            systick: SysTick::default(),
        }
    }

    /// The core's own request lines.
    fn own_lines(&self) -> u64 {
        let tick = self.systick.flag && self.systick.ctlr & STIE != 0;
        u64::from(tick) << SYSTICK | u64::from(self.systick.ctlr & SWIE != 0) << SOFTWARE
    }

    /// Take in the request `lines` of the peripherals.
    #[inline]
    pub fn sample(&mut self, lines: u64) {
        let new = (lines | self.own_lines()) & !self.active & !self.pending;
        if new != 0 {
            self.pending |= new;
            self.event |= self.sctlr & SEV_ON_PEND != 0;
        }
    }

    /// Advance SysTick.
    #[inline]
    pub fn advance(&mut self, cycles: u32) {
        self.systick.advance(cycles);
    }

    /// Cycles until SysTick requests its interrupt, if it will.
    pub fn cycles_to_interrupt(&self) -> Option<u64> {
        if self.systick.ctlr & STIE == 0 {
            return None;
        }
        self.systick.cycles_to_match()
    }

    /// Whether an enabled interrupt is pending.
    #[inline]
    pub fn wakes(&self) -> bool {
        self.pending & self.enabled != 0
    }

    /// The pending interrupt to serve first: (number, priority). The lowest
    /// priority value wins, then the lowest number.
    pub fn first(&self) -> Option<(u32, u8)> {
        let mut set = self.pending & self.enabled;
        if set & 1 << NMI != 0 {
            return Some((NMI, 0));
        }
        let mut best: Option<(u32, u8)> = None;
        while set != 0 {
            let n = set.trailing_zeros();
            set &= set - 1;
            let p = self.priority[n as usize];
            let masked = self.threshold != 0 && p >= self.threshold;
            if !masked && best.map_or(true, |(_, b)| p < b) {
                best = Some((n, p));
            }
        }
        best
    }

    pub fn enter(&mut self, n: u32) {
        self.pending &= !(1 << n);
        self.active |= 1 << n;
    }

    pub fn leave(&mut self, n: u32) {
        self.active &= !(1 << n);
    }

    /// The handler of interrupt `n` from the VTF channels.
    pub fn direct(&self, n: u32) -> Option<u32> {
        let at = |k: usize| self.vtf_address[k] & 1 != 0 && u32::from(self.vtf_id[k]) == n;
        (0..2).find(|&k| at(k)).map(|k| self.vtf_address[k] & !1)
    }

    /// WFI acts as WFE.
    pub fn waits_for_event(&self) -> bool {
        self.sctlr & WFI_TO_WFE != 0
    }

    pub fn sleeps_on_exit(&self) -> bool {
        self.sctlr & SLEEP_ON_EXIT != 0
    }

    /// Register word at `a` (0xE000_E000 and up).
    pub fn read(&self, a: u32) -> u32 {
        let half = |set: u64, base: u32| (set >> (8 * (a - base))) as u32;
        match a {
            0xe000_e000 | 0xe000_e004 => half(self.enabled, 0xe000_e000),
            0xe000_e020 | 0xe000_e024 => half(self.pending, 0xe000_e020),
            0xe000_e040 => self.threshold.into(),
            0xe000_e04c => {
                let nested = match self.active.count_ones() {
                    0 => 0,
                    1 => 1,
                    _ => 3,
                };
                nested | u32::from(self.active != 0) << 8 | u32::from(self.pending != 0) << 9
            }
            0xe000_e050 => u32::from(u16::from_le_bytes(self.vtf_id)),
            0xe000_e060 => self.vtf_address[0],
            0xe000_e064 => self.vtf_address[1],
            0xe000_e300 | 0xe000_e304 => half(self.active, 0xe000_e300),
            0xe000_e400..=0xe000_e43c => {
                let k = (a & 0x3c) as usize;
                u32::from_le_bytes([0, 1, 2, 3].map(|b| self.priority[k + b]))
            }
            0xe000_ed10 => self.sctlr,
            0xe000_f000 => self.systick.ctlr,
            0xe000_f004 => self.systick.flag.into(),
            0xe000_f008 => self.systick.count,
            0xe000_f010 => self.systick.compare,
            _ => 0,
        }
    }

    /// Write the bits `mask` of the register word at `a` with those of `v`.
    pub fn write(&mut self, a: u32, v: u32, mask: u32) {
        let bits = |base: u32| u64::from(v & mask) << (8 * (a - base));
        let whole = self.read(a) & !mask | v & mask;
        // NMI and the exceptions cannot be turned off.
        const FIXED: u64 = 1 << NMI | 1 << EXC;
        match a {
            0xe000_e100 | 0xe000_e104 => self.enabled |= bits(0xe000_e100),
            0xe000_e180 | 0xe000_e184 => self.enabled &= !bits(0xe000_e180) | FIXED,
            0xe000_e200 | 0xe000_e204 => self.pending |= bits(0xe000_e200),
            0xe000_e280 | 0xe000_e284 => self.pending &= !bits(0xe000_e280),
            0xe000_e040 => self.threshold = (whole & 0xc0) as u8,
            0xe000_e048 if v >> 16 == 0xbeef && v & 0x80 != 0 => self.reset_request = true,
            0xe000_e050 => self.vtf_id = (whole as u16).to_le_bytes(),
            0xe000_e060 => self.vtf_address[0] = whole,
            0xe000_e064 => self.vtf_address[1] = whole,
            0xe000_e400..=0xe000_e43c => {
                let k = (a & 0x3c) as usize;
                for (b, p) in whole.to_le_bytes().into_iter().enumerate() {
                    self.priority[k + b] = p & 0xc0;
                }
            }
            0xe000_ed10 => {
                self.event |= whole & SET_EVENT != 0;
                self.reset_request |= whole & SYS_RESET != 0;
                self.sctlr = whole & 0x1e;
            }
            0xe000_f000 => self.systick.ctlr = whole & (SWIE | STRE | STCLK | STIE | STE),
            // CNTIF clears by writing 0.
            0xe000_f004 => self.systick.flag &= whole & 1 != 0,
            0xe000_f008 => (self.systick.count, self.systick.part) = (whole, 0),
            0xe000_f010 => self.systick.compare = whole,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CTLR: u32 = 0xe000_f000;
    const COUNT: u32 = 0xe000_f008;

    fn ticking(ctlr: u32, compare: u32) -> Pfic {
        let mut p = Pfic::new();
        p.write(0xe000_f010, compare, !0);
        p.write(CTLR, ctlr, !0);
        p
    }

    #[test]
    fn systick_reloads_after_the_compare_value() {
        // 0 to 9 and again: every tenth count.
        let mut p = ticking(STE | STCLK | STRE | STIE, 9);
        assert_eq!(p.cycles_to_interrupt(), Some(9));
        p.advance(9);
        assert_eq!((p.read(COUNT), p.read(0xe000_f004)), (9, 1));
        p.write(0xe000_f004, 0, !0);
        assert_eq!(p.cycles_to_interrupt(), Some(10));
        p.advance(9);
        assert_eq!((p.read(COUNT), p.read(0xe000_f004)), (8, 0));
        // One long advance ends where many short ones do.
        let mut q = p.clone();
        p.advance(1234);
        (0..1234).for_each(|_| q.advance(1));
        assert_eq!(p.read(COUNT), q.read(COUNT));
    }

    #[test]
    fn systick_counts_eighths_and_goes_on_without_reload() {
        let mut p = ticking(STE, 5);
        p.advance(39);
        assert_eq!((p.read(COUNT), p.read(0xe000_f004)), (4, 0));
        p.advance(1 + 16);
        assert_eq!((p.read(COUNT), p.read(0xe000_f004)), (7, 1));
    }

    #[test]
    fn the_lowest_priority_value_is_served_first() {
        let mut p = Pfic::new();
        // Interrupts 20 and 38, 38 more urgent.
        p.write(0xe000_e100, 1 << 20, !0);
        p.write(0xe000_e104, 1 << 6, !0);
        p.write(0xe000_e414, 0x40, 0xff);
        p.sample(1 << 20 | 1 << 38 | 1 << 32);
        assert_eq!(p.first(), Some((38, 0)));
        p.enter(38);
        assert_eq!(p.first(), Some((20, 0x40)));
        // A threshold holds off its own level and those after it.
        p.write(0xe000_e040, 0x40, !0);
        assert_eq!(p.first(), None);
        // The exceptions stay enabled.
        p.write(0xe000_e180, !0, !0);
        assert_eq!(p.read(0xe000_e000), 0xc);
    }
}
