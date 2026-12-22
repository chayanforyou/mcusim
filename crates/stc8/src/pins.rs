//! Ports 3 and 5: pin modes, the peripherals' outputs, and pin changes.

use crate::chip::Stc8;
use crate::regs::*;

/// Number of I/O pins.
pub const PINS: usize = 6;
/// Pin names in index order, which is also the ADC's channel order.
pub const PIN_NAMES: [&str; PINS] = ["P3.0", "P3.1", "P3.2", "P3.3", "P5.4", "P5.5"];

pub(crate) const P30: usize = 0;
pub(crate) const P31: usize = 1;
pub(crate) const P32: usize = 2;
pub(crate) const P33: usize = 3;
pub(crate) const P54: usize = 4;
pub(crate) const P55: usize = 5;

/// (port latch register, bit) of each pin.
const PLACES: [(u8, u8); PINS] = [(P3, 0), (P3, 1), (P3, 2), (P3, 3), (P5, 4), (P5, 5)];

/// What a pin drives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Drive {
    /// Output low.
    Low,
    /// Output high (push-pull).
    High,
    /// High through the weak pull-up of a quasi-bidirectional pin that is 1.
    PullUp,
    /// High through the port pull-up resistor (PxPU), stronger: a pin that
    /// is released, or quasi-bidirectional and 1, with it on.
    PortPullUp,
    /// High impedance.
    Float,
}

impl Stc8 {
    /// Port value as the program reads it: pin levels where a pin exists
    /// and its digital input is on (PxIE; an input that is off reads 0,
    /// assumed), the latch elsewhere.
    pub(crate) fn read_port(&self, port: u8) -> u8 {
        let enabled = self.xsfr[usize::from(if port == P3 { P3IE } else { P5IE })];
        let mut v = self.sfr(port);
        for (k, &(p, bit)) in PLACES.iter().enumerate() {
            if p == port {
                let on = self.levels[k] && enabled >> bit & 1 == 1;
                v = v & !(1 << bit) | u8::from(on) << bit;
            }
        }
        v
    }

    /// The level each pin is told to output: the port latch, or the
    /// peripheral that owns the pin. UART and I²C lines join the latch by
    /// AND, as on every 8051; the others replace it (assumed).
    fn outputs(&self) -> [bool; PINS] {
        let mut out = PLACES.map(|(p, bit)| self.sfr(p) >> bit & 1 == 1);
        let (rxd, txd) = self.uart_pins();
        if let Some(k) = rxd {
            out[k] &= self.uart.rxd_out;
        }
        if let Some(k) = txd {
            out[k] &= self.uart.txd;
        }
        if let Some((scl, sda)) = self.i2c_lines() {
            let (scl_k, sda_k) = self.i2c_pins();
            out[scl_k] &= scl;
            out[sda_k] &= sda;
        }
        let clko = self.sfr(INTCLKO);
        if clko & 1 != 0 {
            out[P55] = self.timers.output[0];
        }
        if clko & 2 != 0 {
            out[P54] = self.timers.output[1];
        }
        if self.clock_out_div().is_some() {
            out[P54] = self.clock_out_high();
        }
        for (n, level) in self.pca_outputs().into_iter().enumerate() {
            if let Some(level) = level {
                out[self.pca_pin(n)] = level;
            }
        }
        self.spi_outputs(&mut out);
        out
    }

    fn drive_of(&self, k: usize, high: bool) -> Drive {
        let (port, bit) = PLACES[k];
        let (m1, m0, pu) = if port == P3 {
            (P3M1, P3M0, P3PU)
        } else {
            (P5M1, P5M0, P5PU)
        };
        let on = |v: u8| v >> bit & 1 == 1;
        let port_pull = on(self.xsfr[usize::from(pu)]);
        let released = if port_pull {
            Drive::PortPullUp
        } else {
            Drive::Float
        };
        match (on(self.sfr(m1)), on(self.sfr(m0)), high) {
            (true, false, _) | (true, true, true) => released,
            (_, _, false) => Drive::Low,
            // With PxPU on, its resistor stands for both (assumed).
            (false, false, true) if port_pull => Drive::PortPullUp,
            (false, false, true) => Drive::PullUp,
            (false, true, true) => Drive::High,
        }
    }

    fn level_of(&self, k: usize) -> bool {
        match self.drives[k] {
            Drive::Low => false,
            Drive::High => true,
            d => self.ext[k].unwrap_or(d != Drive::Float),
        }
    }

    /// Bring the pins up to date after anything that may change them, and
    /// tell the peripherals of each edge (which may change pins again).
    pub(crate) fn refresh(&mut self) {
        loop {
            let out = self.outputs();
            for (k, high) in out.into_iter().enumerate() {
                let d = self.drive_of(k, high);
                if d != self.drives[k] {
                    self.drives[k] = d;
                    self.events.push((self.now, k, d));
                }
            }
            let new: [bool; PINS] = std::array::from_fn(|k| self.level_of(k));
            let old = std::mem::replace(&mut self.levels, new);
            if new == old {
                return;
            }
            for k in 0..PINS {
                if new[k] != old[k] {
                    self.pin_edge(k, new[k]);
                }
            }
        }
    }

    fn pin_edge(&mut self, k: usize, rising: bool) {
        self.interrupt_edge(k, rising);
        self.timer_edge(k, rising);
        self.uart_edge(k, rising);
        self.pca_edge(k, rising);
        self.spi_edge(k, rising);
        self.i2c_edge(k, rising);
    }

    /// Set the level an external circuit holds pin `k` at (`None`: not
    /// connected).
    pub fn set_input(&mut self, k: usize, level: Option<bool>) {
        if k < PINS && self.ext[k] != level {
            self.settle();
            self.ext[k] = level;
            self.refresh();
        }
    }

    /// Set the voltage at pin `k`, for the ADC.
    pub fn set_analog(&mut self, k: usize, volts: f64) {
        if let Some(v) = self.adc.volts.get_mut(k) {
            *v = volts;
        }
    }

    /// Divider of the clock output on P5.4 (MCLKOCR). Division by 1 is not
    /// modelled: the pin then keeps its port function.
    fn clock_out_div(&self) -> Option<u8> {
        let v = self.xsfr[usize::from(MCLKOCR)];
        (v & 0x80 == 0 && v >= 2).then_some(v)
    }

    fn clock_out_high(&self) -> bool {
        self.clock_out_div().is_some_and(|d| self.clock_out < d / 2)
    }

    /// Clocks to the next event (1: the next clock), as in every `due`.
    pub(crate) fn clock_out_due(&self) -> u32 {
        self.clock_out_div().map_or(u32::MAX, |_| 1)
    }

    pub(crate) fn tick_clock_out(&mut self) {
        if let Some(d) = self.clock_out_div() {
            let was = self.clock_out_high();
            self.clock_out = (self.clock_out + 1) % d;
            if was != self.clock_out_high() {
                self.refresh();
            }
        }
    }
}
