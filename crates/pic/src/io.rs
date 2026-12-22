//! Pins: what each pin drives, what it reads, and analog selection.

use crate::core::{Pic, PinEvent, OPTION};

/// What a pin drives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Drive {
    /// Output low.
    Low,
    /// Output high.
    High,
    /// Input with the weak pull-up on.
    PullUp,
    /// Input, high impedance (or an open-drain output that is off).
    Float,
}

/// How the device selects analog pins (digital reads of them return 0).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AnalogSel {
    /// No analog inputs.
    None,
    /// ADCON1 PCFG table (PIC16F72/73/877A).
    Pcfg,
    /// ANSEL (and ANSELH) bit per channel.
    Ansel,
}

/// PCFG3:0 → (analog channels mask, Vref+ on AN3, Vref- on AN2), PIC16F87xA
/// table; the PIC16F7x 3-bit table is its lower half.
pub(crate) fn analog_config(mode: u8) -> (u8, bool, bool) {
    match mode & 0xF {
        0b0000 => (0xFF, false, false),
        0b0001 => (0xF7, true, false),
        0b0010 => (0x1F, false, false),
        0b0011 => (0x17, true, false),
        0b0100 => (0x0B, false, false),
        0b0101 => (0x03, true, false),
        0b0110 | 0b0111 => (0x00, false, false),
        0b1000 => (0xF3, true, true),
        0b1001 => (0x3F, false, false),
        0b1010 => (0x37, true, false),
        0b1011 => (0x33, true, true),
        0b1100 => (0x13, true, true),
        0b1101 => (0x03, true, true),
        0b1110 => (0x01, false, false),
        _ => (0x01, true, true),
    }
}

impl Pic {
    /// Bitmask of the analog channels (AN0..AN13) selected now.
    pub(crate) fn analog_channels(&self) -> u16 {
        let r = &self.periph.regs;
        match r.analog {
            AnalogSel::None => 0,
            AnalogSel::Pcfg => {
                let mode = self.field_val(r.pcfg);
                let mode = if r.pcfg.map_or(0, |f| f.width) == 3 {
                    mode & 7
                } else {
                    mode
                };
                u16::from(analog_config(mode).0)
            }
            AnalogSel::Ansel => {
                let lo = match r.analog_select {
                    Some(f) => self.field_val(Some(f)),
                    None => r.ansel.map_or(0, |a| self.ram[usize::from(a)]),
                };
                let hi = r.anselh.map_or(0, |a| self.ram[usize::from(a)]);
                u16::from(lo) | u16::from(hi) << 8
            }
        }
    }

    /// Pins that are analog now (bit k = pin k): ADC channels plus comparator inputs.
    fn analog_pins(&self) -> u64 {
        let mut out = 0u64;
        let ch = self.analog_channels();
        for (k, pin) in self.periph.regs.an_pins.iter().enumerate() {
            if let Some(i) = pin {
                if ch >> k & 1 == 1 {
                    out |= 1 << i;
                }
            }
        }
        if let Some(cm) = self.periph.regs.comparator_mode {
            let mode = self.field_val(Some(cm));
            if mode != 7 {
                let pins = if mode == 5 && self.periph.regs.comp_pins.len() > 2 {
                    &self.periph.regs.comp_pins[1..3]
                } else {
                    &self.periph.regs.comp_pins[..]
                };
                for &i in pins {
                    out |= 1 << i;
                }
            }
        }
        out
    }

    /// Weak pull-up on pin `k` (if it is an input).
    fn pulled_up(&self, k: usize) -> bool {
        let r = &self.periph.regs;
        if self.ram[usize::from(OPTION)] & 0x80 != 0 {
            return false;
        }
        let (port, bit) = self.periph.pins[k];
        if Some(port) != r.wpu_port {
            return false;
        }
        r.wpu
            .map_or(true, |a| self.ram[usize::from(a)] >> bit & 1 == 1)
    }

    /// What pin `k` drives now.
    pub(crate) fn drive_of(&self, k: usize) -> Drive {
        if let Some(d) = self.periph.overrides[k] {
            return d;
        }
        let (port, bit) = self.periph.pins[k];
        let p = &self.device.ports[port];
        let output = self.ram[usize::from(p.tris)] >> bit & 1 == 0 && p.input_only >> bit & 1 == 0;
        if output {
            let high = self.periph.latch[port] >> bit & 1 == 1;
            return match (high, p.open_drain >> bit & 1 == 1) {
                (false, _) => Drive::Low,
                (true, false) => Drive::High,
                (true, true) => Drive::Float,
            };
        }
        if self.pulled_up(k) {
            Drive::PullUp
        } else {
            Drive::Float
        }
    }

    /// Logic level at pin `k` as the digital input buffer sees it (ignoring analog selection).
    pub(crate) fn level(&self, k: usize) -> bool {
        match self.periph.drives[k] {
            Drive::Low => false,
            Drive::High => true,
            d => self.periph.outside_levels[k].unwrap_or(d == Drive::PullUp),
        }
    }

    /// PORTx / GPIO value read by the program.
    pub(crate) fn read_port(&self, port: usize) -> u8 {
        let analog = self.analog_pins();
        let mut v = 0;
        for (k, &(pt, bit)) in self.periph.pins.iter().enumerate() {
            if pt == port && analog >> k & 1 == 0 && self.level(k) {
                v |= 1 << bit;
            }
        }
        v
    }

    /// Recompute what every pin drives; log changes at oscillator period `t`.
    pub(crate) fn update_pins_at(&mut self, t: u64) {
        self.periph.ioc_now = None;
        for k in 0..self.periph.pin_count() {
            let d = self.drive_of(k);
            if d != self.periph.drives[k] {
                self.periph.drives[k] = d;
                self.events.push(PinEvent {
                    time: t,
                    pin: k,
                    drive: d,
                });
            }
        }
    }

    /// Recompute pins at the current cycle.
    pub(crate) fn update_pins(&mut self) {
        self.update_pins_at(self.cycle * 4);
    }

    /// Set the level an external circuit holds pin `pin` at (`None` = not connected).
    pub fn set_input(&mut self, pin: usize, level: Option<bool>) {
        if let Some(e) = self.periph.outside_levels.get_mut(pin) {
            *e = level;
            self.periph.ioc_now = None;
        }
    }

    /// Set the voltage at pin `pin` (for the ADC).
    pub fn set_analog(&mut self, pin: usize, volts: f64) {
        if let Some(a) = self.periph.analog.get_mut(pin) {
            *a = volts;
        }
    }

    /// Level of pin `pin` as seen from outside (driven value, else the external level).
    pub fn pin_level(&self, pin: usize) -> bool {
        self.level(pin)
    }
}
