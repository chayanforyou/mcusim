//! Register reads and writes with their side effects.

use crate::chip::{Reset, Stc8};
use crate::regs::*;

impl Stc8 {
    /// Stored value of register `a` (80h–FFh).
    #[inline]
    pub(crate) fn sfr(&self, a: u8) -> u8 {
        self.sfrs[usize::from(a & 0x7F)]
    }

    /// Store register `a` without side effects.
    #[inline]
    pub(crate) fn put(&mut self, a: u8, v: u8) {
        self.sfrs[usize::from(a & 0x7F)] = v;
    }

    /// Set the bits `mask` of register `a`.
    pub(crate) fn raise(&mut self, a: u8, mask: u8) {
        self.sfrs[usize::from(a & 0x7F)] |= mask;
    }

    /// Clear the bits `mask` of register `a`.
    pub(crate) fn lower(&mut self, a: u8, mask: u8) {
        self.sfrs[usize::from(a & 0x7F)] &= !mask;
    }

    /// Register `a` as the program reads it.
    pub(crate) fn read_sfr(&self, a: u8) -> u8 {
        match a {
            P3 | P5 => self.read_port(a),
            // PSW.P: the parity of the accumulator.
            PSW => self.sfr(PSW) & 0xFE | (self.acc().count_ones() & 1) as u8,
            TL0 | TH0 | TL1 | TH1 | T2L | T2H => self.read_timer(a),
            CL | CH => self.read_pca_count(a),
            SCON => self.read_scon(),
            SBUF => self.uart.received,
            SPDAT => self.spi.received,
            // Write-only.
            TA | IAP_TRIG => 0,
            _ => self.sfr(a),
        }
    }

    /// A program's write to register `a`.
    pub(crate) fn write_sfr(&mut self, a: u8, v: u8) {
        if matches!(a, ACC | B | PSW | SP | DPL | DPH) {
            return self.put(a, v);
        }
        self.settle();
        match a {
            TL0 | TH0 | TL1 | TH1 | T2L | T2H => self.write_timer(a, v),
            SBUF => self.send(v),
            SCON => self.write_scon(v),
            PCON => {
                self.put(PCON, v);
                if v & 2 != 0 {
                    self.power_down();
                }
            }
            // An instruction runs after a write to these before an interrupt.
            IE | IE2 | IP | IPH | IP2 | IP2H => {
                self.put(a, v);
                // ET2 off clears Timer 2's request (manual, AUXINTIF).
                if a == IE2 && v & 4 == 0 {
                    self.lower(AUXINTIF, 0x01);
                }
                self.irq_hold = true;
            }
            INTCLKO => {
                self.put(a, v);
                // A disabled INT2–INT4 forgets its request (assumed).
                let v = v & 0x70;
                self.lower(AUXINTIF, 0x70 & !v);
                self.refresh();
            }
            P3 | P5 | P3M0 | P3M1 | P5M0 | P5M1 | P_SW1 | P_SW2 => {
                self.put(a, v);
                self.refresh();
            }
            ADC_CONTR => self.write_adc(v),
            // SPIF and WCOL clear by writing 1.
            SPSTAT => self.lower(SPSTAT, v),
            SPCTL => {
                self.put(a, v);
                self.set_up_spi();
            }
            SPDAT => self.write_spi(v),
            WDT_CONTR => {
                // Once on, the watchdog stays on; CLR_WDT reads back 0.
                let on = (v | self.sfr(a)) & 0x20;
                let was_on = self.sfr(a) & 0x20 != 0;
                self.put(a, v & 0x8F | on);
                if on != 0 && (!was_on || v & 0x10 != 0) {
                    self.feed_watchdog();
                }
            }
            IAP_TRIG => self.trigger_iap(v),
            IAP_CONTR => {
                self.put(a, v & 0xD0);
                if v & 0x20 != 0 {
                    if v & 0x40 != 0 {
                        self.stop("a software reset into the bootloader (IAP_CONTR.SWBS)".into());
                    } else {
                        self.reset_due = Some(Reset::Software);
                    }
                }
            }
            TA => {
                self.dps_key = match (self.dps_key, v) {
                    (_, 0xAA) => 1,
                    (1, 0x55) => 2,
                    _ => 0,
                }
            }
            DPS => {
                // AU1 brings AU0 along unless TA unlocked the register.
                let locked = std::mem::take(&mut self.dps_key) != 2;
                let au0 = if locked { v >> 1 & 8 } else { 0 };
                self.put(DPS, v & 0xF9 | au0);
            }
            AUXR => {
                self.put(a, v);
                self.timers.restart_prescalers();
            }
            CCON | CMOD => {
                self.put(a, v);
                self.refresh();
            }
            0xDA..=0xDC | 0xEA..=0xEC | 0xF2..=0xF4 | 0xFA..=0xFC => self.write_pca(a, v),
            _ => self.put(a, v),
        }
    }

    /// Extended register FE00h + `a`.
    pub(crate) fn read_xsfr(&self, a: u8) -> u8 {
        let v = self.xsfr[usize::from(a)];
        match a {
            // The oscillators are stable as soon as they are on.
            HIRCCR | IRC32KCR => v & 0x80 | v >> 7,
            I2CMSST => self.read_i2c_status(),
            I2CSLST => self.i2c_slave.status(),
            _ => v,
        }
    }

    pub(crate) fn write_xsfr(&mut self, a: u8, v: u8) {
        self.settle();
        match a {
            I2CMSST => self.write_i2c_status(v),
            I2CSLST => self.i2c_slave.write_status(v),
            _ => self.xsfr[usize::from(a)] = v,
        }
        match a {
            CKSEL | CLKDIV => self.set_clock(),
            MCLKOCR => {
                self.clock_out = 0;
                self.refresh();
            }
            I2CMSCR => self.command_i2c(v & 0x0F),
            // I2CMSAUX.WDTA: writing the data sends it and takes the ACK.
            I2CTXD if self.xsfr[usize::from(I2CMSAUX)] & 1 != 0 => self.command_i2c(0b1010),
            I2CSLCR if v & 1 != 0 => {
                self.i2c_slave = Default::default();
                self.xsfr[usize::from(I2CSLCR)] &= !1;
                self.refresh();
            }
            I2CCFG | P3PU | P5PU => self.refresh(),
            _ => {}
        }
    }
}
