//! General-purpose and advanced timers (RM0008 §14–15, RM0368 §12–14):
//! up, down and centre-aligned counting with prescaler, auto-reload and
//! repetition counter, preload, update events, compare matches with the
//! output-compare and PWM modes, input capture, and the main output enable
//! of TIM1. Dead time, encoder, slave and DMA modes are not modelled.
//!
//! The counter is computed from the time when read; the timer has an event
//! at every update and at every compare match (so PWM edges are exact).

/// Status bits.
const UIF: u32 = 1;
const CR1_CEN: u32 = 1;

/// A timer.
#[derive(Debug, Clone)]
pub struct Timer {
    /// Its number.
    pub number: u8,
    /// On the APB2 clock.
    pub apb2: bool,
    /// Has the main output enable, repetition counter and break of TIM1.
    pub advanced: bool,
    /// 32-bit counter (TIM2 and TIM5 of the F4).
    wide: bool,
    channels: u8,
    cr1: u32,
    cr2: u32,
    smcr: u32,
    dier: u32,
    /// Status register.
    pub sr: u32,
    ccmr: [u32; 2],
    ccer: u32,
    psc: u32,
    arr: u32,
    rcr: u32,
    ccr: [u32; 4],
    bdtr: u32,
    dcr: u32,
    // Active (shadow) registers.
    psc_a: u32,
    arr_a: u32,
    rcr_a: u32,
    ccr_a: [u32; 4],
    /// Counter at `base` (a tick boundary), and the direction.
    base: u64,
    cnt: u32,
    down: bool,
    rep: u32,
    /// HCLK cycles per timer clock.
    div: u64,
    /// OCxREF of each channel.
    oref: [bool; 4],
    /// Last input level of each channel (capture edges).
    input: [bool; 4],
    next: u64,
}

impl Timer {
    /// Timer number `n` after reset: on the APB2 clock or not, with a main output
    /// enable (`advanced`), a 32-bit counter (`wide`) and `channels` channels.
    pub fn new(number: u8, apb2: bool, advanced: bool, wide: bool, channels: u8) -> Self {
        Self {
            number,
            apb2,
            advanced,
            wide,
            channels,
            cr1: 0,
            cr2: 0,
            smcr: 0,
            dier: 0,
            sr: 0,
            ccmr: [0; 2],
            ccer: 0,
            psc: 0,
            arr: if wide { u32::MAX } else { 0xffff },
            rcr: 0,
            ccr: [0; 4],
            bdtr: 0,
            dcr: 0,
            psc_a: 0,
            arr_a: if wide { u32::MAX } else { 0xffff },
            rcr_a: 0,
            ccr_a: [0; 4],
            base: 0,
            cnt: 0,
            down: false,
            rep: 0,
            div: 1,
            oref: [false; 4],
            input: [false; 4],
            next: u64::MAX,
        }
    }

    fn mask(&self) -> u32 {
        if self.wide {
            u32::MAX
        } else {
            0xffff
        }
    }

    /// Counting: enabled, and not blocked by a null auto-reload value
    /// (RM0008 §15.3.2). Either the preload or the shadow being non-zero
    /// lets it run, so a preloaded ARR still reaches the shadow.
    fn running(&self) -> bool {
        self.cr1 & CR1_CEN != 0 && (self.arr | self.arr_a) != 0
    }

    fn period(&self) -> u64 {
        self.div * (u64::from(self.psc_a) + 1)
    }

    /// Centre-aligned mode.
    fn center(&self) -> bool {
        self.cr1 >> 5 & 3 != 0
    }

    fn oc_mode(&self, k: usize) -> u32 {
        self.ccmr[k / 2] >> (8 * (k % 2) + 4) & 7
    }

    fn is_output(&self, k: usize) -> bool {
        self.ccmr[k / 2] >> (8 * (k % 2)) & 3 == 0
    }

    /// Counter value and the tick boundary at or before `now`.
    fn count_at(&self, now: u64) -> (u32, u64) {
        if !self.running() || now <= self.base {
            return (self.cnt, self.base);
        }
        let p = self.period();
        let ticks = (now - self.base) / p;
        // Events keep the counter between them monotonic and in range.
        let t = ticks.min(u64::from(u32::MAX)) as u32;
        let c = if self.down {
            self.cnt.wrapping_sub(t)
        } else {
            self.cnt.wrapping_add(t)
        };
        (c & self.mask(), self.base + ticks * p)
    }

    /// Bring `cnt` and `base` up to `now`.
    fn sync(&mut self, now: u64) {
        let (c, b) = self.count_at(now);
        self.cnt = c;
        self.base = b;
    }

    /// PWM reference of channel `k` at counter value `c`.
    fn pwm_ref(&self, k: usize, c: u32) -> Option<bool> {
        let lower = c < self.ccr_a[k];
        match self.oc_mode(k) {
            6 => Some(if self.down && !self.center() {
                c <= self.ccr_a[k] && self.ccr_a[k] != 0
            } else {
                lower
            }),
            7 => Some(if self.down && !self.center() {
                c > self.ccr_a[k]
            } else {
                !lower
            }),
            4 => Some(false),
            5 => Some(true),
            _ => None,
        }
    }

    fn refresh_refs(&mut self) {
        for k in 0..usize::from(self.channels) {
            if self.is_output(k) {
                if let Some(r) = self.pwm_ref(k, self.cnt) {
                    self.oref[k] = r;
                }
            }
        }
    }

    /// Ticks from the current state to the next event.
    fn ticks_to_event(&self) -> Option<u64> {
        let (c, arr) = (u64::from(self.cnt), u64::from(self.arr_a));
        let mut best = match (self.center(), self.down) {
            (true, true) => c,
            (true, false) => arr.saturating_sub(c),
            (false, true) => c + 1,
            (false, false) if c > arr => u64::from(self.mask()) - c + 1,
            (false, false) => arr - c + 1,
        };
        for k in 0..usize::from(self.channels) {
            // Matches matter to enabled outputs, compare interrupts and a
            // clear CCxIF that firmware may poll. Once that flag is set an
            // unused channel adds no events.
            let used = self.ccer >> (4 * k) & 5 != 0 || self.dier >> (k + 1) & 1 != 0;
            if !self.is_output(k) || !used && self.sr & 2 << k != 0 {
                continue;
            }
            let v = u64::from(self.ccr_a[k]);
            if self.down {
                if v < c {
                    best = best.min(c - v);
                }
                if self.center() && v >= 1 && v - 1 < c {
                    best = best.min(c - (v - 1));
                }
            } else if v > c && v <= arr {
                best = best.min(v - c);
            }
        }
        (best > 0).then_some(best)
    }

    fn schedule(&mut self) {
        self.next = match (self.running(), self.ticks_to_event()) {
            (true, Some(d)) => self.base + d * self.period(),
            (true, None) => self.base + self.period(),
            _ => u64::MAX,
        };
    }

    /// Cycle of the next event (`u64::MAX`: none).
    pub fn next_event(&self) -> u64 {
        self.next
    }

    /// Update event: reload the shadow registers.
    fn update(&mut self, flag: bool) {
        self.psc_a = self.psc;
        self.arr_a = self.arr;
        self.rcr_a = self.rcr;
        for k in 0..4 {
            self.ccr_a[k] = self.ccr[k];
        }
        if flag {
            self.sr |= UIF;
        }
    }

    /// Handle the event due at `now`; true if an output changed.
    pub fn service(&mut self, now: u64, div: u64) -> bool {
        if now < self.next {
            return false;
        }
        let before = self.oref;
        self.div = div;
        let (c0, arr) = (u64::from(self.cnt), u64::from(self.arr_a));
        let p = self.period();
        let ticks = (now - self.base) / p;
        self.base += ticks * p;
        // Ticks to the overflow, underflow or turnaround.
        let to_end = match (self.center(), self.down) {
            (false, false) if c0 > arr => u64::from(self.mask()) - c0 + 1,
            (false, false) => arr - c0 + 1,
            (false, true) => c0 + 1,
            (true, false) => arr.saturating_sub(c0),
            (true, true) => c0,
        };
        let uev = ticks >= to_end;
        self.cnt = match (uev, self.center(), self.down) {
            (false, _, false) => (c0 + ticks) as u32 & self.mask(),
            (false, _, true) => (c0 - ticks) as u32,
            (true, false, false) => 0,
            (true, false, true) => self.arr_a,
            (true, true, false) => {
                self.down = true;
                self.arr_a
            }
            (true, true, true) => {
                self.down = false;
                0
            }
        };
        if uev {
            if self.rep == 0 {
                self.rep = self.rcr_a;
                if self.cr1 & 2 == 0 {
                    self.update(true);
                }
                if self.cr1 & 8 != 0 {
                    // One-pulse mode stops at the update.
                    self.cr1 &= !CR1_CEN;
                }
            } else {
                self.rep -= 1;
            }
        }
        for k in 0..usize::from(self.channels) {
            if self.is_output(k) && self.cnt == self.ccr_a[k] {
                self.sr |= 2 << k;
                match self.oc_mode(k) {
                    1 => self.oref[k] = true,
                    2 => self.oref[k] = false,
                    3 => self.oref[k] = !self.oref[k],
                    _ => {}
                }
            }
        }
        self.refresh_refs();
        self.schedule();
        self.oref != before
    }

    /// Output level of channel `ch` (1–4) on its pin, if driven.
    pub fn output(&self, ch: u8, complementary: bool) -> Option<bool> {
        let k = usize::from(ch - 1);
        if k >= usize::from(self.channels) || !self.is_output(k) {
            return None;
        }
        if self.advanced && self.bdtr & 1 << 15 == 0 {
            return None;
        }
        let (en, pol) = if complementary { (2, 3) } else { (0, 1) };
        if self.ccer >> (4 * k + en) & 1 == 0 {
            return None;
        }
        let r = if complementary {
            !self.oref[k]
        } else {
            self.oref[k]
        };
        Some(r ^ (self.ccer >> (4 * k + pol) & 1 != 0))
    }

    /// Interrupt lines: bit 0 update, 1 capture/compare, 2 trigger and
    /// commutation, 3 break.
    pub fn irq(&self) -> u8 {
        let a = self.sr & self.dier;
        u8::from(a & UIF != 0)
            | u8::from(a & 0x1e != 0) << 1
            | u8::from(a & 0x60 != 0) << 2
            | u8::from(a & 0x80 != 0) << 3
    }

    /// The input of channel `ch` (1–4) changed to `level` at `now`.
    pub fn input_edge(&mut self, ch: u8, level: bool, now: u64) {
        let k = usize::from(ch - 1);
        if k >= 4 {
            return;
        }
        let rose = !self.input[k] && level;
        let fell = self.input[k] && !level;
        self.input[k] = level;
        if k >= usize::from(self.channels) || self.is_output(k) || self.ccer >> (4 * k) & 1 == 0 {
            return;
        }
        let falling = self.ccer >> (4 * k + 1) & 1 != 0;
        let both = falling && self.ccer >> (4 * k + 3) & 1 != 0;
        if both && (rose || fell) || !falling && rose || falling && !both && fell {
            let (c, _) = self.count_at(now);
            if self.sr & 2 << k != 0 {
                self.sr |= 1 << (9 + k);
            }
            self.ccr[k] = c;
            self.ccr_a[k] = c;
            self.sr |= 2 << k;
        }
    }

    /// The register at offset `off`, with the side effects of reading it.
    pub fn read(&mut self, off: u32, now: u64) -> u32 {
        match off {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => self.smcr,
            0x0c => self.dier,
            0x10 => self.sr,
            0x14 => 0,
            0x18 => self.ccmr[0],
            0x1c => self.ccmr[1],
            0x20 => self.ccer,
            0x24 => self.count_at(now).0,
            0x28 => self.psc,
            0x2c => self.arr,
            0x30 => self.rcr,
            0x34..=0x40 => self.ccr[((off - 0x34) / 4) as usize],
            0x44 => self.bdtr,
            0x48 => self.dcr,
            _ => 0,
        }
    }

    /// Write a register; true if outputs may have changed.
    pub fn write(&mut self, off: u32, v: u32, now: u64, div: u64) -> bool {
        let before = self.oref;
        let enables = (self.ccer, self.bdtr);
        self.div = div;
        self.sync(now);
        let was = self.running();
        match off {
            0x00 => {
                self.cr1 = v & 0x3ff;
                self.down = self.cr1 & 1 << 4 != 0 && !self.center() || self.center() && self.down;
            }
            0x04 => self.cr2 = v,
            0x08 => self.smcr = v,
            0x0c => self.dier = v & 0x7fff,
            0x10 => self.sr &= v,
            0x14 => {
                if v & 1 != 0 {
                    // UG: reinitialise the counter and update the shadows.
                    self.cnt = if self.down && !self.center() {
                        self.arr
                    } else {
                        0
                    };
                    self.base = now;
                    self.rep = self.rcr;
                    let flag = self.cr1 & 4 == 0;
                    self.update(false);
                    if flag {
                        self.sr |= UIF;
                    }
                }
                self.sr |= v & 0x1e;
            }
            0x18 => self.ccmr[0] = v,
            0x1c => self.ccmr[1] = v,
            0x20 => self.ccer = v & 0x3fff,
            0x24 => {
                self.cnt = v & self.mask();
                self.base = now;
            }
            0x28 => self.psc = v & 0xffff,
            0x2c => {
                self.arr = v & self.mask();
                if self.cr1 & 1 << 7 == 0 {
                    self.arr_a = self.arr;
                }
            }
            0x30 => self.rcr = v & 0xff,
            0x34..=0x40 => {
                let k = ((off - 0x34) / 4) as usize;
                self.ccr[k] = v & self.mask();
                // OCxPE: preload until the next update.
                if self.ccmr[k / 2] >> (8 * (k % 2) + 3) & 1 == 0 {
                    self.ccr_a[k] = self.ccr[k];
                }
            }
            0x44 => self.bdtr = v,
            0x48 => self.dcr = v,
            _ => {}
        }
        // Started, or unblocked by a non-zero ARR: count from now.
        if !was && self.running() {
            self.base = now;
        }
        // Forced and PWM levels follow at once.
        for k in 0..usize::from(self.channels) {
            if self.is_output(k) {
                match self.oc_mode(k) {
                    4 => self.oref[k] = false,
                    5 => self.oref[k] = true,
                    6 | 7 if self.running() || off == 0x14 => {
                        if let Some(r) = self.pwm_ref(k, self.cnt) {
                            self.oref[k] = r;
                        }
                    }
                    _ => {}
                }
            }
        }
        self.schedule();
        self.oref != before || (self.ccer, self.bdtr) != enables
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pwm_mode_1_edges_and_update_interrupt() {
        let mut t = Timer::new(2, false, false, false, 4);
        // PSC 0, ARR 99, CCR1 25, PWM1 on CH1, enabled, update interrupt.
        t.write(0x28, 0, 0, 1);
        t.write(0x2c, 99, 0, 1);
        t.write(0x34, 25, 0, 1);
        t.write(0x18, 6 << 4, 0, 1);
        t.write(0x20, 1, 0, 1);
        t.write(0x0c, 1, 0, 1);
        t.write(0x14, 1, 0, 1);
        t.write(0x10, 0, 0, 1);
        t.write(0x00, 1, 0, 1);
        assert_eq!(t.output(1, false), Some(true));
        let mut edges = Vec::new();
        for _ in 0..6 {
            let at = t.next_event();
            if t.service(at, 1) {
                edges.push((at, t.output(1, false).unwrap()));
            }
        }
        assert_eq!(
            edges,
            vec![
                (25, false),
                (100, true),
                (125, false),
                (200, true),
                (225, false),
                (300, true)
            ]
        );
        assert_eq!(t.irq() & 1, 1);
        assert_eq!(t.read(0x24, 350), 50);
        // Prescaler 3 takes effect at the next update.
        t.write(0x28, 3, 350, 1);
        assert_eq!(t.read(0x24, 360), 60);
        assert_eq!(t.next_event(), 400);
        t.service(400, 1);
        assert_eq!(t.next_event(), 400 + 25 * 4);
    }

    #[test]
    fn input_capture_and_down_counting() {
        let mut t = Timer::new(3, false, false, false, 4);
        t.write(0x2c, 999, 0, 1);
        t.write(0x18, 1, 0, 1);
        t.write(0x20, 1, 0, 1);
        t.write(0x00, 1, 0, 1);
        t.input_edge(1, true, 123);
        assert_eq!(t.read(0x34, 200), 123);
        assert_ne!(t.sr & 2, 0);
        let mut d = Timer::new(4, false, false, false, 4);
        d.write(0x2c, 9, 0, 1);
        d.write(0x24, 9, 0, 1);
        d.write(0x00, 1 | 1 << 4, 0, 1);
        assert_eq!(d.read(0x24, 4), 5);
        // The compare match at 0 sets CC1IF..CC4IF, then the underflow.
        assert_eq!(d.next_event(), 9);
        d.service(9, 1);
        assert_eq!(d.sr & 0x1e, 0x1e);
        let at = d.next_event();
        assert_eq!(at, 10);
        d.service(at, 1);
        assert_eq!(d.read(0x24, 10), 9);
        assert_ne!(d.sr & UIF, 0);
    }

    #[test]
    fn null_auto_reload_blocks_the_counter() {
        // Up, down and centre-aligned; the first event after ARR becomes 9.
        for (cr1, next) in [(1, 1010), (1 | 1 << 4, 1001), (1 | 1 << 5, 1009)] {
            let mut t = Timer::new(2, false, false, false, 4);
            t.write(0x2c, 0, 0, 1);
            t.write(0x00, cr1, 0, 1);
            assert_eq!(t.next_event(), u64::MAX, "cr1 {cr1:#x}");
            assert_eq!(t.read(0x24, 1000), 0);
            assert_eq!(t.sr & UIF, 0);
            // A non-zero ARR restarts it from the write.
            t.write(0x2c, 9, 1000, 1);
            assert_eq!(t.next_event(), next, "cr1 {cr1:#x}");
        }
    }

    #[test]
    fn compare_flag_is_set_on_a_disabled_channel() {
        let mut t = Timer::new(2, false, false, false, 4);
        // CH1 frozen output, not enabled, no interrupt; CCR1 30, ARR 99.
        t.write(0x2c, 99, 0, 1);
        t.write(0x34, 30, 0, 1);
        t.write(0x00, 1, 0, 1);
        while t.sr & 2 == 0 && t.next_event() <= 30 {
            t.service(t.next_event(), 1);
        }
        assert_ne!(t.read(0x10, 31) & 2, 0);
        // Once the flag is set the channel adds no events.
        assert_eq!(t.next_event(), 100);
    }
}
