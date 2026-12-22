//! GPIO, IO_MUX and the GPIO matrix (ESP32 Technical Reference Manual,
//! chapter "IO_MUX and GPIO Matrix"). A pin is GPIOn (0–39; 20, 24 and
//! 28–31 do not exist, 34–39 are inputs only). With IO_MUX function 3
//! (MCU_SEL 2) a pin's output comes through the matrix: signal 256 is the
//! GPIO_OUT bit; the chip supplies the level of each peripheral signal it
//! models (UART TX, I2C, SPI, LEDC), and any other signal leaves the pin to
//! its pulls. Peripheral inputs come from the pin FUNC_IN_SEL names (or its
//! constants). Function 1 of GPIO1 / GPIO3 is U0TXD / U0RXD directly;
//! function 2 of the HSPI pins (GPIO12–15) and VSPI pins (GPIO5, 18, 19,
//! 23) is the SPI signal directly (an input signal whose SIG_IN_SEL is
//! clear reads its IO_MUX pin).
//!
//! The pulls of the RTC pads (GPIO0, 2, 4, 12–15, 25–27, 32, 33) are set in
//! the RTCIO pad registers, RUE and RDE, at their documented reset values.
//!
//! Assumed: an IO_MUX pull bit works on an RTC pad too; IO_MUX reset values (function 1 on GPIO1, 3, 6–15, function 3
//! elsewhere; the pull-up on GPIO3, as the ROM leaves it), the strapping
//! register (boot from flash), the output-invert and input-invert bits are
//! ignored.

use esp8266::Drive;

/// Pins: GPIO0–GPIO39.
pub const PINS: usize = 40;

/// IO_MUX register offset of each GPIO (0: no such pin).
pub(crate) const MUX: [u32; PINS] = [
    0x44, 0x88, 0x40, 0x84, 0x48, 0x6c, 0x60, 0x64, 0x68, 0x54, 0x58, 0x5c, 0x34, 0x38, 0x30, 0x3c,
    0x4c, 0x50, 0x70, 0x74, 0, 0x7c, 0x80, 0x8c, 0, 0x24, 0x28, 0x2c, 0, 0, 0, 0, 0x1c, 0x20, 0x14,
    0x18, 0x04, 0x08, 0x0c, 0x10,
];

/// GPIO matrix signals: GPIO_OUT, and the UART TX / RX signals.
const SIG_GPIO: u32 = 256;
/// TX (and RX) signal of UART0..2.
pub const UART_SIG: [u32; 3] = [14, 17, 198];
/// The IO_MUX pin of each UART's RX (function 1 / 5).
const UART_RX_PIN: [usize; 3] = [3, 9, 16];
/// IO_MUX function 2 (MCU_SEL 1) outputs the chip models: (pin, signal)
/// of the HSPI / VSPI CS0, D (MOSI) and CLK.
const FUNC2_OUT: [(usize, u32); 6] = [(15, 11), (13, 10), (14, 8), (5, 68), (23, 65), (18, 63)];

/// RTCIO pad registers with pulls (offsets from 0x3FF48400): PAD_DAC1 / 2,
/// XTAL_32K_PAD and TOUCH_PAD0–9.
pub(crate) const RTC_PADS: std::ops::RangeInclusive<u32> = 0x84..=0xb0;
/// The pulls of each RTC pad: (GPIO, register, bit of RUE; RDE is the next).
const RTC_PULLS: [(usize, u32, u32); 12] = [
    (25, 0x84, 27),
    (26, 0x88, 27),
    (32, 0x8c, 22),
    (33, 0x8c, 27),
    (4, 0x94, 27),
    (0, 0x98, 27),
    (2, 0x9c, 27),
    (15, 0xa0, 27),
    (13, 0xa4, 27),
    (12, 0xa8, 27),
    (14, 0xac, 27),
    (27, 0xb0, 27),
];
/// Pads whose pull-up, and pull-down, is on after reset.
const RTC_RESET_UP: [usize; 3] = [0, 14, 15];
const RTC_RESET_DOWN: [usize; 4] = [2, 4, 12, 13];

/// Index in `Gpio::rtc` of the RTCIO pad register at `off`.
fn rtc_index(off: u32) -> usize {
    ((off - RTC_PADS.start()) / 4) as usize
}

/// Does GPIO `k` exist?
pub fn exists(k: usize) -> bool {
    k < PINS && MUX[k] != 0
}

/// GPIO state.
#[derive(Debug, Clone)]
pub(crate) struct Gpio {
    out: u64,
    enabled: u64,
    /// Interrupt status.
    pub status: u64,
    pin: [u32; PINS],
    out_sel: [u32; PINS],
    in_sel: Vec<u32>,
    iomux: [u32; PINS],
    /// RTCIO pad registers ([`RTC_PADS`]).
    rtc: [u32; 12],
}

impl Gpio {
    pub fn new() -> Self {
        let mut iomux = [0; PINS];
        for (k, m) in iomux.iter_mut().enumerate() {
            let func = if matches!(k, 1 | 3 | 6..=15) { 0 } else { 2 };
            // FUN_IE on every pin.
            *m = func << 12 | 1 << 9;
        }
        iomux[3] |= 1 << 8;
        let mut rtc = [0; 12];
        for (k, off, rue) in RTC_PULLS {
            let up = u32::from(RTC_RESET_UP.contains(&k));
            let down = u32::from(RTC_RESET_DOWN.contains(&k));
            rtc[rtc_index(off)] |= (up | down << 1) << rue;
        }
        Self {
            out: 0,
            enabled: 0,
            status: 0,
            pin: [0; PINS],
            out_sel: [SIG_GPIO; PINS],
            in_sel: vec![0; 256],
            iomux,
            rtc,
        }
    }

    /// GPIO registers (offset from 0x3FF44000).
    pub fn read(&self, off: u32, levels: u64) -> u32 {
        let lo = |v: u64| v as u32;
        let hi = |v: u64| (v >> 32) as u32;
        match off {
            0x04 => lo(self.out),
            0x10 => hi(self.out),
            0x20 => lo(self.enabled),
            0x2c => hi(self.enabled),
            // Strapping: GPIO0, GPIO2, MTDI, MTDO, GPIO5 for a flash boot.
            0x38 => 0x13,
            0x3c => lo(levels),
            0x40 => hi(levels),
            0x44 => lo(self.status),
            0x50 => hi(self.status),
            0x60 => lo(self.status & self.enabled(1)),
            0x68 => lo(self.status & self.enabled(4)),
            0x74 => hi(self.status & self.enabled(1)),
            0x7c => hi(self.status & self.enabled(4)),
            o @ 0x88..=0x127 => self.pin[(o as usize - 0x88) / 4],
            o @ 0x130..=0x52f => self.in_sel[(o as usize - 0x130) / 4],
            o @ 0x530..=0x5cf => self.out_sel[(o as usize - 0x530) / 4],
            _ => 0,
        }
    }

    /// Write a GPIO register.
    pub fn write(&mut self, off: u32, v: u32) {
        const LOW: u64 = 0xffff_ffff;
        let lo = u64::from(v);
        let hi = u64::from(v & 0xff) << 32;
        match off {
            0x04 => self.out = self.out & !LOW | lo,
            0x08 => self.out |= lo,
            0x0c => self.out &= !lo,
            0x10 => self.out = self.out & LOW | hi,
            0x14 => self.out |= hi,
            0x18 => self.out &= !hi,
            0x20 => self.enabled = self.enabled & !LOW | lo,
            0x24 => self.enabled |= lo,
            0x28 => self.enabled &= !lo,
            0x2c => self.enabled = self.enabled & LOW | hi,
            0x30 => self.enabled |= hi,
            0x34 => self.enabled &= !hi,
            0x44 => self.status = self.status & !LOW | lo,
            0x48 => self.status |= lo,
            0x4c => self.status &= !lo,
            0x50 => self.status = self.status & LOW | hi,
            0x54 => self.status |= hi,
            0x58 => self.status &= !hi,
            o @ 0x88..=0x127 => self.pin[(o as usize - 0x88) / 4] = v,
            o @ 0x130..=0x52f => self.in_sel[(o as usize - 0x130) / 4] = v,
            o @ 0x530..=0x5cf => self.out_sel[(o as usize - 0x530) / 4] = v,
            _ => {}
        }
    }

    /// IO_MUX registers (offset from 0x3FF49000).
    pub fn read_mux(&self, off: u32) -> u32 {
        MUX.iter()
            .position(|&m| m == off && m != 0)
            .map_or(0, |k| self.iomux[k])
    }

    pub fn write_mux(&mut self, off: u32, v: u32) {
        if let Some(k) = MUX.iter().position(|&m| m == off && m != 0) {
            self.iomux[k] = v;
        }
    }

    /// RTCIO pad registers (`off` in [`RTC_PADS`]).
    pub fn read_rtc(&self, off: u32) -> u32 {
        self.rtc[rtc_index(off)]
    }

    pub fn write_rtc(&mut self, off: u32, v: u32) {
        self.rtc[rtc_index(off)] = v;
    }

    /// (Pull-up, pull-down) of GPIO `k`.
    fn pulls(&self, k: usize) -> (bool, bool) {
        let m = self.iomux[k];
        let rtc = RTC_PULLS
            .iter()
            .find(|p| p.0 == k)
            .map_or(0, |&(_, off, rue)| self.read_rtc(off) >> rue);
        ((m >> 8 | rtc) & 1 != 0, (m >> 7 | rtc >> 1) & 1 != 0)
    }

    /// Pins whose interrupt reaches a CPU (`which`: 1 APP CPU, 4 PRO CPU).
    fn enabled(&self, which: u32) -> u64 {
        (0..PINS)
            .filter(|&k| self.pin[k] >> 13 & which != 0)
            .fold(0, |m, k| m | 1 << k)
    }

    /// The GPIO interrupt line of `core` (0 PRO, 1 APP): PIN register
    /// enable bit 15 or 13.
    pub fn irq(&self, core: usize) -> bool {
        self.status != 0 && self.status & self.enabled(if core == 0 { 4 } else { 1 }) != 0
    }

    /// What GPIO `k` drives; `signal` gives the level of a peripheral
    /// output signal (`None`: not modelled).
    pub fn drive(&self, k: usize, signal: impl Fn(u32) -> Option<bool>) -> Drive {
        if !exists(k) {
            return Drive::Float;
        }
        let m = self.iomux[k];
        let pull = match self.pulls(k) {
            (true, _) => Drive::PullUp,
            (_, true) => Drive::PullDown,
            _ => Drive::Float,
        };
        let level = |b: bool| if b { Drive::High } else { Drive::Low };
        if k >= 34 {
            return pull;
        }
        match m >> 12 & 7 {
            2 => {
                let sel = self.out_sel[k];
                let sig = sel & 0x1ff;
                let gpio_oe = self.enabled >> k & 1 != 0;
                let (oe, high) = if sig == SIG_GPIO {
                    (gpio_oe, self.out >> k & 1 != 0)
                } else if let Some(high) = signal(sig) {
                    (sel & 1 << 10 == 0 || gpio_oe, high)
                } else {
                    (false, false)
                };
                if !oe || high && self.pin[k] & 1 << 2 != 0 {
                    // Not driven, or open drain released.
                    pull
                } else {
                    level(high)
                }
            }
            0 if k == 1 => level(signal(UART_SIG[0]).unwrap_or(true)),
            1 => FUNC2_OUT
                .iter()
                .find(|p| p.0 == k)
                .and_then(|p| signal(p.1))
                .map_or(pull, level),
            _ => pull,
        }
    }

    /// The level input signal `sig` has through the matrix; `None` when
    /// the signal bypasses it (SIG_IN_SEL clear: its IO_MUX pin).
    pub fn input(&self, sig: u32, levels: u64) -> Option<bool> {
        let sel = self.in_sel[sig as usize];
        (sel & 1 << 7 != 0).then(|| match sel & 0x3f {
            0x38 => true,
            0x30 => false,
            p => levels >> p & 1 != 0,
        })
    }

    /// The level of input signal `sig`, from the matrix or else from its
    /// IO_MUX pin `pin`.
    pub fn input_or_pin(&self, sig: u32, pin: usize, levels: u64) -> bool {
        self.input(sig, levels).unwrap_or(levels >> pin & 1 != 0)
    }

    /// The level UART `n`'s receiver sees.
    pub fn uart_rx(&self, n: usize, levels: u64) -> bool {
        self.input_or_pin(UART_SIG[n], UART_RX_PIN[n], levels)
    }

    /// Latch interrupt status for the pins that `changed` to `levels`.
    pub fn edges(&mut self, levels: u64, changed: u64) {
        for k in (0..PINS).filter(|&k| self.pin[k] >> 7 & 7 != 0) {
            let lvl = levels >> k & 1 != 0;
            let ch = changed >> k & 1 != 0;
            let hit = match self.pin[k] >> 7 & 7 {
                1 => ch && lvl,
                2 => ch && !lvl,
                3 => ch,
                4 => !lvl,
                5 => lvl,
                _ => false,
            };
            if hit {
                self.status |= 1 << k;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_gpio_out_and_uart_tx_through_the_matrix() {
        let mut g = Gpio::new();
        let idle = |_| Some(true);
        assert_eq!(g.drive(5, idle), Drive::Float);
        g.write(0x24, 1 << 2);
        g.write(0x08, 1 << 2);
        assert_eq!(g.drive(2, idle), Drive::High);
        // GPIO17 as U1TXD.
        g.write(0x530 + 4 * 17, 17);
        assert_eq!(g.drive(17, |s| Some(s != 17)), Drive::Low);
        // GPIO1 is U0TXD after reset; GPIO3 has its pull-up.
        assert_eq!(g.drive(1, |s| Some(s != 14)), Drive::Low);
        assert_eq!(g.drive(3, idle), Drive::PullUp);
        // GPIO34 is an input.
        g.write(0x30, 1 << 2);
        assert_eq!(g.drive(34, idle), Drive::Float);
        // A signal the chip does not model leaves the pin to its pulls.
        g.write(0x530 + 4 * 2, 100);
        assert_eq!(g.drive(2, |_| None), Drive::PullDown);
        // Inputs: through the matrix from GPIO5, or the constant high.
        assert_eq!(g.input(29, 1 << 5), None);
        g.write(0x130 + 4 * 29, 1 << 7 | 5);
        assert_eq!(g.input(29, 1 << 5), Some(true));
        g.write(0x130 + 4 * 29, 1 << 7 | 0x30);
        assert_eq!(g.input(29, 1 << 5), Some(false));
        // IO_MUX function 2 of GPIO14 is HSPICLK directly; HSPIQ's input
        // then comes from GPIO12.
        g.write_mux(MUX[14], 1 << 12 | 1 << 9);
        assert_eq!(g.drive(14, |s| Some(s == 8)), Drive::High);
        assert!(g.input_or_pin(9, 12, 1 << 12));
    }

    #[test]
    fn rtc_pads_take_their_pulls_from_rtcio() {
        let mut g = Gpio::new();
        let idle = |_| None;
        // After reset (TRM: MTDI and GPIO2 down, GPIO0 and MTDO up).
        assert_eq!(g.drive(0, idle), Drive::PullUp);
        assert_eq!(g.drive(15, idle), Drive::PullUp);
        assert_eq!(g.drive(12, idle), Drive::PullDown);
        assert_eq!(g.drive(27, idle), Drive::Float);
        for (k, off, rue) in RTC_PULLS {
            g.write_rtc(off, 1 << rue);
            assert_eq!(g.drive(k, idle), Drive::PullUp, "GPIO{k}");
            g.write_rtc(off, 2 << rue);
            assert_eq!(g.drive(k, idle), Drive::PullDown, "GPIO{k}");
            g.write_rtc(off, 0);
            assert_eq!(g.drive(k, idle), Drive::Float, "GPIO{k}");
        }
    }
}
