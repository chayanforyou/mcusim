//! Timers 1–5 and the output compare modules (OC1–OC4 on RD0–RD3).
//!
//! A timer (internal clock) counts at the end of every prescaled cycle; on
//! the increment where it equals its period register it becomes 0 and sets
//! its interrupt flag. An output compare module drives its pin from Timer2 or
//! Timer3 (OCTSEL): single compares (OCM 1–3), one or continuous pulses from
//! OCxR to OCxRS (4, 5), and PWM (6, 7), high while the count is below OCxR,
//! which takes OCxRS at every period.
//!
//! Timer1 is verified against the MPLAB X simulator; the rest follows the
//! dsPIC30F Family Reference Manual. Assumed: Timers 2–5 start as Timer1
//! does, and a PWM output is low until its timer runs. Not modelled: external
//! clocks, gated and 32-bit counting, the PWM fault input (OCM 7 runs as 6).

use crate::cpu::{Dspic, IFS0, INF};
use crate::trace::Kind;

/// Word indices of each timer's TMRx, PRx and TxCON.
const REGS: [[usize; 3]; 5] = [
    [0x80, 0x81, 0x82],
    [0x83, 0x86, 0x88],
    [0x85, 0x87, 0x89],
    [0x8A, 0x8D, 0x8F],
    [0x8C, 0x8E, 0x90],
];
/// Interrupt flags of the timers and the output compare modules: (IFS
/// register, mask).
const TIMER_FLAG: [(usize, u16); 5] = [
    (0, 1 << 3),
    (0, 1 << 6),
    (0, 1 << 7),
    (1, 1 << 5),
    (1, 1 << 6),
];
const OC_FLAG: [(usize, u16); 4] = [(0, 1 << 2), (0, 1 << 5), (1, 1 << 3), (1, 1 << 4)];
/// Word index of OC1RS; each module has OCxRS, OCxR and OCxCON.
const OC1RS: usize = 0xC0;
const TIMER3: usize = 2;

/// A timer register.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TimerReg {
    Count,
    Period,
    Control,
}

/// The timer (from 0) and its register at word index `i`.
pub(crate) fn timer_reg(i: usize) -> Option<(usize, TimerReg)> {
    use TimerReg::{Control, Count, Period};
    if !(0x80..=0x90).contains(&i) {
        return None;
    }
    REGS.iter().enumerate().find_map(|(n, regs)| {
        let k = regs.iter().position(|&r| r == i)?;
        Some((n, [Count, Period, Control][k]))
    })
}

/// Word index `i` is a register of OC1–OC4.
pub(crate) fn is_oc_reg(i: usize) -> bool {
    (OC1RS..OC1RS + 12).contains(&i)
}

/// A timer: it held `ref_v` at the start of cycle `ref_c`.
#[derive(Clone, Debug)]
pub(crate) struct Timer {
    on: bool,
    ref_c: u64,
    ref_v: u16,
    prescale: u64,
    /// Its next period match.
    pub next: u64,
}

impl Default for Timer {
    fn default() -> Self {
        Self {
            on: false,
            ref_c: 0,
            ref_v: 0,
            prescale: 1,
            next: INF,
        }
    }
}

/// An output compare module.
#[derive(Clone, Debug)]
pub(crate) struct OutputCompare {
    level: bool,
    /// A single compare or pulse is over.
    done: bool,
    /// Its next compare match.
    pub next: u64,
}

impl Default for OutputCompare {
    fn default() -> Self {
        Self {
            level: false,
            done: false,
            next: INF,
        }
    }
}

/// Increments that take a timer from `v` to `to`, at least one; `None` if it
/// never gets there with period register `pr`.
fn increments(v: u16, to: u16, pr: u16) -> Option<u64> {
    let (v, to, pr) = (u64::from(v), u64::from(to), u64::from(pr));
    if to > v && (to <= pr || v > pr) {
        Some(to - v)
    } else if to <= pr {
        // Round through 0, from PR or (above it) from 0xFFFF.
        Some(if v <= pr { pr } else { 0xFFFF } - v + 1 + to)
    } else {
        None
    }
}

/// Value after `n` increments from `v` with period register `pr`.
fn advance(v: u16, n: u64, pr: u16) -> u16 {
    let to_zero = increments(v, 0, pr).unwrap_or(INF);
    if n < to_zero {
        (u64::from(v) + n) as u16
    } else {
        ((n - to_zero) % (u64::from(pr) + 1)) as u16
    }
}

impl Dspic {
    // ------------------------------------------------------------ timers

    /// TMRx in cycle `c`.
    pub(crate) fn timer_value(&self, n: usize, c: u64) -> u16 {
        let t = &self.timers[n];
        let [count, period, _] = REGS[n];
        if !t.on {
            return self.memory[count];
        }
        advance(
            t.ref_v,
            c.saturating_sub(t.ref_c) / t.prescale,
            self.memory[period],
        )
    }

    /// Move the timer's reference to its last increment before cycle `c`.
    fn timer_rebase(&mut self, n: usize, c: u64) {
        let v = self.timer_value(n, c);
        let t = &mut self.timers[n];
        if t.on && c > t.ref_c {
            t.ref_c += (c - t.ref_c) / t.prescale * t.prescale;
            t.ref_v = v;
        }
    }

    /// The cycle in which the timer increments to `to`, after its reference.
    fn timer_reaches(&self, n: usize, to: u16) -> u64 {
        let t = &self.timers[n];
        match increments(t.ref_v, to, self.memory[REGS[n][1]]) {
            Some(k) if t.on => (t.ref_c + k * t.prescale).saturating_sub(1),
            _ => INF,
        }
    }

    /// The cycle of the timer's next period match (not of an overflow).
    fn timer_match(&self, n: usize) -> u64 {
        let t = &self.timers[n];
        if !t.on {
            return INF;
        }
        let (v, pr) = (u64::from(t.ref_v), u64::from(self.memory[REGS[n][1]]));
        let incs = if v <= pr { pr } else { 0x1_0000 + pr } - v + 1;
        (t.ref_c + incs * t.prescale).saturating_sub(1)
    }

    pub(crate) fn timer_write(&mut self, n: usize, reg: TimerReg, new: u16, c: u64) -> u16 {
        let [count, period, control] = REGS[n];
        match reg {
            TimerReg::Count => {
                self.memory[count] = new;
                (self.timers[n].ref_c, self.timers[n].ref_v) = (c + 1, new);
            }
            TimerReg::Period => {
                self.timer_rebase(n, c);
                self.memory[period] = new;
            }
            TimerReg::Control => {
                if new & 0x0002 != 0 {
                    self.warn(c, format!("Timer{} external clock not modelled", n + 1));
                }
                if new & 0x0040 != 0 {
                    self.warn(c, format!("Timer{} gate mode not modelled", n + 1));
                }
                if new & 0x0008 != 0 && matches!(n, 1 | 3) {
                    self.warn(c, format!("Timer{} 32-bit mode not modelled", n + 1));
                }
                let on = new & 0x8000 != 0;
                let ps = [1, 8, 64, 256][usize::from(new >> 4 & 3)];
                if on && !self.timers[n].on {
                    self.timers[n] = Timer {
                        on,
                        ref_c: (c as i64 + 1 + self.params.t1_start_delay).max(0) as u64,
                        ref_v: self.memory[count],
                        prescale: ps,
                        next: INF,
                    };
                } else if !on && self.timers[n].on {
                    self.memory[count] = self.timer_value(n, c + 1);
                    self.timers[n].on = false;
                } else if on && ps != self.timers[n].prescale {
                    self.timer_rebase(n, c + 1);
                    self.timers[n].prescale = ps;
                }
                self.memory[control] = new;
            }
        }
        self.timers[n].next = self.timer_match(n);
        for k in 0..4 {
            if self.oc_timer(k) == n {
                // A PWM output starts high when its timer does.
                if self.oc_mode(k) >= 6 && reg == TimerReg::Control && self.timers[n].on {
                    self.oc[k].level = self.timer_value(n, c + 1) < self.oc_reg(k, 1);
                }
                self.oc_schedule(k, c + 1);
                self.oc_drive(c);
            }
        }
        new
    }

    /// The timer's period match in cycle `t`.
    pub(crate) fn timer_event(&mut self, n: usize, t: u64) {
        self.set_flag(TIMER_FLAG[n], t);
        (self.timers[n].ref_c, self.timers[n].ref_v) = (t + 1, 0);
        self.timers[n].next = self.timer_match(n);
        for k in 0..4 {
            if self.oc_timer(k) == n && self.oc_mode(k) >= 6 {
                let duty = self.oc_reg(k, 0);
                self.memory[OC1RS + 3 * k + 1] = duty;
                self.oc[k].level = duty > 0;
                self.oc_schedule(k, t + 1);
                self.oc_drive(t);
            }
        }
        if n == TIMER3 {
            self.adc_timer3(t);
        }
    }

    /// Set an interrupt flag in cycle `t`.
    fn set_flag(&mut self, (reg, mask): (usize, u16), t: u64) {
        self.memory[IFS0 + reg] |= mask;
        let v = self.memory[IFS0 + reg];
        self.record(t, Kind::Hw(["IFS0", "IFS1"][reg], v));
    }

    // ------------------------------------------------------------ output compare

    /// OCxRS (0), OCxR (1) or OCxCON (2) of module `k` (from 0).
    fn oc_reg(&self, k: usize, reg: usize) -> u16 {
        self.memory[OC1RS + 3 * k + reg]
    }

    fn oc_mode(&self, k: usize) -> u16 {
        self.oc_reg(k, 2) & 7
    }

    /// Its timer: Timer2 or Timer3.
    fn oc_timer(&self, k: usize) -> usize {
        1 + usize::from(self.oc_reg(k, 2) >> 3 & 1)
    }

    /// The level of a port pin driven by an output compare module.
    pub(crate) fn oc_pin(&self, port: char, bit: u8) -> Option<bool> {
        let k = usize::from(bit);
        (port == 'D' && k < 4 && self.oc_mode(k) != 0).then(|| self.oc[k].level)
    }

    /// Record port D's levels after a change in cycle `c`.
    fn oc_drive(&mut self, c: u64) {
        if let Some(d) = self.device.ports.iter().position(|p| p.name == 'D') {
            self.update_port(d, c);
        }
    }

    pub(crate) fn oc_write(&mut self, i: usize, old: u16, new: u16, c: u64) -> u16 {
        let (k, reg) = ((i - OC1RS) / 3, (i - OC1RS) % 3);
        // OCxR is read-only in the PWM modes.
        if reg == 1 && self.oc_mode(k) >= 6 {
            return old;
        }
        let was = self.oc_pin('D', k as u8);
        self.memory[i] = new;
        if reg == 2 && new & 0xF != old & 0xF {
            self.oc[k].done = false;
            let timer = self.oc_timer(k);
            self.oc[k].level = match new & 7 {
                2 => true,
                3 => was.unwrap_or(false),
                6 | 7 => {
                    self.timers[timer].on && self.timer_value(timer, c + 1) < self.oc_reg(k, 1)
                }
                _ => false,
            };
        }
        self.oc_schedule(k, c + 1);
        self.oc_drive(c);
        new
    }

    /// Find module `k`'s next compare match from cycle `c` on.
    fn oc_schedule(&mut self, k: usize, c: u64) {
        let (mode, n, high) = (self.oc_mode(k), self.oc_timer(k), self.oc[k].level);
        self.timer_rebase(n, c);
        let to = match mode {
            1..=3 if !self.oc[k].done => Some(self.oc_reg(k, 1)),
            4 | 5 if !self.oc[k].done => Some(self.oc_reg(k, usize::from(!high))),
            6 | 7 if high => Some(self.oc_reg(k, 1)),
            _ => None,
        };
        self.oc[k].next = to.map_or(INF, |to| self.timer_reaches(n, to));
    }

    /// Module `k`'s compare match in cycle `t`.
    pub(crate) fn oc_event(&mut self, k: usize, t: u64) {
        let (mode, oc) = (self.oc_mode(k), &mut self.oc[k]);
        oc.level = !oc.level;
        // The single modes stop after their edge, a pulse after its end.
        oc.done = matches!(mode, 1 | 2) || (mode == 4 && !oc.level);
        if mode < 4 || (mode < 6 && !oc.level) {
            self.set_flag(OC_FLAG[k], t);
        }
        self.oc_schedule(k, t + 1);
        self.oc_drive(t);
    }
}

#[cfg(test)]
mod tests {
    use crate::{Analog, Device, Dspic, DSPIC30F2010, DSPIC30F4013};

    const PR2: u16 = 0x10C;
    const T2CON: u16 = 0x110;
    const PR3: u16 = 0x10E;
    const T3CON: u16 = 0x112;
    const OC1RS: u16 = 0x180;
    const OC1R: u16 = 0x182;
    const OC1CON: u16 = 0x184;
    const ADCON1: u16 = 0x2A0;
    const ADCON2: u16 = 0x2A2;
    const ADCON3: u16 = 0x2A4;
    const ADCHS: u16 = 0x2A6;
    const ADCSSL: u16 = 0x2AA;

    /// A device in an endless loop.
    fn idle(dev: &'static Device) -> Dspic {
        let mut d = Dspic::new(dev, &[(0, 0x37_FFFF)].into_iter().collect(), None);
        for (k, a) in d.analog.iter_mut().enumerate() {
            *a = Analog::Volts(0.3 * k as f64);
        }
        d
    }

    fn set(d: &mut Dspic, regs: &[(u16, u16)]) {
        for &(a, v) in regs {
            let c = d.cycle();
            d.sfr_write(a, v, c, false);
        }
    }

    fn reg(d: &Dspic, a: u16) -> u16 {
        d.memory[usize::from(a / 2)]
    }

    /// RD0's changes: (cycle, level).
    fn rd0(d: &mut Dspic) -> Vec<(u64, Option<bool>)> {
        d.take_pin_events()
            .iter()
            .filter(|e| (e.port, e.bit) == ('D', 0))
            .map(|e| (e.cycle, e.level))
            .collect()
    }

    #[test]
    fn output_compare_pwm_takes_a_new_duty_at_the_period() {
        let mut d = idle(&DSPIC30F2010);
        // Period 100 counts of 8 cycles; 30, then 60 counts high.
        set(&mut d, &[(PR2, 99), (OC1R, 30), (OC1RS, 60), (OC1CON, 6)]);
        assert_eq!(d.pin('D', 0), Some(false));
        d.take_pin_events();
        set(&mut d, &[(T2CON, 0x8010)]);
        d.run(2000).unwrap();
        let e = rd0(&mut d);
        assert_eq!(e[0], (0, Some(true)));
        let at: Vec<u64> = e.iter().map(|e| e.0).collect();
        assert_eq!(at[1] / 8, 29);
        assert_eq!([at[3] - at[2], at[4] - at[2]], [480, 800]);
        // T2IF, and OC1IF stays clear.
        assert_eq!(reg(&d, 0x84) & 0x44, 0x40);
    }

    #[test]
    fn output_compare_pwm_reaches_both_ends() {
        for (duty, level) in [(0, false), (100, true)] {
            let mut d = idle(&DSPIC30F4013);
            set(
                &mut d,
                &[(PR3, 99), (OC1R, duty), (OC1RS, duty), (OC1CON, 0xE)],
            );
            set(&mut d, &[(T3CON, 0x8000)]);
            d.run(250).unwrap();
            d.take_pin_events();
            d.run(1000).unwrap();
            assert_eq!((rd0(&mut d).len(), d.pin('D', 0)), (0, Some(level)));
        }
    }

    #[test]
    fn output_compare_single_toggle_and_pulse_modes() {
        // Levels after the compares at 10 (OC1R) and 40 (OC1RS), period 100.
        let run = |mode| {
            let mut d = idle(&DSPIC30F2010);
            set(
                &mut d,
                &[(PR2, 99), (OC1R, 10), (OC1RS, 40), (OC1CON, mode)],
            );
            set(&mut d, &[(T2CON, 0x8000)]);
            d.run(300).unwrap();
            let e = rd0(&mut d);
            let edges = e.iter().filter(|e| e.0 > 0).map(|e| e.0 / 10).collect();
            (e[1].1, edges, reg(&d, 0x84) & 4 != 0)
        };
        let low = Some(false);
        assert_eq!(run(1), (low, vec![0], true));
        assert_eq!(run(2), (Some(true), vec![0], true));
        assert_eq!(run(3), (low, vec![0, 10, 20], true));
        assert_eq!(run(4), (low, vec![0, 3], true));
        assert_eq!(run(5), (low, vec![0, 3, 10, 13, 20, 23], true));
    }

    #[test]
    fn the_adc_converts_by_itself_after_the_sample_time() {
        // SSRC = 7, 4 TAD of sampling, TAD = 8 cycles.
        for (dev, tad, code) in [(&DSPIC30F2010, 12, 184), (&DSPIC30F4013, 14, 737)] {
            let mut d = idle(dev);
            set(&mut d, &[(ADCON3, 0x040F), (ADCHS, 3), (ADCON1, 0x80E0)]);
            set(&mut d, &[(ADCON1, 0x80E2)]);
            let end = 8 * (4 + tad);
            d.run(end - 4).unwrap();
            assert_eq!(reg(&d, ADCON1) & 3, 0, "{}: converting", dev.name);
            d.run(end + 4).unwrap();
            assert_eq!(reg(&d, ADCON1) & 3, 1, "{}: done", dev.name);
            assert_eq!(reg(&d, 0x280), code, "{}", dev.name);
        }
    }

    #[test]
    fn the_adc_scans_its_inputs_on_timer3() {
        let mut d = idle(&DSPIC30F4013);
        // ASAM, SSRC = 2; inputs AN1, AN4 and AN9, an interrupt every 3.
        set(&mut d, &[(ADCON2, 0x0408), (ADCSSL, 0x0212), (PR3, 499)]);
        set(&mut d, &[(ADCON1, 0x8044), (T3CON, 0x8000)]);
        d.run(1400).unwrap();
        assert_eq!(reg(&d, 0x84) & 0x800, 0);
        d.run(1600).unwrap();
        assert_eq!(reg(&d, 0x84) & 0x800, 0x800);
        let codes = [0x280, 0x282, 0x284].map(|a| reg(&d, a));
        assert_eq!(codes, [245, 983, 2211]);
    }
}
