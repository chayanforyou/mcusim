//! Timers 0, 1 and 2: 1T or 12T counting, 16-bit reload, clock outputs.

use crate::chip::Stc8;
use crate::pins::{P32, P33, P54, P55};
use crate::regs::*;

#[derive(Clone, Debug, Default)]
pub(crate) struct Timers {
    pub count: [u16; 3],
    pub reload: [u16; 3],
    /// Clocks towards the next count at 12T.
    prescaler: [u8; 3],
    /// Outputs that toggle at each overflow (T0CLKO, T1CLKO).
    pub output: [bool; 3],
}

impl Timers {
    pub fn restart_prescalers(&mut self) {
        self.prescaler = [0; 3];
    }
}

/// Timer number and whether it is the high byte.
fn place(a: u8) -> (usize, bool) {
    match a {
        TL0 => (0, false),
        TH0 => (0, true),
        TL1 => (1, false),
        TH1 => (1, true),
        T2L => (2, false),
        _ => (2, true),
    }
}

fn with_byte(old: u16, high: bool, v: u8) -> u16 {
    let [h, l] = old.to_be_bytes();
    u16::from_be_bytes(if high { [v, l] } else { [h, v] })
}

impl Stc8 {
    pub(crate) fn timer_mode(&self, k: usize) -> u8 {
        match k {
            0 => self.sfr(TMOD) & 3,
            1 => self.sfr(TMOD) >> 4 & 3,
            _ => 0,
        }
    }

    /// The run bit TRn.
    pub(crate) fn timer_on(&self, k: usize) -> bool {
        match k {
            0 => self.sfr(TCON) & 0x10 != 0,
            1 => self.sfr(TCON) & 0x40 != 0 && self.timer_mode(1) != 3,
            _ => self.sfr(AUXR) & 0x10 != 0,
        }
    }

    /// Whether the timer counts pin edges rather than clocks.
    pub(crate) fn timer_external(&self, k: usize) -> bool {
        match k {
            0 => self.sfr(TMOD) & 0x04 != 0,
            1 => self.sfr(TMOD) & 0x40 != 0,
            _ => self.sfr(AUXR) & 0x08 != 0,
        }
    }

    /// System clocks per count: 1 or 12.
    pub(crate) fn timer_clocks(&self, k: usize) -> u8 {
        let bit = [0x80, 0x40, 0x04][k];
        if self.sfr(AUXR) & bit != 0 {
            1
        } else {
            12
        }
    }

    /// GATE: the timer also needs its INTn pin high.
    fn timer_open(&self, k: usize) -> bool {
        match k {
            0 => self.sfr(TMOD) & 0x08 == 0 || self.levels[P32],
            1 => self.sfr(TMOD) & 0x80 == 0 || self.levels[P33],
            _ => true,
        }
    }

    pub(crate) fn read_timer(&self, a: u8) -> u8 {
        let (k, high) = place(a);
        self.timer_after(k, self.lag).0.to_be_bytes()[usize::from(!high)]
    }

    /// Whether the timer counts clocks now.
    fn timer_counts(&self, k: usize) -> bool {
        self.timer_on(k) && !self.timer_external(k) && self.timer_open(k)
    }

    /// (count, prescaler) after `n` clocks without an overflow.
    fn timer_after(&self, k: usize, n: u32) -> (u16, u8) {
        let (count, prescaler) = (self.timers.count[k], self.timers.prescaler[k]);
        if n == 0 || !self.timer_counts(k) {
            return (count, prescaler);
        }
        let every = u32::from(self.timer_clocks(k));
        let clocks = u32::from(prescaler) + n;
        (
            count.wrapping_add((clocks / every) as u16),
            (clocks % every) as u8,
        )
    }

    pub(crate) fn skip_timers(&mut self, n: u32) {
        for k in 0..3 {
            let (count, prescaler) = self.timer_after(k, n);
            self.timers.count[k] = count;
            self.timers.prescaler[k] = prescaler;
        }
    }

    /// Clocks to the next overflow.
    pub(crate) fn timers_due(&self) -> u32 {
        let due = |k: usize| {
            if !self.timer_counts(k) {
                return u32::MAX;
            }
            let count = u32::from(self.timers.count[k]);
            let counts = if self.timer_mode(k) == 2 {
                0x100 - (count & 0xFF)
            } else {
                0x10000 - count
            };
            counts * u32::from(self.timer_clocks(k)) - u32::from(self.timers.prescaler[k])
        };
        due(0).min(due(1)).min(due(2))
    }

    /// In 16-bit reload mode a running timer takes writes in its reload
    /// register only; otherwise the count takes them too.
    pub(crate) fn write_timer(&mut self, a: u8, v: u8) {
        let (k, high) = place(a);
        self.timers.reload[k] = with_byte(self.timers.reload[k], high, v);
        let reloads = matches!(self.timer_mode(k), 0 | 3);
        if !(reloads && self.timer_on(k)) {
            self.timers.count[k] = with_byte(self.timers.count[k], high, v);
        }
    }

    pub(crate) fn tick_timers(&mut self) {
        for k in 0..3 {
            if self.timer_counts(k) {
                self.timers.prescaler[k] += 1;
                if self.timers.prescaler[k] >= self.timer_clocks(k) {
                    self.timers.prescaler[k] = 0;
                    self.count_timer(k);
                }
            }
        }
    }

    /// Counter inputs: T0 on P5.4 and T1 on P5.5, falling edges.
    pub(crate) fn timer_edge(&mut self, pin: usize, rising: bool) {
        let k = match pin {
            P54 => 0,
            P55 => 1,
            _ => return,
        };
        if !rising && self.timer_on(k) && self.timer_external(k) && self.timer_open(k) {
            self.count_timer(k);
        }
    }

    fn count_timer(&mut self, k: usize) {
        let old = self.timers.count[k];
        let (new, overflow) = match self.timer_mode(k) {
            // 8 bits, reloaded from the high byte.
            2 => {
                let [h, l] = old.to_be_bytes();
                let over = l == 0xFF;
                (u16::from_be_bytes([h, if over { h } else { l + 1 }]), over)
            }
            1 => (old.wrapping_add(1), old == 0xFFFF),
            _ if old == 0xFFFF => (self.timers.reload[k], true),
            _ => (old + 1, false),
        };
        self.timers.count[k] = new;
        if !overflow {
            return;
        }
        match k {
            0 => self.raise(TCON, 0x20),
            1 => self.raise(TCON, 0x80),
            _ => self.raise(AUXINTIF, 0x01),
        }
        self.timers.output[k] ^= true;
        if self.sfr(INTCLKO) >> k & 1 == 1 {
            self.refresh();
        }
        if k == 0 {
            self.pca_timer0();
        }
    }
}
