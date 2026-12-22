//! Interrupts: requests, priorities, entry and return.

use crate::chip::Stc8;
use crate::pins::{P30, P32, P33, P54, P55};
use crate::regs::*;

/// Clocks from accepting an interrupt to its vector: those of an LCALL
/// (assumed; the manual gives none).
const ENTRY_CLOCKS: u32 = 3;
/// Level of Timer 0 in mode 3, above every other.
const TOP_LEVEL: u8 = 4;

// Interrupt numbers: number n enters at 8n + 3.
const INT0: u8 = 0;
const T0: u8 = 1;
const INT1: u8 = 2;
const T1: u8 = 3;
const INT2: u8 = 10;
const INT3: u8 = 11;
const T2: u8 = 12;
const INT4: u8 = 16;

impl Stc8 {
    /// The request to serve: (level, number); the highest level, then the
    /// lowest number.
    fn request(&self) -> Option<(u8, u8)> {
        let ie = self.sfr(IE);
        let tcon = self.sfr(TCON);
        // Timer 0 in mode 3 needs only ET0 and cannot be held off.
        if self.sfr(TMOD) & 3 == 3 && ie & 2 != 0 && tcon & 0x20 != 0 {
            return Some((TOP_LEVEL, T0));
        }
        if ie & 0x80 == 0 {
            return None;
        }
        let (ie2, aux) = (self.sfr(IE2), self.sfr(AUXINTIF));
        let ext = self.sfr(INTCLKO);
        // (number, requested and enabled, priority bit in IP/IPH or IP2/IP2H)
        let main = |bit: u8| (IP, IPH, bit);
        let second = |bit: u8| (IP2, IP2H, bit);
        let sources = [
            (INT0, ie & 1 != 0 && tcon & 2 != 0, Some(main(0))),
            (T0, ie & 2 != 0 && tcon & 0x20 != 0, Some(main(1))),
            (INT1, ie & 4 != 0 && tcon & 8 != 0, Some(main(2))),
            (T1, ie & 8 != 0 && tcon & 0x80 != 0, Some(main(3))),
            (4, ie & 0x10 != 0 && self.sfr(SCON) & 3 != 0, Some(main(4))),
            (
                5,
                ie & 0x20 != 0 && self.sfr(ADC_CONTR) & 0x20 != 0,
                Some(main(5)),
            ),
            (
                6,
                ie & 0x40 != 0 && self.sfr(PCON) & 0x20 != 0,
                Some(main(6)),
            ),
            (7, self.pca_request(), Some(main(7))),
            (
                9,
                ie2 & 2 != 0 && self.sfr(SPSTAT) & 0x80 != 0,
                Some(second(1)),
            ),
            (INT2, ext & aux & 0x10 != 0, None),
            (INT3, ext & aux & 0x20 != 0, None),
            (T2, ie2 & 4 != 0 && aux & 1 != 0, None),
            (INT4, ext & aux & 0x40 != 0, Some(second(4))),
            (24, self.i2c_request(), Some(second(6))),
        ];
        let mut best: Option<(u8, u8)> = None;
        for (number, on, priority) in sources {
            if on {
                let level = priority.map_or(0, |(low, high, bit)| {
                    (self.sfr(high) >> bit & 1) << 1 | self.sfr(low) >> bit & 1
                });
                if best.map_or(true, |(l, _)| level > l) {
                    best = Some((level, number));
                }
            }
        }
        best
    }

    /// Enter an interrupt if one is due; it also ends idle mode.
    pub(crate) fn interrupt(&mut self) -> bool {
        if !self.irq_check {
            return false;
        }
        self.irq_check = false;
        let hold = std::mem::take(&mut self.irq_hold);
        let Some((level, number)) = self
            .request()
            .filter(|&(level, _)| self.in_service >> level == 0)
        else {
            self.irq_seen = false;
            return false;
        };
        // The pipeline runs the next instruction first (manual 10.5), and
        // one more after each RETI or write to IE or IP. An idle CPU has
        // none to run.
        let seen = std::mem::take(&mut self.irq_seen);
        if !self.idle() && (hold || !seen) {
            self.irq_seen = true;
            self.irq_check = true;
            return false;
        }
        self.in_service |= 1 << level;
        // These flags clear on entry (AUXINTIF too: manual of 2025-03-04,
        // its register notes); the others wait for the program.
        match number {
            INT0 => self.lower(TCON, 0x02),
            T0 => self.lower(TCON, 0x20),
            INT1 => self.lower(TCON, 0x08),
            T1 => self.lower(TCON, 0x80),
            INT2 => self.lower(AUXINTIF, 0x10),
            INT3 => self.lower(AUXINTIF, 0x20),
            INT4 => self.lower(AUXINTIF, 0x40),
            T2 => self.lower(AUXINTIF, 0x01),
            _ => {}
        }
        self.wake();
        self.stall += ENTRY_CLOCKS;
        self.call(u16::from(number) * 8 + 3);
        true
    }

    /// RETI: leave the highest level in service.
    pub(crate) fn end_interrupt(&mut self) {
        if self.in_service != 0 {
            self.in_service &= !(1 << self.in_service.ilog2());
        }
        self.irq_hold = true;
        self.irq_check = true;
    }

    /// External interrupts: INT0 and INT1 on a falling edge, or on both
    /// with ITn = 0; INT2–INT4 on a falling edge. An enabled one also ends
    /// power-down mode.
    pub(crate) fn interrupt_edge(&mut self, k: usize, rising: bool) {
        let (register, flag, enabled) = match k {
            P32 | P33 => {
                let shift = if k == P32 { 0 } else { 2 };
                if rising && self.sfr(TCON) >> shift & 1 == 1 {
                    return;
                }
                (TCON, 2 << shift, self.sfr(IE) >> shift & 1 == 1)
            }
            P54 | P55 | P30 if !rising => {
                let flag = match k {
                    P54 => 0x10,
                    P55 => 0x20,
                    _ => 0x40,
                };
                if self.sfr(INTCLKO) & flag == 0 {
                    return;
                }
                (AUXINTIF, flag, true)
            }
            _ => return,
        };
        self.raise(register, flag);
        if enabled && self.sfr(PCON) & 2 != 0 {
            self.wake();
        }
    }
}
