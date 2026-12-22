//! GPIO ports and pin functions: the F1 port (CRL/CRH, alternate functions
//! chosen by the enabled peripheral and AFIO remaps) and the F4 port
//! (MODER/OTYPER/PUPDR, alternate function numbers in AFRL/AFRH), which the
//! PY32 shares (plus BRR). The CH32V003 has the F1's port with 8 pins and
//! its own remaps.

use crate::chip::{Family, Package};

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

impl Drive {
    /// What two pads do to the package pin they share. Pads that drive
    /// against each other, or pull both ways, are assumed to end Low.
    pub(crate) fn with(self, other: Self) -> Self {
        use Drive::{Float, High, Low, PullDown, PullUp};
        [Low, High, PullDown, PullUp]
            .into_iter()
            .find(|&d| self == d || other == d)
            .unwrap_or(Float)
    }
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
    pub regs: [u32; 10],
}

impl Port {
    pub fn new(family: Family, index: usize) -> Self {
        let mut r = [0; 10];
        match family {
            Family::F1 | Family::Ch32 => {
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
            // PY32F002A: pins start analog, except PA13 (SWDIO, pull-up)
            // and PA14 (SWCLK, pull-down).
            Family::Py32 => {
                r[0] = 0xffff_ffff;
                if index == 0 {
                    r[0] = 0xebff_ffff;
                    r[2] = 0x0c00_0000;
                    r[3] = 0x2400_0000;
                }
            }
        }
        Self { regs: r }
    }

    pub fn odr(&self, family: Family) -> u32 {
        self.regs[if family.f1_like() { 3 } else { 5 }]
    }

    pub fn set_odr(&mut self, family: Family, v: u32) {
        self.regs[if family.f1_like() { 3 } else { 5 }] = v & 0xffff;
    }

    /// Mode of pin `b`.
    pub fn mode(&self, family: Family, b: u32) -> Mode {
        match family {
            Family::F1 | Family::Ch32 => {
                let cfg = self.regs[(b / 8) as usize] >> (4 * (b % 8)) & 15;
                let (mode, cnf) = (cfg & 3, cfg >> 2);
                if mode == 0 {
                    match cnf {
                        0 => Mode::Analog,
                        2 => Mode::Input(if self.regs[3] >> b & 1 != 0 {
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
            Family::F4 | Family::Py32 => {
                let pull = match self.regs[3] >> (2 * b) & 3 {
                    1 => Pull::Up,
                    2 => Pull::Down,
                    _ => Pull::None,
                };
                let od = self.regs[1] >> b & 1 != 0;
                match self.regs[0] >> (2 * b) & 3 {
                    0 => Mode::Input(pull),
                    1 => Mode::Output { od, pull },
                    2 => Mode::Alt {
                        od,
                        pull,
                        af: (self.regs[8 + (b / 8) as usize] >> (4 * (b % 8)) & 15) as u8,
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
const D: u8 = 3;
const F: u8 = 5;
const H: u8 = 7;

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

/// STM32F446 pin functions (datasheet DS10693 Rev 11 table 11), for the
/// pins of the 64-pin package.
const F446_MAP: &[(u8, u8, Sig)] = &[
    (pin(A, 0), 1, Sig::Ch(2, 1)),
    (pin(A, 0), 2, Sig::Ch(5, 1)),
    (pin(A, 0), 8, Sig::Tx(4)),
    (pin(A, 1), 1, Sig::Ch(2, 2)),
    (pin(A, 1), 2, Sig::Ch(5, 2)),
    (pin(A, 1), 8, Sig::Rx(4)),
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
    (pin(A, 5), 3, Sig::ChN(8, 1)),
    (pin(A, 5), 5, Sig::Sck(1)),
    (pin(A, 6), 2, Sig::Ch(3, 1)),
    (pin(A, 6), 5, Sig::Miso(1)),
    (pin(A, 6), 9, Sig::Ch(13, 1)),
    (pin(A, 7), 1, Sig::ChN(1, 1)),
    (pin(A, 7), 2, Sig::Ch(3, 2)),
    (pin(A, 7), 3, Sig::ChN(8, 1)),
    (pin(A, 7), 5, Sig::Mosi(1)),
    (pin(A, 7), 9, Sig::Ch(14, 1)),
    (pin(A, 8), 1, Sig::Ch(1, 1)),
    (pin(A, 8), 4, Sig::Scl(3)),
    (pin(A, 9), 1, Sig::Ch(1, 2)),
    (pin(A, 9), 5, Sig::Sck(2)),
    (pin(A, 9), 7, Sig::Tx(1)),
    (pin(A, 10), 1, Sig::Ch(1, 3)),
    (pin(A, 10), 7, Sig::Rx(1)),
    (pin(A, 11), 1, Sig::Ch(1, 4)),
    (pin(A, 15), 1, Sig::Ch(2, 1)),
    (pin(A, 15), 5, Sig::Nss(1)),
    (pin(A, 15), 6, Sig::Nss(3)),
    (pin(B, 0), 1, Sig::ChN(1, 2)),
    (pin(B, 0), 2, Sig::Ch(3, 3)),
    (pin(B, 0), 3, Sig::ChN(8, 2)),
    (pin(B, 0), 7, Sig::Mosi(3)),
    (pin(B, 1), 1, Sig::ChN(1, 3)),
    (pin(B, 1), 2, Sig::Ch(3, 4)),
    (pin(B, 1), 3, Sig::ChN(8, 3)),
    (pin(B, 2), 1, Sig::Ch(2, 4)),
    (pin(B, 2), 7, Sig::Mosi(3)),
    (pin(B, 3), 1, Sig::Ch(2, 2)),
    (pin(B, 3), 4, Sig::Sda(2)),
    (pin(B, 3), 5, Sig::Sck(1)),
    (pin(B, 3), 6, Sig::Sck(3)),
    (pin(B, 4), 2, Sig::Ch(3, 1)),
    (pin(B, 4), 4, Sig::Sda(3)),
    (pin(B, 4), 5, Sig::Miso(1)),
    (pin(B, 4), 6, Sig::Miso(3)),
    (pin(B, 4), 7, Sig::Nss(2)),
    (pin(B, 5), 2, Sig::Ch(3, 2)),
    (pin(B, 5), 5, Sig::Mosi(1)),
    (pin(B, 5), 6, Sig::Mosi(3)),
    (pin(B, 6), 2, Sig::Ch(4, 1)),
    (pin(B, 6), 4, Sig::Scl(1)),
    (pin(B, 6), 7, Sig::Tx(1)),
    (pin(B, 7), 2, Sig::Ch(4, 2)),
    (pin(B, 7), 4, Sig::Sda(1)),
    (pin(B, 7), 7, Sig::Rx(1)),
    (pin(B, 8), 1, Sig::Ch(2, 1)),
    (pin(B, 8), 2, Sig::Ch(4, 3)),
    (pin(B, 8), 3, Sig::Ch(10, 1)),
    (pin(B, 8), 4, Sig::Scl(1)),
    (pin(B, 9), 1, Sig::Ch(2, 2)),
    (pin(B, 9), 2, Sig::Ch(4, 4)),
    (pin(B, 9), 3, Sig::Ch(11, 1)),
    (pin(B, 9), 4, Sig::Sda(1)),
    (pin(B, 9), 5, Sig::Nss(2)),
    (pin(B, 10), 1, Sig::Ch(2, 3)),
    (pin(B, 10), 4, Sig::Scl(2)),
    (pin(B, 10), 5, Sig::Sck(2)),
    (pin(B, 10), 7, Sig::Tx(3)),
    (pin(B, 12), 5, Sig::Nss(2)),
    (pin(B, 13), 1, Sig::ChN(1, 1)),
    (pin(B, 13), 5, Sig::Sck(2)),
    (pin(B, 14), 1, Sig::ChN(1, 2)),
    (pin(B, 14), 3, Sig::ChN(8, 2)),
    (pin(B, 14), 5, Sig::Miso(2)),
    (pin(B, 14), 9, Sig::Ch(12, 1)),
    (pin(B, 15), 1, Sig::ChN(1, 3)),
    (pin(B, 15), 3, Sig::ChN(8, 3)),
    (pin(B, 15), 5, Sig::Mosi(2)),
    (pin(B, 15), 9, Sig::Ch(12, 2)),
    (pin(C, 1), 5, Sig::Mosi(3)),
    (pin(C, 1), 7, Sig::Mosi(2)),
    (pin(C, 2), 5, Sig::Miso(2)),
    (pin(C, 3), 5, Sig::Mosi(2)),
    (pin(C, 5), 7, Sig::Rx(3)),
    (pin(C, 6), 2, Sig::Ch(3, 1)),
    (pin(C, 6), 3, Sig::Ch(8, 1)),
    (pin(C, 6), 8, Sig::Tx(6)),
    (pin(C, 7), 2, Sig::Ch(3, 2)),
    (pin(C, 7), 3, Sig::Ch(8, 2)),
    (pin(C, 7), 5, Sig::Sck(2)),
    (pin(C, 7), 8, Sig::Rx(6)),
    (pin(C, 8), 2, Sig::Ch(3, 3)),
    (pin(C, 8), 3, Sig::Ch(8, 3)),
    (pin(C, 9), 2, Sig::Ch(3, 4)),
    (pin(C, 9), 3, Sig::Ch(8, 4)),
    (pin(C, 9), 4, Sig::Sda(3)),
    (pin(C, 10), 6, Sig::Sck(3)),
    (pin(C, 10), 7, Sig::Tx(3)),
    (pin(C, 10), 8, Sig::Tx(4)),
    (pin(C, 11), 6, Sig::Miso(3)),
    (pin(C, 11), 7, Sig::Rx(3)),
    (pin(C, 11), 8, Sig::Rx(4)),
    (pin(C, 12), 4, Sig::Sda(2)),
    (pin(C, 12), 6, Sig::Mosi(3)),
    (pin(C, 12), 8, Sig::Tx(5)),
    (pin(D, 2), 8, Sig::Rx(5)),
];

/// PY32F002A pin functions (datasheet Rev0.1 table "Port A/B/F alternate
/// functions"), for the pins of the 20-pin package: (pin, AF number,
/// signal).
pub(crate) const PY32_MAP: &[(u8, u8, Sig)] = &[
    (pin(A, 0), 10, Sig::Miso(1)),
    (pin(A, 0), 13, Sig::Ch(1, 3)),
    (pin(A, 0), 14, Sig::ChN(1, 1)),
    (pin(A, 1), 0, Sig::Sck(1)),
    (pin(A, 1), 10, Sig::Mosi(1)),
    (pin(A, 1), 13, Sig::Ch(1, 4)),
    (pin(A, 1), 14, Sig::ChN(1, 2)),
    (pin(A, 2), 0, Sig::Mosi(1)),
    (pin(A, 2), 1, Sig::Tx(1)),
    (pin(A, 2), 10, Sig::Sck(1)),
    (pin(A, 2), 12, Sig::Sda(1)),
    (pin(A, 3), 1, Sig::Rx(1)),
    (pin(A, 3), 10, Sig::Mosi(1)),
    (pin(A, 3), 12, Sig::Scl(1)),
    (pin(A, 3), 13, Sig::Ch(1, 1)),
    (pin(A, 4), 0, Sig::Nss(1)),
    (pin(A, 5), 0, Sig::Sck(1)),
    (pin(A, 6), 0, Sig::Miso(1)),
    (pin(A, 7), 0, Sig::Mosi(1)),
    (pin(A, 7), 2, Sig::ChN(1, 1)),
    (pin(A, 7), 8, Sig::Tx(1)),
    (pin(A, 7), 10, Sig::Miso(1)),
    (pin(A, 7), 12, Sig::Sda(1)),
    (pin(A, 13), 8, Sig::Rx(1)),
    (pin(A, 13), 10, Sig::Miso(1)),
    (pin(A, 13), 13, Sig::Ch(1, 2)),
    (pin(A, 14), 1, Sig::Tx(1)),
    (pin(B, 0), 0, Sig::Nss(1)),
    (pin(B, 0), 2, Sig::ChN(1, 2)),
    (pin(B, 1), 2, Sig::ChN(1, 3)),
    (pin(B, 2), 0, Sig::Rx(1)),
    (pin(B, 3), 0, Sig::Sck(1)),
    (pin(B, 3), 1, Sig::Ch(1, 2)),
    (pin(B, 6), 0, Sig::Tx(1)),
    (pin(B, 6), 1, Sig::Ch(1, 3)),
    (pin(B, 6), 6, Sig::Scl(1)),
    (pin(F, 0), 8, Sig::Rx(1)),
    (pin(F, 0), 12, Sig::Sda(1)),
    (pin(F, 1), 8, Sig::Tx(1)),
    (pin(F, 1), 10, Sig::Nss(1)),
    (pin(F, 1), 12, Sig::Scl(1)),
];

/// CH32V003 pin functions (reference manual V1.9, tables 7-8 to 7-12):
/// (signal, the peripheral's remap field, its pin at each value of it).
const CH32_MAP: &[(Sig, Remap, [u8; 4])] = {
    use Remap::{I2c, Spi, Tim1, Tim2, Usart};
    // Pins by port and bit.
    const PA1: u8 = pin(A, 1);
    const PA2: u8 = pin(A, 2);
    const PC0: u8 = pin(C, 0);
    const PC1: u8 = pin(C, 1);
    const PC2: u8 = pin(C, 2);
    const PC3: u8 = pin(C, 3);
    const PC4: u8 = pin(C, 4);
    const PC5: u8 = pin(C, 5);
    const PC6: u8 = pin(C, 6);
    const PC7: u8 = pin(C, 7);
    const PD0: u8 = pin(D, 0);
    const PD1: u8 = pin(D, 1);
    const PD2: u8 = pin(D, 2);
    const PD3: u8 = pin(D, 3);
    const PD4: u8 = pin(D, 4);
    const PD5: u8 = pin(D, 5);
    const PD6: u8 = pin(D, 6);
    const PD7: u8 = pin(D, 7);
    &[
        (Sig::Ch(1, 1), Tim1, [PD2, PC6, PD2, PC4]),
        (Sig::Ch(1, 2), Tim1, [PA1, PC7, PA1, PC7]),
        (Sig::Ch(1, 3), Tim1, [PC3, PC0, PC3, PC5]),
        (Sig::Ch(1, 4), Tim1, [PC4, PD3, PC4, PD4]),
        (Sig::ChN(1, 1), Tim1, [PD0, PC3, PD0, PC3]),
        (Sig::ChN(1, 2), Tim1, [PA2, PC4, PA2, PD2]),
        (Sig::ChN(1, 3), Tim1, [PD1, PD1, PD1, PC6]),
        (Sig::Ch(2, 1), Tim2, [PD4, PC5, PC1, PC1]),
        (Sig::Ch(2, 2), Tim2, [PD3, PC2, PD3, PC7]),
        (Sig::Ch(2, 3), Tim2, [PC0, PD2, PC0, PD6]),
        (Sig::Ch(2, 4), Tim2, [PD7, PC1, PD7, PD5]),
        (Sig::Tx(1), Usart, [PD5, PD0, PD6, PC0]),
        (Sig::Rx(1), Usart, [PD6, PD1, PD5, PC1]),
        (Sig::Nss(1), Spi, [PC1, PC0, PC1, PC0]),
        (Sig::Sck(1), Spi, [PC5; 4]),
        (Sig::Miso(1), Spi, [PC7; 4]),
        (Sig::Mosi(1), Spi, [PC6; 4]),
        (Sig::Scl(1), I2c, [PC2, PD1, PC5, PC5]),
        (Sig::Sda(1), I2c, [PC1, PD0, PC6, PC6]),
    ]
};

/// A remap field of the CH32V003's AFIO_PCFR1.
#[derive(Debug, Clone, Copy)]
enum Remap {
    Spi,
    I2c,
    Usart,
    Tim1,
    Tim2,
}

impl Remap {
    fn value(self, pcfr1: u32) -> usize {
        // The I2C and USART fields have their high bits apart.
        let v = match self {
            Self::Spi => pcfr1 & 1,
            Self::I2c => pcfr1 >> 1 & 1 | (pcfr1 >> 22 & 1) << 1,
            Self::Usart => pcfr1 >> 2 & 1 | (pcfr1 >> 21 & 1) << 1,
            Self::Tim1 => pcfr1 >> 6 & 3,
            Self::Tim2 => pcfr1 >> 8 & 3,
        };
        v as usize
    }
}

/// The CH32V003 signals of pin `p` under AFIO_PCFR1 `pcfr1`.
pub(crate) fn ch32_signals(p: u8, pcfr1: u32) -> impl Iterator<Item = Sig> {
    CH32_MAP
        .iter()
        .filter(move |(_, remap, pins)| pins[remap.value(pcfr1)] == p)
        .map(|e| e.0)
}

/// The port pads bonded to each package pin that has any, in package order.
///
/// CH32V003 (datasheet V1.8, chapter 2): PD7 is left out, since it is the
/// reset input NRST unless an option byte says otherwise. The SOP-8 bonds
/// several pads to its pins 1 and 8.
pub(crate) fn package_pads(package: Package, family: Family) -> Vec<Vec<u8>> {
    let one = |pins: &[u8]| pins.iter().map(|&p| vec![p]).collect();
    let port = |p: u8, bits: &[u8]| bits.iter().map(|&b| pin(p, b)).collect::<Vec<u8>>();
    match (family, package) {
        (Family::Ch32, Package::Sop8) => vec![
            vec![pin(D, 6), pin(A, 1)],
            vec![pin(A, 2)],
            vec![pin(C, 1)],
            vec![pin(C, 2)],
            vec![pin(C, 4)],
            vec![pin(D, 4), pin(D, 5), pin(D, 1)],
        ],
        (Family::Ch32, Package::Sop16) => one(&[
            port(C, &[1, 2, 3, 4, 6, 7]),
            port(D, &[1, 4, 5, 6]),
            port(A, &[1, 2]),
            port(C, &[0]),
        ]
        .concat()),
        (Family::Ch32, _) => one(&[
            port(D, &[4, 5, 6]),
            port(A, &[1, 2]),
            port(D, &[0]),
            port(C, &[0, 1, 2, 3, 4, 5, 6, 7]),
            port(D, &[1, 2, 3]),
        ]
        .concat()),
        _ => one(&package_pins(package, family)),
    }
}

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

/// The signal of pin `p` with alternate function `af` on the F401 or F446.
pub(crate) fn f4_signal(p: u8, af: u8, f446: bool) -> Option<Sig> {
    let map = if f446 { F446_MAP } else { F4_MAP };
    map.iter().find(|e| e.0 == p && e.1 == af).map(|e| e.2)
}

/// The PY32 signal of pin `p` with alternate function `af`.
pub(crate) fn py32_signal(p: u8, af: u8) -> Option<Sig> {
    PY32_MAP.iter().find(|e| e.0 == p && e.1 == af).map(|e| e.2)
}

/// Pins of the 48-pin packages: PA0–15, PB0–15 (no PB11 on the F401),
/// PC13–15. The PY32F002A's TSSOP20 in package order (pins 2–19; pin 5,
/// PB6/PF4-BOOT0, is modelled as PB6, and PF2/NRST as PF2). Its SOP-8 in
/// package order (pins 2–7, datasheet Rev 0.1 table 3-2): pins 2, 4 and 6
/// also bond PA10, PB3 and PF2-NRST, which are not modelled (only the
/// first pad of each pin is).
fn package_pins(package: Package, family: Family) -> Vec<u8> {
    if package == Package::Sop8 {
        return vec![
            pin(A, 4),
            pin(A, 3),
            pin(A, 14),
            pin(A, 13),
            pin(A, 2),
            pin(A, 1),
        ];
    }
    if package == Package::Tssop20 {
        return vec![
            pin(A, 13),
            pin(A, 14),
            pin(B, 3),
            pin(B, 6),
            pin(A, 6),
            pin(A, 5),
            pin(F, 0),
            pin(F, 1),
            pin(F, 2),
            pin(A, 0),
            pin(A, 1),
            pin(A, 2),
            pin(A, 3),
            pin(A, 4),
            pin(A, 7),
            pin(B, 0),
            pin(B, 2),
            pin(B, 1),
        ];
    }
    if package == Package::Lqfp64 {
        // Every pin of ports A, B (no PB11) and C, then PD2, PH0 and PH1.
        return (0..48)
            .filter(|&p| p != pin(B, 11))
            .chain([pin(D, 2), pin(H, 0), pin(H, 1)])
            .collect();
    }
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
        port.regs[0] = 0x4844_4444 & !(0xf << 20) | 0x2 << 20;
        port.regs[3] = 1 << 6;
        port.regs[1] = 0x4444_44b4;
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
        assert_eq!(package_pins(Package::Lqfp48, Family::F4).len(), 34);
        assert_eq!(pin_name(pin(C, 13)), "PC13");
        let py = Port::new(Family::Py32, 0);
        assert_eq!(py.mode(Family::Py32, 0), Mode::Analog);
        assert_eq!(py.mode(Family::Py32, 14).drive(None), Drive::PullDown);
        assert_eq!(package_pins(Package::Tssop20, Family::Py32).len(), 18);
        assert_eq!(py32_signal(pin(A, 2), 1), Some(Sig::Tx(1)));
    }

    /// Against the other view of the same facts, the pin table 2-2 of the
    /// datasheet ("UTX_2" on PD6: at remap 2).
    #[test]
    fn ch32_remaps_choose_pins() {
        let has = |p, s, pcfr1| ch32_signals(p, pcfr1).any(|x| x == s);
        for (p, s, pcfr1) in [
            (pin(D, 5), Sig::Tx(1), 0),
            (pin(D, 0), Sig::Tx(1), 1 << 2),
            (pin(D, 6), Sig::Tx(1), 1 << 21),
            (pin(C, 0), Sig::Tx(1), 1 << 21 | 1 << 2),
            (pin(D, 1), Sig::Scl(1), 1 << 1),
            (pin(C, 5), Sig::Scl(1), 1 << 22),
            (pin(C, 0), Sig::Nss(1), 1),
            (pin(C, 7), Sig::Ch(1, 2), 1 << 6),
            (pin(D, 2), Sig::ChN(1, 2), 3 << 6),
            (pin(C, 1), Sig::Ch(2, 1), 2 << 8),
            (pin(D, 6), Sig::Ch(2, 3), 3 << 8),
        ] {
            assert!(has(p, s, pcfr1), "{} {s:?} {pcfr1:#x}", pin_name(p));
        }
        assert!(!has(pin(D, 5), Sig::Tx(1), 1 << 2));
        let pins = |p| package_pads(p, Family::Ch32).len();
        assert_eq!(
            [Package::Tssop20, Package::Sop16, Package::Sop8].map(pins),
            [17, 13, 6]
        );
    }
}
