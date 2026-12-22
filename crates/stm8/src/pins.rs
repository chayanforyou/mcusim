//! The I/O pins of the TSSOP-20 package and what the ports and the
//! peripherals do to them (reference manual RM0016 §11, datasheet DS7147
//! tables 6 and 15).

/// Number of I/O pins.
pub const PINS: usize = 16;
/// Pin names in package order (pins 1–3, 5, 6, 10–20).
pub const PIN_NAMES: [&str; PINS] = [
    "PD4", "PD5", "PD6", "PA1", "PA2", "PA3", "PB5", "PB4", "PC3", "PC4", "PC5", "PC6", "PC7",
    "PD1", "PD2", "PD3",
];
/// (port, bit) of each pin; ports A to D are 0 to 3.
pub(crate) const PADS: [(usize, u8); PINS] = [
    (3, 4),
    (3, 5),
    (3, 6),
    (0, 1),
    (0, 2),
    (0, 3),
    (1, 5),
    (1, 4),
    (2, 3),
    (2, 4),
    (2, 5),
    (2, 6),
    (2, 7),
    (3, 1),
    (3, 2),
    (3, 3),
];

/// What a pin does to its net.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Drive {
    /// Output Low.
    Low,
    /// Output High.
    High,
    /// Input, or a released open-drain output, with the weak pull-up.
    PullUp,
    /// High impedance.
    Float,
}

/// A peripheral's signal on a pin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Signal {
    /// Channel of a timer (1 or 2).
    Channel(u8, u8),
    /// Complementary channel of TIM1.
    ChannelN(u8),
    Tx,
    Rx,
    Sck,
    Mosi,
    Miso,
    Scl,
    Sda,
    Beep,
}

/// Index of the pin at (port, bit).
const fn pin(port: usize, bit: u8) -> usize {
    let mut k = 0;
    while PADS[k].0 != port || PADS[k].1 != bit {
        k += 1;
    }
    k
}

/// The pins at the bits `bits` of port `port`, as a set.
pub(crate) fn pins_at(port: usize, bits: u8) -> u32 {
    /// One set for each port and bit; 0 where there is no pin.
    const SETS: [[u32; 8]; 6] = {
        let (mut sets, mut k) = ([[0; 8]; 6], 0);
        while k < PINS {
            sets[PADS[k].0][PADS[k].1 as usize] = 1 << k;
            k += 1;
        }
        sets
    };
    (0..8)
        .filter(|b| bits >> b & 1 != 0)
        .fold(0, |all, b| all | SETS[port][b])
}

/// The pin of `signal` under the remap bits AFR7 to AFR0 of option byte 2.
/// A remap takes the pin's default function away (DS7147 §5.3).
pub(crate) fn pin_of(signal: Signal, afr: u8) -> Option<usize> {
    let on = |k: u8| afr >> k & 1 != 0;
    Some(match signal {
        Signal::Channel(1, 1) if on(0) => pin(2, 6),
        Signal::Channel(1, 2) if on(0) => pin(2, 7),
        // PC3 and PC4 carry one function each at a time.
        Signal::Channel(1, 3) if !on(3) && !on(7) => pin(2, 3),
        Signal::Channel(1, 4) if !on(7) => pin(2, 4),
        Signal::ChannelN(1) if on(7) => pin(2, 3),
        Signal::ChannelN(2) if on(7) => pin(2, 4),
        Signal::Channel(2, 1) if on(0) => pin(2, 5),
        Signal::Channel(2, 1) => pin(3, 4),
        Signal::Channel(2, 2) => pin(3, 3),
        Signal::Channel(2, 3) if on(1) => pin(3, 2),
        Signal::Channel(2, 3) => pin(0, 3),
        Signal::Tx => pin(3, 5),
        Signal::Rx => pin(3, 6),
        Signal::Sck if !on(0) => pin(2, 5),
        Signal::Mosi if !on(0) => pin(2, 6),
        Signal::Miso if !on(0) => pin(2, 7),
        Signal::Scl => pin(1, 4),
        Signal::Sda => pin(1, 5),
        Signal::Beep => pin(3, 4),
        _ => return None,
    })
}

/// The pin of analog input `channel`.
pub(crate) fn analog_pin(channel: u8) -> Option<usize> {
    match channel {
        2 => Some(pin(2, 4)),
        3 => Some(pin(3, 2)),
        4 => Some(pin(3, 3)),
        5 => Some(pin(3, 5)),
        6 => Some(pin(3, 6)),
        _ => None,
    }
}

/// Registers of a port.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Port {
    /// ODR, (IDR, unused), DDR, CR1, CR2.
    pub regs: [u8; 5],
}

impl Port {
    fn bit(self, register: usize, b: u8) -> bool {
        self.regs[register] >> b & 1 != 0
    }

    /// Whether bit `b` is an input with its external interrupt on.
    pub fn interrupts(self, b: u8) -> bool {
        !self.bit(2, b) && self.bit(4, b)
    }

    /// What pad `b` drives. `level`: the output of a peripheral that has
    /// taken the pin, and whether that output is push-pull whatever CR1
    /// says; `open`: a true open-drain pad (PB4, PB5).
    pub fn drive(self, b: u8, level: Option<(bool, bool)>, open: bool) -> Drive {
        let (on, push_pull) = match level {
            Some((on, push_pull)) => (on, push_pull || self.bit(3, b)),
            None if self.bit(2, b) => (self.bit(0, b), self.bit(3, b)),
            None if self.bit(3, b) && !open => return Drive::PullUp,
            None => return Drive::Float,
        };
        match on {
            false => Drive::Low,
            true if push_pull && !open => Drive::High,
            true => Drive::Float,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_by_port_and_bit() {
        assert_eq!(pins_at(3, 1 << 4), 1); // PD4 is the first pin
        assert_eq!(pins_at(3, 1 << 3 | 1 << 1), 1 << 15 | 1 << 13);
        assert_eq!(pins_at(1, 0xcf), 0); // of port B only bits 4 and 5 are out
        let all = (0..6).fold(0, |a, p| a | pins_at(p, 0xff));
        assert_eq!(all, (1 << PINS) - 1);
    }
}
