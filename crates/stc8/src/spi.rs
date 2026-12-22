//! SPI, master and slave.

use crate::chip::Stc8;
use crate::pins::{P32, P33, P54, P55, PINS};
use crate::regs::*;

const SSIG: u8 = 0x80;
const SPEN: u8 = 0x40;
const DORD: u8 = 0x20;
const MSTR: u8 = 0x10;
const CPOL: u8 = 0x08;
const CPHA: u8 = 0x04;

// Pins: the chip has one set.
const SS: usize = P55;
const MOSI: usize = P54;
const MISO: usize = P33;
const SCLK: usize = P32;

#[derive(Clone, Debug, Default)]
pub(crate) struct Spi {
    /// Clock edges left in the master's transfer.
    edges: u8,
    /// Clocks to the next edge.
    left: u8,
    /// Whether the clock is away from its idle level.
    active: bool,
    /// Data on the way out and in, first bit at the top.
    out: u8,
    input: u8,
    /// Bits the slave took so far.
    bits: u8,
    /// Level of the data line this chip drives.
    line: bool,
    /// Last byte received (SPDAT).
    pub received: u8,
}

impl Spi {
    pub fn skip(&mut self, n: u32) {
        if self.edges > 0 {
            self.left -= n as u8;
        }
    }

    /// Clocks to the master's next clock edge.
    pub fn due(&self) -> u32 {
        if self.edges > 0 {
            self.left.into()
        } else {
            u32::MAX
        }
    }
}

fn ordered(ctl: u8, v: u8) -> u8 {
    if ctl & DORD != 0 {
        v.reverse_bits()
    } else {
        v
    }
}

impl Stc8 {
    fn spi_is_master(&self) -> bool {
        self.sfr(SPCTL) & (SPEN | MSTR) == SPEN | MSTR
    }

    fn spi_is_selected(&self) -> bool {
        let ctl = self.sfr(SPCTL);
        ctl & (SPEN | MSTR) == SPEN && (ctl & SSIG != 0 || !self.levels[SS])
    }

    pub(crate) fn spi_outputs(&self, out: &mut [bool; PINS]) {
        if self.spi_is_master() {
            out[MOSI] = self.spi.line;
            out[SCLK] = (self.sfr(SPCTL) & CPOL != 0) != self.spi.active;
        } else if self.spi_is_selected() {
            out[MISO] = self.spi.line;
        }
    }

    /// After a write to SPCTL.
    pub(crate) fn set_up_spi(&mut self) {
        if self.sfr(SPCTL) & SPEN == 0 {
            self.spi = Spi {
                received: self.spi.received,
                ..Spi::default()
            };
        }
        self.refresh();
    }

    pub(crate) fn write_spi(&mut self, v: u8) {
        let ctl = self.sfr(SPCTL);
        if self.spi.edges > 0 || self.spi.bits > 0 {
            self.raise(SPSTAT, 0x40);
            return;
        }
        self.spi.out = ordered(ctl, v);
        if self.spi_is_master() {
            self.spi.edges = 16;
            self.spi.left = self.spi_half();
        }
        if ctl & CPHA == 0 {
            self.shift_spi_out();
        }
        self.refresh();
    }

    /// Clocks per half period of SCLK: SYSclk / 4, 8, 16 or 32.
    fn spi_half(&self) -> u8 {
        2 << (self.sfr(SPCTL) & 3)
    }

    fn shift_spi_out(&mut self) {
        self.spi.line = self.spi.out & 0x80 != 0;
        self.spi.out <<= 1;
    }

    fn shift_spi_in(&mut self, pin: usize) {
        self.spi.input = self.spi.input << 1 | u8::from(self.levels[pin]);
    }

    fn finish_spi(&mut self) {
        self.spi.received = ordered(self.sfr(SPCTL), self.spi.input);
        self.raise(SPSTAT, 0x80);
    }

    #[inline]
    pub(crate) fn tick_spi(&mut self) {
        if self.spi.edges == 0 {
            return;
        }
        self.spi.left -= 1;
        if self.spi.left > 0 {
            return;
        }
        self.spi.left = self.spi_half();
        self.spi.edges -= 1;
        self.spi.active ^= true;
        // CPHA = 0 samples on the leading edges, CPHA = 1 on the trailing.
        let leading = self.spi.active;
        if leading == (self.sfr(SPCTL) & CPHA == 0) {
            self.shift_spi_in(MISO);
        } else if self.spi.edges > 0 {
            self.shift_spi_out();
        }
        if self.spi.edges == 0 {
            self.finish_spi();
        }
        self.refresh();
    }

    pub(crate) fn spi_edge(&mut self, pin: usize, rising: bool) {
        let ctl = self.sfr(SPCTL);
        if ctl & SPEN == 0 {
            return;
        }
        if pin == SS && ctl & SSIG == 0 {
            if !rising && ctl & MSTR != 0 {
                // Another master selects this chip: it becomes a slave.
                self.lower(SPCTL, MSTR);
                self.spi.edges = 0;
                self.spi.active = false;
                self.raise(SPSTAT, 0x80);
            }
            self.spi.bits = 0;
        } else if pin == SCLK && self.spi_is_selected() {
            let leading = rising != (ctl & CPOL != 0);
            if leading == (ctl & CPHA == 0) {
                self.shift_spi_in(MOSI);
                self.spi.bits += 1;
                if self.spi.bits == 8 {
                    self.spi.bits = 0;
                    self.finish_spi();
                }
            } else {
                self.shift_spi_out();
            }
        }
    }
}
