//! GPIO ports and pin functions: the F1 port (CRL/CRH, alternate functions
//! chosen by the enabled peripheral and AFIO remaps) and the F4 port
//! (MODER/OTYPER/PUPDR, alternate function numbers in AFRL/AFRH).

use crate::chip::Family;

/// What a pin does to its node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Drive {
    /// Output Low.
    Low,
    /// Output High.
    High,
    /// Input (or released open-drain output) with the internal pull-up.
    PullUp,
    /// Input with the internal pull-down.
    PullDown,
    /// High impedance.
    Float,
}

/// Internal pull resistor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Pull {
    None,
    Up,
    Down,
}

impl Pull {
    fn drive(self) -> Drive {
        match self {
            Pull::None => Drive::Float,
            Pull::Up => Drive::PullUp,
            Pull::Down => Drive::PullDown,
        }
    }
}

/// Configuration of one pin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mode {
    Input(Pull),
    Analog,
    Output { od: bool, pull: Pull },
    Alt { od: bool, pull: Pull, af: u8 },
}

impl Mode {
    /// The drive of a pin in this mode, given the output level it should
    /// show (`None`: no peripheral drives an alternate-function pin).
    pub fn drive(self, level: Option<bool>) -> Drive {
        match self {
            Mode::Input(p) => p.drive(),
            Mode::Analog => Drive::Float,
            Mode::Output { od, pull } | Mode::Alt { od, pull, .. } => match level {
                Some(false) => Drive::Low,
                Some(true) if !od => Drive::High,
                _ => pull.drive(),
            },
        }
    }
}

/// A GPIO port's registers.
#[derive(Debug, Clone)]
pub(crate) struct Port {
    /// F1: CRL, CRH, IDR, ODR, -, -, LCKR. F4: MODER, OTYPER, OSPEEDR,
    /// PUPDR, IDR, ODR, -, LCKR, AFRL, AFRH.
    pub r: [u32; 10],
}

impl Port {
    pub fn new(family: Family, index: usize) -> Self {
        let mut r = [0; 10];
        match family {
            Family::F1 => {
                r[0] = 0x4444_4444;
                r[1] = 0x4444_4444;
            }
            Family::F4 => match index {
                // Debug pins after reset: PA13 (SWDIO, pull-up), PA14
                // (SWCLK, pull-down), PA15 (JTDI, pull-up), PB3, PB4 (pull-up).
                0 => {
                    r[0] = 0xa800_0000;
                    r[2] = 0x0c00_0000;
                    r[3] = 0x6400_0000;
                }
                1 => {
                    r[0] = 0x0000_0280;
                    r[2] = 0x0000_00c0;
                    r[3] = 0x0000_0100;
                }
                _ => {}
            },
        }
        Self { r }
    }

    pub fn odr(&self, family: Family) -> u32 {
        self.r[if family == Family::F1 { 3 } else { 5 }]
    }

    pub fn set_odr(&mut self, family: Family, v: u32) {
        self.r[if family == Family::F1 { 3 } else { 5 }] = v & 0xffff;
    }

    /// Mode of pin `b`.
    pub fn mode(&self, family: Family, b: u32) -> Mode {
        match family {
            Family::F1 => {
                let cfg = self.r[(b / 8) as usize] >> (4 * (b % 8)) & 15;
                let (mode, cnf) = (cfg & 3, cfg >> 2);
                if mode == 0 {
                    match cnf {
                        0 => Mode::Analog,
                        2 => Mode::Input(if self.r[3] >> b & 1 != 0 {
                            Pull::Up
                        } else {
                            Pull::Down
                        }),
                        _ => Mode::Input(Pull::None),
                    }
                } else if cnf & 2 == 0 {
                    Mode::Output {
                        od: cnf & 1 != 0,
                        pull: Pull::None,
                    }
                } else {
                    Mode::Alt {
                        od: cnf & 1 != 0,
                        pull: Pull::None,
                        af: 0,
                    }
                }
            }
            Family::F4 => {
                let pull = match self.r[3] >> (2 * b) & 3 {
                    1 => Pull::Up,
                    2 => Pull::Down,
                    _ => Pull::None,
                };
                let od = self.r[1] >> b & 1 != 0;
                match self.r[0] >> (2 * b) & 3 {
                    0 => Mode::Input(pull),
                    1 => Mode::Output { od, pull },
                    2 => Mode::Alt {
                        od,
                        pull,
                        af: (self.r[8 + (b / 8) as usize] >> (4 * (b % 8)) & 15) as u8,
                    },
                    _ => Mode::Analog,
                }
            }
        }
    }
}

/// A peripheral signal on a pin. Numbers are the peripheral instance
/// (USART1 = 1) and the timer channel (1–4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Sig {
    Tx(u8),
    Rx(u8),
    Sck(u8),
    Miso(u8),
    Mosi(u8),
    Nss(u8),
    Scl(u8),
    Sda(u8),
    Ch(u8, u8),
    ChN(u8, u8),
}

/// Pin number of port `p`, bit `b`.
pub(crate) const fn pin(p: u8, b: u8) -> u8 {
    p * 16 + b
}

const A: u8 = 0;
const B: u8 = 1;
const C: u8 = 2;

/// F1 alternate functions: (pin, signal, remap register field, value).
/// The field is (shift, width) in AFIO_MAPR; `None` means not remappable.
type F1Map = (u8, Sig, Option<(u32, u32, u32)>);

/// STM32F103 pin functions (RM0008 §9.3, datasheet table 5), for the pins
/// of the 48-pin package.
pub(crate) const F1_MAP: &[F1Map] = &[
    // USART1: remap bit 2.
    (pin(A, 9), Sig::Tx(1), Some((2, 1, 0))),
    (pin(A, 10), Sig::Rx(1), Some((2, 1, 0))),
    (pin(B, 6), Sig::Tx(1), Some((2, 1, 1))),
    (pin(B, 7), Sig::Rx(1), Some((2, 1, 1))),
    (pin(A, 2), Sig::Tx(2), Some((3, 1, 0))),
    (pin(A, 3), Sig::Rx(2), Some((3, 1, 0))),
    (pin(B, 10), Sig::Tx(3), Some((4, 2, 0))),
    (pin(B, 11), Sig::Rx(3), Some((4, 2, 0))),
    // SPI1: remap bit 0.
    (pin(A, 4), Sig::Nss(1), Some((0, 1, 0))),
    (pin(A, 5), Sig::Sck(1), Some((0, 1, 0))),
    (pin(A, 6), Sig::Miso(1), Some((0, 1, 0))),
    (pin(A, 7), Sig::Mosi(1), Some((0, 1, 0))),
    (pin(A, 15), Sig::Nss(1), Some((0, 1, 1))),
    (pin(B, 3), Sig::Sck(1), Some((0, 1, 1))),
    (pin(B, 4), Sig::Miso(1), Some((0, 1, 1))),
    (pin(B, 5), Sig::Mosi(1), Some((0, 1, 1))),
    (pin(B, 12), Sig::Nss(2), None),
    (pin(B, 13), Sig::Sck(2), None),
    (pin(B, 14), Sig::Miso(2), None),
    (pin(B, 15), Sig::Mosi(2), None),
    // I2C1: remap bit 1.
    (pin(B, 6), Sig::Scl(1), Some((1, 1, 0))),
    (pin(B, 7), Sig::Sda(1), Some((1, 1, 0))),
    (pin(B, 8), Sig::Scl(1), Some((1, 1, 1))),
    (pin(B, 9), Sig::Sda(1), Some((1, 1, 1))),
    (pin(B, 10), Sig::Scl(2), None),
    (pin(B, 11), Sig::Sda(2), None),
    // TIM1: remap bits 7:6 (00 and 01 use these pins).
    (pin(A, 8), Sig::Ch(1, 1), None),
    (pin(A, 9), Sig::Ch(1, 2), None),
    (pin(A, 10), Sig::Ch(1, 3), None),
    (pin(A, 11), Sig::Ch(1, 4), None),
    (pin(B, 13), Sig::ChN(1, 1), Some((6, 2, 0))),
    (pin(B, 14), Sig::ChN(1, 2), Some((6, 2, 0))),
    (pin(B, 15), Sig::ChN(1, 3), Some((6, 2, 0))),
    (pin(A, 7), Sig::ChN(1, 1), Some((6, 2, 1))),
    (pin(B, 0), Sig::ChN(1, 2), Some((6, 2, 1))),
    (pin(B, 1), Sig::ChN(1, 3), Some((6, 2, 1))),
    // TIM2: remap bits 9:8 (CH1/2: x0 PA0/PA1, x1 PA15/PB3; CH3/4: 0x
    // PA2/PA3, 1x PB10/PB11).
    (pin(A, 0), Sig::Ch(2, 1), Some((8, 1, 0))),
    (pin(A, 1), Sig::Ch(2, 2), Some((8, 1, 0))),
    (pin(A, 15), Sig::Ch(2, 1), Some((8, 1, 1))),
    (pin(B, 3), Sig::Ch(2, 2), Some((8, 1, 1))),
    (pin(A, 2), Sig::Ch(2, 3), Some((9, 1, 0))),
    (pin(A, 3), Sig::Ch(2, 4), Some((9, 1, 0))),
    (pin(B, 10), Sig::Ch(2, 3), Some((9, 1, 1))),
    (pin(B, 11), Sig::Ch(2, 4), Some((9, 1, 1))),
    // TIM3: remap bits 11:10 (00 PA6/PA7/PB0/PB1, 10 PB4/PB5/PB0/PB1).
    (pin(A, 6), Sig::Ch(3, 1), Some((10, 2, 0))),
    (pin(A, 7), Sig::Ch(3, 2), Some((10, 2, 0))),
    (pin(B, 4), Sig::Ch(3, 1), Some((10, 2, 2))),
    (pin(B, 5), Sig::Ch(3, 2), Some((10, 2, 2))),
    (pin(B, 0), Sig::Ch(3, 3), None),
    (pin(B, 1), Sig::Ch(3, 4), None),
    // TIM4: remap bit 12 moves to port D (not on the 48-pin package).
    (pin(B, 6), Sig::Ch(4, 1), Some((12, 1, 0))),
    (pin(B, 7), Sig::Ch(4, 2), Some((12, 1, 0))),
    (pin(B, 8), Sig::Ch(4, 3), Some((12, 1, 0))),
    (pin(B, 9), Sig::Ch(4, 4), Some((12, 1, 0))),
];

/// STM32F401 pin functions (datasheet DS9716 table 9), for the pins of
/// the 48-pin package: (pin, AF number, signal).
pub(crate) const F4_MAP: &[(u8, u8, Sig)] = &[
    (pin(A, 0), 1, Sig::Ch(2, 1)),
    (pin(A, 0), 2, Sig::Ch(5, 1)),
    (pin(A, 1), 1, Sig::Ch(2, 2)),
    (pin(A, 1), 2, Sig::Ch(5, 2)),
    (pin(A, 2), 1, Sig::Ch(2, 3)),
    (pin(A, 2), 2, Sig::Ch(5, 3)),
    (pin(A, 2), 3, Sig::Ch(9, 1)),
    (pin(A, 2), 7, Sig::Tx(2)),
    (pin(A, 3), 1, Sig::Ch(2, 4)),
    (pin(A, 3), 2, Sig::Ch(5, 4)),
    (pin(A, 3), 3, Sig::Ch(9, 2)),
    (pin(A, 3), 7, Sig::Rx(2)),
    (pin(A, 4), 5, Sig::Nss(1)),
    (pin(A, 4), 6, Sig::Nss(3)),
    (pin(A, 5), 1, Sig::Ch(2, 1)),
    (pin(A, 5), 5, Sig::Sck(1)),
    (pin(A, 6), 2, Sig::Ch(3, 1)),
    (pin(A, 6), 5, Sig::Miso(1)),
    (pin(A, 7), 1, Sig::ChN(1, 1)),
    (pin(A, 7), 2, Sig::Ch(3, 2)),
    (pin(A, 7), 5, Sig::Mosi(1)),
    (pin(A, 8), 1, Sig::Ch(1, 1)),
    (pin(A, 8), 4, Sig::Scl(3)),
    (pin(A, 9), 1, Sig::Ch(1, 2)),
    (pin(A, 9), 7, Sig::Tx(1)),
    (pin(A, 10), 1, Sig::Ch(1, 3)),
    (pin(A, 10), 7, Sig::Rx(1)),
    (pin(A, 11), 1, Sig::Ch(1, 4)),
    (pin(A, 11), 8, Sig::Tx(6)),
    (pin(A, 12), 8, Sig::Rx(6)),
    (pin(A, 15), 1, Sig::Ch(2, 1)),
    (pin(A, 15), 5, Sig::Nss(1)),
    (pin(A, 15), 6, Sig::Nss(3)),
    (pin(B, 0), 1, Sig::ChN(1, 2)),
    (pin(B, 0), 2, Sig::Ch(3, 3)),
    (pin(B, 1), 1, Sig::ChN(1, 3)),
    (pin(B, 1), 2, Sig::Ch(3, 4)),
    (pin(B, 3), 1, Sig::Ch(2, 2)),
    (pin(B, 3), 5, Sig::Sck(1)),
    (pin(B, 3), 6, Sig::Sck(3)),
    (pin(B, 3), 9, Sig::Sda(2)),
    (pin(B, 4), 2, Sig::Ch(3, 1)),
    (pin(B, 4), 5, Sig::Miso(1)),
    (pin(B, 4), 6, Sig::Miso(3)),
    (pin(B, 4), 9, Sig::Sda(3)),
    (pin(B, 5), 2, Sig::Ch(3, 2)),
    (pin(B, 5), 5, Sig::Mosi(1)),
    (pin(B, 5), 6, Sig::Mosi(3)),
    (pin(B, 6), 2, Sig::Ch(4, 1)),
    (pin(B, 6), 4, Sig::Scl(1)),
    (pin(B, 6), 7, Sig::Tx(1)),
    (pin(B, 7), 2, Sig::Ch(4, 2)),
    (pin(B, 7), 4, Sig::Sda(1)),
    (pin(B, 7), 7, Sig::Rx(1)),
    (pin(B, 8), 2, Sig::Ch(4, 3)),
    (pin(B, 8), 3, Sig::Ch(10, 1)),
    (pin(B, 8), 4, Sig::Scl(1)),
    (pin(B, 9), 2, Sig::Ch(4, 4)),
    (pin(B, 9), 3, Sig::Ch(11, 1)),
    (pin(B, 9), 4, Sig::Sda(1)),
    (pin(B, 9), 5, Sig::Nss(2)),
    (pin(B, 10), 1, Sig::Ch(2, 3)),
    (pin(B, 10), 4, Sig::Scl(2)),
    (pin(B, 10), 5, Sig::Sck(2)),
    (pin(B, 12), 5, Sig::Nss(2)),
    (pin(B, 13), 1, Sig::ChN(1, 1)),
    (pin(B, 13), 5, Sig::Sck(2)),
    (pin(B, 14), 1, Sig::ChN(1, 2)),
    (pin(B, 14), 5, Sig::Miso(2)),
    (pin(B, 15), 1, Sig::ChN(1, 3)),
    (pin(B, 15), 5, Sig::Mosi(2)),
];

/// The F1 signals of pin `p` under AFIO_MAPR `mapr`.
pub(crate) fn f1_signals(p: u8, mapr: u32) -> impl Iterator<Item = Sig> {
    F1_MAP.iter().filter_map(move |&(q, s, remap)| {
        let on = remap.map_or(true, |(shift, width, value)| {
            let field = mapr >> shift & ((1 << width) - 1);
            // TIM2 and TIM3 partial remaps share a field: match the bit
            // that moves these pins.
            field == value
        });
        (q == p && on).then_some(s)
    })
}

/// The F4 signal of pin `p` with alternate function `af`.
pub(crate) fn f4_signal(p: u8, af: u8) -> Option<Sig> {
    F4_MAP.iter().find(|e| e.0 == p && e.1 == af).map(|e| e.2)
}

/// Pins of the 48-pin packages: PA0–15, PB0–15 (no PB11 on the F401),
/// PC13–15.
pub(crate) fn package_pins(family: Family) -> Vec<u8> {
    let mut v: Vec<u8> = (0..16).map(|b| pin(A, b)).collect();
    v.extend(
        (0..16)
            .filter(|&b| family == Family::F1 || b != 11)
            .map(|b| pin(B, b)),
    );
    v.extend((13..16).map(|b| pin(C, b)));
    v
}

/// Name of pin number `p` ("PA0").
pub(crate) fn pin_name(p: u8) -> String {
    format!("P{}{}", (b'A' + p / 16) as char, p % 16)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f1_remaps_choose_pins() {
        let usart1: Vec<Sig> = f1_signals(pin(A, 9), 0).collect();
        assert_eq!(usart1, vec![Sig::Tx(1), Sig::Ch(1, 2)]);
        assert!(f1_signals(pin(B, 6), 0).any(|s| s == Sig::Scl(1)));
        assert!(f1_signals(pin(B, 6), 4).any(|s| s == Sig::Tx(1)));
        assert!(f1_signals(pin(B, 8), 2).any(|s| s == Sig::Scl(1)));
        // TIM2 full remap (11): CH1 on PA15, CH3 on PB10.
        assert!(f1_signals(pin(A, 15), 3 << 8).any(|s| s == Sig::Ch(2, 1)));
        assert!(f1_signals(pin(B, 10), 3 << 8).any(|s| s == Sig::Ch(2, 3)));
        assert!(!f1_signals(pin(A, 0), 3 << 8).any(|s| s == Sig::Ch(2, 1)));
    }

    #[test]
    fn modes_and_drives() {
        let mut port = Port::new(Family::F1, 0);
        assert_eq!(port.mode(Family::F1, 0), Mode::Input(Pull::None));
        // PA5 output push-pull 2 MHz, PA6 input pull-up, PA9 AF push-pull.
        port.r[0] = 0x4844_4444 & !(0xf << 20) | 0x2 << 20;
        port.r[3] = 1 << 6;
        port.r[1] = 0x4444_44b4;
        assert_eq!(port.mode(Family::F1, 5).drive(Some(true)), Drive::High);
        assert_eq!(port.mode(Family::F1, 6), Mode::Input(Pull::Up));
        assert!(matches!(
            port.mode(Family::F1, 9),
            Mode::Alt { od: false, .. }
        ));
        let f4 = Port::new(Family::F4, 0);
        assert!(matches!(
            f4.mode(Family::F4, 13),
            Mode::Alt {
                pull: Pull::Up,
                af: 0,
                ..
            }
        ));
        assert_eq!(f4.mode(Family::F4, 14).drive(None), Drive::PullDown);
        assert_eq!(package_pins(Family::F4).len(), 34);
        assert_eq!(pin_name(pin(C, 13)), "PC13");
    }
}
