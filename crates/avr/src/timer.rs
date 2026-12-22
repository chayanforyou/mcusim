//! Timer/Counter 0, 1 and 2 (datasheet chapters 15–18).
//!
//! Every timer clock edge looks at the counter value it leaves: a compare
//! match fires when that value equals OCRx, and overflow when it is MAX
//! (or TOP / BOTTOM in the PWM modes), which is when the datasheet's timing
//! diagrams set the flags. In PWM modes OCRx is double-buffered and copied
//! at TOP or BOTTOM as in the waveform-generation tables.

use crate::mcu::{pin, Outs};
use crate::regs::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Shape {
    Normal,
    Ctc,
    Fast,
    PhaseCorrect,
    /// Phase and frequency correct (Timer 1): OCR updated at BOTTOM.
    PhaseFreq,
}

/// Where TOP comes from.
#[derive(Debug, Clone, Copy)]
enum Top {
    Fixed(u16),
    OcrA,
    Icr,
}

/// Register addresses and pins of one timer.
#[derive(Debug, Clone, Copy)]
struct Layout {
    wide: bool,
    tccra: usize,
    tccrb: usize,
    tcnt: usize,
    ocr: [usize; 2],
    tifr: usize,
    pins: [u8; 2],
    prescalers: [u32; 7],
    external: Option<u8>,
}

/// One Timer/Counter.
#[derive(Debug, Clone)]
pub(crate) struct Timer {
    layout: Layout,
    /// Cycle the prescaler last restarted at.
    base: u64,
    /// Compare values in use (OCRx registers are their buffers in PWM modes).
    active: [u16; 2],
    compare_out: [bool; 2],
    down: bool,
    /// A TCNT write blocks the compare match on the next timer clock.
    block: bool,
    temp: u8,
}

impl Timer {
    fn new(l: Layout) -> Self {
        Self {
            layout: l,
            base: 0,
            active: [0; 2],
            compare_out: [false; 2],
            down: false,
            block: false,
            temp: 0,
        }
    }

    /// Timer/Counter 0: 8 bits, OC0A = PD6, OC0B = PD5, external clock T0 = PD4.
    pub fn timer0() -> Self {
        Self::new(Layout {
            wide: false,
            tccra: TCCR0A,
            tccrb: TCCR0B,
            tcnt: TCNT0,
            ocr: [OCR0A, OCR0B],
            tifr: TIFR0,
            pins: [pin(2, 6), pin(2, 5)],
            prescalers: [1, 8, 64, 256, 1024, 0, 0],
            external: Some(pin(2, 4)),
        })
    }

    /// Timer/Counter 1: 16 bits, OC1A = PB1, OC1B = PB2, T1 = PD5, ICP1 = PB0.
    pub fn timer1() -> Self {
        Self::new(Layout {
            wide: true,
            tccra: TCCR1A,
            tccrb: TCCR1B,
            tcnt: TCNT1L,
            ocr: [OCR1AL, OCR1BL],
            tifr: TIFR1,
            pins: [pin(0, 1), pin(0, 2)],
            prescalers: [1, 8, 64, 256, 1024, 0, 0],
            external: Some(pin(2, 5)),
        })
    }

    /// Timer/Counter 2: 8 bits, OC2A = PB3, OC2B = PD3, own prescaler.
    pub fn timer2() -> Self {
        Self::new(Layout {
            wide: false,
            tccra: TCCR2A,
            tccrb: TCCR2B,
            tcnt: TCNT2,
            ocr: [OCR2A, OCR2B],
            tifr: TIFR2,
            pins: [pin(0, 3), pin(2, 3)],
            prescalers: [1, 8, 32, 64, 128, 256, 1024],
            external: None,
        })
    }

    fn get(&self, d: &[u8], a: usize) -> u16 {
        if self.layout.wide {
            u16::from_le_bytes([d[a], d[a + 1]])
        } else {
            u16::from(d[a])
        }
    }

    fn put(&self, d: &mut [u8], a: usize, v: u16) {
        if self.layout.wide {
            [d[a], d[a + 1]] = v.to_le_bytes();
        } else {
            d[a] = v as u8;
        }
    }

    fn max(&self) -> u16 {
        if self.layout.wide {
            0xFFFF
        } else {
            0xFF
        }
    }

    fn wgm(&self, d: &[u8]) -> u8 {
        let (a, b) = (d[self.layout.tccra], d[self.layout.tccrb]);
        if self.layout.wide {
            (a & 3) | (b >> 1 & 0x0C)
        } else {
            (a & 3) | (b >> 1 & 4)
        }
    }

    fn mode(&self, d: &[u8]) -> (Shape, Top) {
        use Shape::*;
        use Top::*;
        let w = self.wgm(d);
        if !self.layout.wide {
            return match w {
                1 => (PhaseCorrect, Fixed(0xFF)),
                2 => (Ctc, OcrA),
                3 => (Fast, Fixed(0xFF)),
                5 => (PhaseCorrect, OcrA),
                7 => (Fast, OcrA),
                _ => (Normal, Fixed(0xFF)),
            };
        }
        match w {
            1 => (PhaseCorrect, Fixed(0xFF)),
            2 => (PhaseCorrect, Fixed(0x1FF)),
            3 => (PhaseCorrect, Fixed(0x3FF)),
            4 => (Ctc, OcrA),
            5 => (Fast, Fixed(0xFF)),
            6 => (Fast, Fixed(0x1FF)),
            7 => (Fast, Fixed(0x3FF)),
            8 => (PhaseFreq, Icr),
            9 => (PhaseFreq, OcrA),
            10 => (PhaseCorrect, Icr),
            11 => (PhaseCorrect, OcrA),
            12 => (Ctc, Icr),
            14 => (Fast, Icr),
            15 => (Fast, OcrA),
            _ => (Normal, Fixed(0xFFFF)),
        }
    }

    fn top(&self, d: &[u8], top: Top, shape: Shape) -> u16 {
        match top {
            Top::Fixed(t) => t,
            // CTC compares with the register directly; PWM modes use the buffer.
            Top::OcrA if shape == Shape::Ctc => self.get(d, self.layout.ocr[0]),
            Top::OcrA => self.active[0],
            Top::Icr => self.get(d, ICR1L),
        }
    }

    fn compare_mode(&self, d: &[u8], ch: usize) -> u8 {
        d[self.layout.tccra] >> (6 - 2 * ch) & 3
    }

    /// Does channel `ch` drive its pin, given the mode? (COM = 1 in PWM
    /// modes only toggles OCxA when TOP is OCRxA / ICR1-based modes allow it.)
    fn connected(&self, d: &[u8], ch: usize) -> bool {
        let com = self.compare_mode(d, ch);
        if com == 0 {
            return false;
        }
        let (shape, top) = self.mode(d);
        if com == 1 && shape != Shape::Normal && shape != Shape::Ctc {
            let w = self.wgm(d);
            let toggles = ch == 0
                && if self.layout.wide {
                    matches!(w, 9 | 11 | 14 | 15)
                } else {
                    matches!(top, Top::OcrA)
                };
            return toggles;
        }
        true
    }

    /// The level this timer puts on pin `p`, if it controls it.
    pub fn drives(&self, d: &[u8], p: u8) -> Option<bool> {
        let ch = self.layout.pins.iter().position(|&x| x == p)?;
        self.connected(d, ch).then_some(self.compare_out[ch])
    }

    fn set_oc(&mut self, ch: usize, v: bool, cycle: u64, outs: &mut Outs) {
        if self.compare_out[ch] != v {
            self.compare_out[ch] = v;
            outs.mark(cycle, self.layout.pins[ch]);
        }
    }

    /// Restart the prescaler (GTCCR PSRSYNC / PSRASY).
    pub fn reset_prescaler(&mut self, cycle: u64) {
        self.base = cycle;
    }

    /// Advance over cycles `(from, to]`.
    pub fn tick(&mut self, d: &mut [u8], from: u64, to: u64, outs: &mut Outs) {
        let cs = d[self.layout.tccrb] & 7;
        if cs == 0 || (cs >= 6 && self.layout.external.is_some()) {
            return;
        }
        let div = u64::from(self.layout.prescalers[cs as usize - 1]);
        let (a, b) = (
            (from - self.base.min(from)) / div,
            (to - self.base.min(to)) / div,
        );
        for k in a + 1..=b {
            self.clock(d, self.base + k * div, outs);
        }
    }

    /// A pin edge on the external clock input (T0 / T1).
    pub fn external_edge(&mut self, d: &mut [u8], rose: bool, cycle: u64, outs: &mut Outs) {
        let cs = d[self.layout.tccrb] & 7;
        if self.layout.external.is_some() && (cs == 6 && !rose || cs == 7 && rose) {
            self.clock(d, cycle, outs);
        }
    }

    /// An edge on ICP1 (Timer 1 input capture).
    pub fn capture_edge(&mut self, d: &mut [u8], rose: bool) {
        let ices = d[TCCR1B] & 0x40 != 0;
        if self.layout.wide && ices == rose && !matches!(self.mode(d).1, Top::Icr) {
            let t = self.get(d, self.layout.tcnt);
            self.put(d, ICR1L, t);
            d[self.layout.tifr] |= 0x20;
        }
    }

    /// One timer clock edge at `cycle`.
    fn clock(&mut self, d: &mut [u8], cycle: u64, outs: &mut Outs) {
        let (shape, top_src) = self.mode(d);
        let top = self.top(d, top_src, shape);
        let old = self.get(d, self.layout.tcnt);
        let max = self.max();
        let (new, overflow, at_top, at_bottom) = match shape {
            Shape::Normal => (old.wrapping_add(1) & max, old == max, false, false),
            Shape::Ctc => (
                if old == top {
                    0
                } else {
                    old.wrapping_add(1) & max
                },
                old == max,
                false,
                false,
            ),
            Shape::Fast => {
                if old == top {
                    (0, true, false, true)
                } else {
                    (old.wrapping_add(1) & max, false, false, false)
                }
            }
            Shape::PhaseCorrect | Shape::PhaseFreq => {
                if self.down && old == 0 || !self.down && old == top {
                    self.down = !self.down;
                }
                let new = if self.down {
                    old.saturating_sub(1)
                } else {
                    old.saturating_add(1).min(top)
                };
                (new, old == 0, old == top, old == 0)
            }
        };
        // Compare matches on the value being left.
        let up = !matches!(shape, Shape::PhaseCorrect | Shape::PhaseFreq) || !self.down;
        if !std::mem::take(&mut self.block) {
            for ch in 0..2 {
                if old != self.active_or_reg(d, ch, shape) {
                    continue;
                }
                d[self.layout.tifr] |= 2 << ch;
                if !self.connected(d, ch) {
                    continue;
                }
                let com = self.compare_mode(d, ch);
                let v = match (shape, com) {
                    (_, 1) => !self.compare_out[ch],
                    (Shape::Normal | Shape::Ctc, 2) => false,
                    (Shape::Normal | Shape::Ctc, _) => true,
                    // Fast PWM: non-inverting clears on match. OCR = TOP keeps the level:
                    // the set (or clear) at BOTTOM wins, so the output is constant.
                    (Shape::Fast, _) if old == top => self.compare_out[ch],
                    (Shape::Fast, 2) => false,
                    (Shape::Fast, _) => true,
                    // Phase correct: clear up-counting, set down-counting (COM = 2).
                    (_, 2) => !up,
                    (_, _) => up,
                };
                self.set_oc(ch, v, cycle, outs);
            }
        }
        self.put(d, self.layout.tcnt, new);
        if overflow {
            d[self.layout.tifr] |= 1;
        }
        // ICR1 as TOP (modes 8, 10, 12, 14): ICF1 is set when the counter reaches TOP.
        if matches!(top_src, Top::Icr) && old == top {
            d[self.layout.tifr] |= 0x20;
        }
        // Buffered compare values: fast PWM and PFC at BOTTOM, phase correct at TOP.
        let update = match shape {
            Shape::Fast | Shape::PhaseFreq => at_bottom,
            Shape::PhaseCorrect => at_top,
            _ => true,
        };
        if update {
            for ch in 0..2 {
                self.active[ch] = self.get(d, self.layout.ocr[ch]);
            }
        }
        if shape == Shape::Fast && at_bottom {
            for ch in 0..2 {
                let com = self.compare_mode(d, ch);
                if com >= 2 && self.connected(d, ch) {
                    self.set_oc(ch, com == 2, cycle, outs);
                }
            }
        }
    }

    fn active_or_reg(&self, d: &[u8], ch: usize, shape: Shape) -> u16 {
        match shape {
            Shape::Normal | Shape::Ctc => self.get(d, self.layout.ocr[ch]),
            _ => self.active[ch],
        }
    }

    /// Low byte of a 16-bit register: latches the high byte into TEMP.
    pub fn read_low(&mut self, d: &[u8], a: usize) -> u8 {
        self.temp = d[a + 1];
        d[a]
    }

    /// High byte of a 16-bit register (the value latched by the low read).
    pub fn read_high(&self) -> u8 {
        self.temp
    }

    /// A CPU write to one of this timer's registers.
    pub fn write(&mut self, d: &mut [u8], a: usize, v: u8, cycle: u64, outs: &mut Outs) {
        let wide = self.layout.wide;
        // Force output compare: FOCnA/B are bits 7:6 of TCCR1C or TCCRnB.
        let foc = if wide { TCCR1C } else { self.layout.tccrb };
        if a == self.layout.tccra || a == self.layout.tccrb {
            // FOCnA/B in TCCRnB of the 8-bit timers always read as zero.
            d[a] = if !wide && a == self.layout.tccrb {
                v & 0x3F
            } else {
                v
            };
            if matches!(self.mode(d).0, Shape::Normal | Shape::Ctc) {
                for ch in 0..2 {
                    self.active[ch] = self.get(d, self.layout.ocr[ch]);
                }
            }
        } else if a == TCCR1C {
            d[a] = 0; // FOC bits always read as zero
        } else if wide && matches!(a, TCNT1H | ICR1H | OCR1AH | OCR1BH) {
            self.temp = v;
        } else {
            d[a] = v;
            if wide {
                d[a + 1] = self.temp;
            }
            if a == self.layout.tcnt {
                self.block = true;
            } else if let Some(ch) = self.layout.ocr.iter().position(|&o| o == a) {
                if matches!(self.mode(d).0, Shape::Normal | Shape::Ctc) {
                    self.active[ch] = self.get(d, a);
                }
            }
        }
        if a == foc && v & 0xC0 != 0 && matches!(self.mode(d).0, Shape::Normal | Shape::Ctc) {
            for ch in 0..2 {
                if v & (0x80 >> ch) != 0 && self.connected(d, ch) {
                    let level = match self.compare_mode(d, ch) {
                        1 => !self.compare_out[ch],
                        2 => false,
                        _ => true,
                    };
                    self.set_oc(ch, level, cycle, outs);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcu::DATA_SIZE;

    fn write(t: &mut Timer, d: &mut [u8], a: usize, v: u8) {
        t.write(d, a, v, 0, &mut Outs::default());
    }

    /// 16-bit write: high byte (into TEMP) first, then low.
    fn write16(t: &mut Timer, d: &mut [u8], lo: usize, v: u16) {
        write(t, d, lo + 1, (v >> 8) as u8);
        write(t, d, lo, v as u8);
    }

    /// Run `n` timer clocks and return the levels seen on pin `p` (Low if not driven).
    fn levels(t: &mut Timer, d: &mut [u8], p: u8, n: u64) -> Vec<bool> {
        (0..n)
            .map(|c| {
                t.clock(d, c, &mut Outs::default());
                t.drives(d, p).unwrap_or(false)
            })
            .collect()
    }

    /// Fast PWM with OCRnx = TOP: constantly high (COM = 2) or low (COM = 3).
    #[test]
    fn fast_pwm_compare_at_top_is_constant() {
        // Timer 0, mode 3 (TOP = 0xFF): OCR0A 100 for a while, then 255.
        for (com, level) in [(2, true), (3, false)] {
            let mut d = vec![0; DATA_SIZE];
            let mut t = Timer::timer0();
            write(&mut t, &mut d, TCCR0A, com << 6 | 3);
            write(&mut t, &mut d, OCR0A, 100);
            write(&mut t, &mut d, TCCR0B, 1);
            let lv = levels(&mut t, &mut d, pin(2, 6), 600);
            assert!(lv.contains(&!level), "OCR0A = 100 makes a PWM wave");
            write(&mut t, &mut d, OCR0A, 255);
            let lv = levels(&mut t, &mut d, pin(2, 6), 1000);
            assert!(lv[300..].iter().all(|&v| v == level), "COM0A = {com}");
        }
        // Timer 1, mode 14 (TOP = ICR1), OC1A with OCR1A = ICR1.
        let mut d = vec![0; DATA_SIZE];
        let mut t = Timer::timer1();
        write16(&mut t, &mut d, ICR1L, 199);
        write16(&mut t, &mut d, OCR1AL, 199);
        write(&mut t, &mut d, TCCR1A, 0x80 | 2);
        write(&mut t, &mut d, TCCR1B, 0x18 | 1);
        let lv = levels(&mut t, &mut d, pin(0, 1), 1000);
        assert!(lv[300..].iter().all(|&v| v), "OC1A, TOP = ICR1");
        // Timer 2, mode 7 (TOP = OCR2A), OC2B with OCR2B = OCR2A.
        let mut d = vec![0; DATA_SIZE];
        let mut t = Timer::timer2();
        write(&mut t, &mut d, OCR2A, 99);
        write(&mut t, &mut d, OCR2B, 99);
        write(&mut t, &mut d, TCCR2A, 0x20 | 3);
        write(&mut t, &mut d, TCCR2B, 0x08 | 1);
        let lv = levels(&mut t, &mut d, pin(2, 3), 1000);
        assert!(lv[300..].iter().all(|&v| v), "OC2B, TOP = OCR2A");
    }

    /// Fast PWM with OCRnx = BOTTOM: a one-clock spike each period.
    #[test]
    fn fast_pwm_compare_at_bottom_is_a_spike() {
        let mut d = vec![0; DATA_SIZE];
        let mut t = Timer::timer0();
        write(&mut t, &mut d, TCCR0A, 0x80 | 3);
        write(&mut t, &mut d, TCCR0B, 1);
        let lv = levels(&mut t, &mut d, pin(2, 6), 1024);
        assert_eq!(lv.iter().filter(|&&v| v).count(), 4);
    }

    /// With ICR1 as TOP, ICF1 is set when the counter reaches TOP.
    #[test]
    fn icf1_set_at_top_when_icr1_is_top() {
        for wgm in [8u8, 10, 12, 14] {
            let mut d = vec![0; DATA_SIZE];
            let mut t = Timer::timer1();
            write16(&mut t, &mut d, ICR1L, 99);
            write(&mut t, &mut d, TCCR1A, wgm & 3);
            write(&mut t, &mut d, TCCR1B, (wgm & 0x0C) << 1 | 1);
            levels(&mut t, &mut d, pin(0, 1), 50);
            assert_eq!(d[TIFR1] & 0x20, 0, "mode {wgm}: not yet at TOP");
            levels(&mut t, &mut d, pin(0, 1), 60);
            assert_ne!(d[TIFR1] & 0x20, 0, "mode {wgm}: ICF1 at TOP");
        }
    }
}
