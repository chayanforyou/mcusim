//! The registers of the peripherals the STM8S shares with the STM32F1: the
//! same bits, cut into bytes. Each function maps a byte register at `off`
//! from the peripheral's base to the shared model's register.

use st_periph::{I2c, Spi, Timer, Usart};

/// STM32 offsets of timer registers.
mod tim {
    pub const CR1: u32 = 0x00;
    pub const CR2: u32 = 0x04;
    pub const SMCR: u32 = 0x08;
    pub const DIER: u32 = 0x0c;
    pub const SR: u32 = 0x10;
    pub const EGR: u32 = 0x14;
    pub const CCMR1: u32 = 0x18;
    pub const CCER: u32 = 0x20;
    pub const CNT: u32 = 0x24;
    pub const PSC: u32 = 0x28;
    pub const ARR: u32 = 0x2c;
    pub const RCR: u32 = 0x30;
    pub const CCR1: u32 = 0x34;
    pub const BDTR: u32 = 0x44;
}

/// A byte register of a timer.
#[derive(Clone, Copy)]
enum Part {
    /// Byte `shift / 8` of the register at an offset.
    Byte(u32, u32),
    /// High and low half of a 16-bit register that is taken as a whole
    /// (ARR, CCR, TIM1's PSC): the low half, written last, stores both.
    High(u32),
    Low(u32),
    /// The halves of the counter.
    CountHigh,
    CountLow,
    /// TIM2 and TIM4: the prescaler as a power of two.
    Power,
    None,
}

/// A timer with its byte registers.
#[derive(Clone, Debug)]
pub(crate) struct ByteTimer {
    pub timer: Timer,
    /// High half written to a 16-bit register, waiting for the low one.
    high: u8,
    /// Low half of the counter, held since its high half was read.
    held: Option<u8>,
    power: u8,
    /// Cycles for which its clock was off, and since when it is off now.
    lost: u64,
    off_since: Option<u64>,
}

impl ByteTimer {
    /// Timer 1, 2 or 4.
    pub fn new(n: u8) -> Self {
        let mut t = Timer::new(n, true, n == 1, false, [0, 4, 3, 0, 0][usize::from(n)]);
        if n == 4 {
            t.write(tim::ARR, 0xff, 0, 1);
        }
        Self {
            timer: t,
            high: 0,
            held: None,
            power: 0,
            lost: 0,
            off_since: None,
        }
    }

    /// Switch its clock on or off at cycle `now`.
    pub fn set_clock(&mut self, on: bool, now: u64) {
        match self.off_since {
            Some(since) if on => {
                self.lost += now - since;
                self.off_since = None;
            }
            None if !on => self.off_since = Some(now),
            _ => {}
        }
    }

    /// The cycle of its next event; none while its clock is off.
    pub fn next_event(&self) -> u64 {
        match self.off_since {
            Some(_) => u64::MAX,
            None => self.timer.next_event().saturating_add(self.lost),
        }
    }

    /// Serve the event due at cycle `now`; true if an output changed.
    pub fn service(&mut self, now: u64) -> bool {
        self.timer.service(now - self.lost, 1)
    }

    /// The input of channel `ch` changed; without its clock it does not see it.
    pub fn input_edge(&mut self, ch: u8, level: bool, now: u64) {
        if self.off_since.is_none() {
            self.timer.input_edge(ch, level, now - self.lost);
        }
    }

    fn part(&self, off: u16) -> Part {
        use Part::{Byte, CountHigh, CountLow, High, Low, Power};
        let off = u32::from(off);
        // From CCMR1 on: capture/compare registers of channel k, halves h.
        let half = |k: u32, reg: u32| if k % 2 == 0 { High(reg) } else { Low(reg) };
        let ccr = |k: u32| half(k, tim::CCR1 + 4 * (k / 2));
        let ccmr = |k: u32| Byte(tim::CCMR1 + 4 * (k / 2), 8 * (k % 2));
        match (self.timer.number, off) {
            (_, 0) => Byte(tim::CR1, 0),
            (1, 1) => Byte(tim::CR2, 0),
            (1, 2) => Byte(tim::SMCR, 0),
            (1, 3) => Byte(tim::SMCR, 8),
            (1, 4..=7) | (2, 3..=6) => match off + u32::from(self.timer.number) - 5 {
                0 => Byte(tim::DIER, 0),
                1 => Byte(tim::SR, 0),
                2 => Byte(tim::SR, 8),
                _ => Byte(tim::EGR, 0),
            },
            (1, 0x08..=0x0b) => ccmr(off - 0x08),
            (1, 0x0c | 0x0d) => Byte(tim::CCER, 8 * (off - 0x0c)),
            (1, 0x0e) | (2, 0x0c) => CountHigh,
            (1, 0x0f) | (2, 0x0d) => CountLow,
            (1, 0x10 | 0x11) => half(off, tim::PSC),
            (1, 0x12 | 0x13) => half(off, tim::ARR),
            (1, 0x14) => Byte(tim::RCR, 0),
            (1, 0x15..=0x1c) => ccr(off - 0x15),
            (1, 0x1d) => Byte(tim::BDTR, 8),
            (1, 0x1e) => Byte(tim::BDTR, 0),
            (1, 0x1f) => Byte(tim::CR2, 8),
            (2, 0x07..=0x09) => ccmr(off - 0x07),
            (2, 0x0a | 0x0b) => Byte(tim::CCER, 8 * (off - 0x0a)),
            (2, 0x0e) | (4, 7) => Power,
            (2, 0x0f | 0x10) => half(off + 1, tim::ARR),
            (2, 0x11..=0x16) => ccr(off - 0x11),
            (4, 3) => Byte(tim::DIER, 0),
            (4, 4) => Byte(tim::SR, 0),
            (4, 5) => Byte(tim::EGR, 0),
            (4, 6) => CountLow,
            (4, 8) => Byte(tim::ARR, 0),
            _ => Part::None,
        }
    }

    /// Read a byte; its clock is on.
    pub fn read(&mut self, off: u16, now: u64) -> u8 {
        let now = now - self.lost;
        match self.part(off) {
            Part::Byte(reg, shift) => (self.timer.read(reg, now) >> shift) as u8,
            Part::High(reg) => (self.timer.read(reg, now) >> 8) as u8,
            Part::Low(reg) => self.timer.read(reg, now) as u8,
            Part::CountHigh => {
                let [h, l] = (self.timer.read(tim::CNT, now) as u16).to_be_bytes();
                self.held = Some(l);
                h
            }
            Part::CountLow => match self.held.take() {
                Some(l) => l,
                None => self.timer.read(tim::CNT, now) as u8,
            },
            Part::Power => self.power,
            Part::None => 0,
        }
    }

    /// Write a byte (its clock is on); true if an output may have changed.
    pub fn write(&mut self, off: u16, v: u8, now: u64) -> bool {
        let now = now - self.lost;
        let v32 = u32::from(v);
        let (reg, value) = match self.part(off) {
            // Flags clear by writing 0: leave those of the other byte.
            Part::Byte(tim::SR, shift) => (tim::SR, v32 << shift | 0xff << (8 - shift)),
            Part::Byte(tim::EGR, _) => (tim::EGR, v32),
            Part::Byte(reg, shift) => {
                let old = self.timer.read(reg, now);
                (reg, old & !(0xff << shift) | v32 << shift)
            }
            Part::High(_) => {
                self.high = v;
                return false;
            }
            Part::Low(reg) => (reg, u32::from(self.high) << 8 | v32),
            Part::CountHigh => (tim::CNT, self.timer.read(tim::CNT, now) & 0xff | v32 << 8),
            Part::CountLow => (tim::CNT, self.timer.read(tim::CNT, now) & 0xff00 | v32),
            Part::Power => {
                // 4 bits in TIM2, 3 in TIM4.
                self.power = v & if self.timer.number == 2 { 15 } else { 7 };
                (tim::PSC, (1 << self.power) - 1)
            }
            Part::None => return false,
        };
        self.timer.write(reg, value, now, 1)
    }
}

/// UART1.
#[derive(Clone, Debug)]
pub(crate) struct ByteUart {
    pub usart: Usart,
    brr: [u8; 2],
    /// CR1 to CR5, GTR, PSCR.
    regs: [u8; 7],
}

impl ByteUart {
    pub fn new() -> Self {
        Self {
            usart: Usart::new(1, true),
            brr: [0; 2],
            regs: [0; 7],
        }
    }

    /// Transmitter and receiver interrupts.
    pub fn irq(&mut self) -> (bool, bool) {
        let (sr, cr1, cr2) = (self.usart.read(0) as u8, self.regs[0], self.regs[1]);
        // TXE and TC share the places of TIEN and TCIEN; ORE goes with RXNE.
        let tx = sr & cr2 & 0xc0 != 0;
        let rx = sr & cr2 & 0x30 != 0 || sr & 8 != 0 && cr2 & 0x20 != 0 || sr & cr1 & 1 != 0;
        (tx, rx)
    }

    pub fn read(&mut self, off: u16) -> u8 {
        match off {
            0 => self.usart.read(0x00) as u8,
            1 => self.usart.read(0x04) as u8,
            2 | 3 => self.brr[usize::from(off - 2)],
            4..=10 => self.regs[usize::from(off - 4)],
            _ => 0,
        }
    }

    /// Write a byte. The ninth data bit R8 is not modelled.
    pub fn write(&mut self, off: u16, v: u8, now: u64) {
        match off {
            0 => self.usart.write(0x00, u32::from(v) | 0xff00, now, 1),
            1 => {
                let ninth = u32::from(self.regs[0] >> 6 & 1) << 8;
                self.usart.write(0x04, ninth | u32::from(v), now, 1);
            }
            2 | 3 => {
                self.brr[usize::from(off - 2)] = v;
                let [b1, b2] = self.brr.map(u32::from);
                let div = (b2 >> 4) << 12 | b1 << 4 | b2 & 15;
                self.usart.write(0x08, div, now, 1);
                self.control(now);
            }
            4..=10 => {
                self.regs[usize::from(off - 4)] = v;
                if off == 6 {
                    // STOP[1:0].
                    self.usart.write(0x10, u32::from(v >> 4 & 3) << 12, now, 1);
                }
                self.control(now);
            }
            _ => {}
        }
    }

    /// CR1 and CR2 as the STM32's CR1: UARTD is the opposite of its UE, and
    /// without a baud rate (BRR1 = 0) the UART has no clock.
    fn control(&mut self, now: u64) {
        let on = self.regs[0] & 0x20 == 0 && self.brr[0] != 0;
        let v = u32::from(self.regs[1]) | u32::from(self.regs[0] & 0x1f) << 8 | u32::from(on) << 13;
        if v != self.usart.read(0x0c) {
            self.usart.write(0x0c, v, now, 1);
        }
    }
}

/// SPI register at `off`.
pub(crate) fn spi_read(s: &mut Spi, off: u16) -> u8 {
    (match off {
        0 => s.read(0x00),
        1 => s.read(0x00) >> 8,
        2 => s.read(0x04),
        3 => s.read(0x08),
        4 => s.read(0x0c),
        5 => s.read(0x10),
        _ => 0,
    }) as u8
}

/// Write an SPI register; true if an output may have changed.
pub(crate) fn spi_write(s: &mut Spi, off: u16, v: u8, now: u64) -> bool {
    let v32 = u32::from(v);
    let (reg, value) = match off {
        0 => (0x00, s.read(0x00) & 0xff00 | v32),
        // Bit 3 would choose 16-bit frames, which the STM8 does not have.
        1 => (0x00, s.read(0x00) & 0xff | (v32 & 0xf7) << 8),
        2 => (0x04, v32 & 0xf0),
        3 => (0x08, v32),
        4 => (0x0c, v32),
        5 => (0x10, v32),
        _ => return false,
    };
    s.write(reg, value, now, 1)
}

/// I²C register at `off`.
pub(crate) fn i2c_read(i: &mut I2c, off: u16, now: u64) -> u8 {
    let (reg, shift) = match off {
        0 | 1 => (0x00, 8 * (off & 1)),
        2 => (0x04, 0),
        3 | 4 => (0x08, 8 * (off - 3)),
        6 => (0x10, 0),
        7 | 8 => (0x14, 8 * (off - 7)),
        9 => (0x18, 0),
        10 => (0x04, 8),
        11 | 12 => (0x1c, 8 * (off - 11)),
        13 => (0x20, 0),
        _ => return 0,
    };
    (i.read(reg, now, 1) >> shift) as u8
}

/// Write an I²C register; true if an output may have changed.
pub(crate) fn i2c_write(i: &mut I2c, off: u16, v: u8, now: u64) -> bool {
    let v32 = u32::from(v);
    let mut half = |reg: u32, shift: u32| {
        let old = i.read(reg, now, 1);
        (reg, old & !(0xff << shift) | v32 << shift)
    };
    let (reg, value) = match off {
        0 => half(0x00, 0),
        1 => half(0x00, 8),
        2 => half(0x04, 0),
        3 => half(0x08, 0),
        4 => half(0x08, 8),
        6 => (0x10, v32),
        8 => (0x14, v32 << 8 | 0xff),
        10 => half(0x04, 8),
        11 => half(0x1c, 0),
        12 => half(0x1c, 8),
        13 => (0x20, v32),
        _ => return false,
    };
    let was = i.enabled();
    i.write(reg, value, now, 1) || was != i.enabled()
}
