//! The LED PWM controller (LEDC; ESP32 Technical Reference Manual, chapter
//! "LED PWM Controller"): four high-speed and four low-speed timers, eight
//! high-speed and eight low-speed channels.
//!
//! Timers: counter of DUTY_RES bits (at most 20) clocked by the source
//! (TICK_SEL: high-speed APB or REF_TICK; low-speed SLOW_CLK, which is APB
//! or RTC8M by LEDC_CONF bit 0, or REF_TICK) divided by CLK_DIV, an 18-bit
//! number with 8 fractional bits; it overflows every 2^DUTY_RES counts.
//! PAUSE stops it, RST holds it at 0 (the reset state). A low-speed timer's
//! other fields take effect when PARA_UP is written.
//!
//! Channels: the output goes high when the selected timer reaches HPOINT
//! and low when it reaches HPOINT + DUTY (whichever happens later wins a
//! tie, so DUTY 0 stays low and a DUTY of 2^DUTY_RES, never reached, stays
//! high); with SIG_OUT_EN clear it is IDLE_LV. DUTY has 4 fractional bits:
//! in DUTY[3:0] of every 16 periods the low point is one count later.
//! Writing DUTY_START (on a low-speed channel, with PARA_UP) loads HPOINT
//! and DUTY at the timer's next overflow; then every DUTY_CYCLE periods the
//! duty goes up (DUTY_INC) or down by DUTY_SCALE, DUTY_NUM times. After the
//! last step DUTY_START clears and DUTY_CHNG_END is raised; DUTY_RD reads
//! the duty in effect. Timer overflows raise their interrupt bits too.
//!
//! Timing: positions are kept in 1/4352 CPU cycles, exact for every source
//! and divider, so the long-run frequency is exact. Each count is placed at
//! its exact (fractional) time and each output edge at the first CPU cycle
//! at or after it, so with a fractional divider the period alternates
//! between the neighbouring whole numbers of cycles. Only output edges (and
//! overflows while a duty change, fade or overflow interrupt waits on them)
//! are events, never single counts.
//!
//! Checked with the ESP-IDF LEDC driver through Arduino's `ledcAttach`,
//! `ledcWrite`, `analogWrite`, `ledcChangeFrequency` and `ledcFade` and a
//! register-level program (tests `arduino_pwm.rs`, `chip.rs`). Reset values
//! are those of ESP-IDF's `ledc_reg.h`. Assumed: which periods get the
//! extra count of the fractional duty (spread evenly), the first fade step
//! DUTY_CYCLE periods after the load, DUTY_CYCLE 0 acting as 1, a CLK_DIV
//! below 1.0 acting as 1.0, RTC8M at 8.5 MHz, HPOINT / DUTY / fade
//! parameters, TIMER_SEL, SIG_OUT_EN and IDLE_LV changes, and high-speed
//! timer settings, taking effect at once except as said above, a change of
//! divider or resolution keeping the count, and the counter position, as
//! seen by the outputs, during RST. Not modelled: the register clock gate
//! (CLK_EN), the edge dithering of the real fractional divider (as above),
//! output inversion in the GPIO matrix.

const D: u64 = 256 * 17;
const N_CH: usize = 16;
const N_TIMER: usize = 8;

const PARA_UP_CH: u32 = 1 << 4;
const PAUSE: u32 = 1 << 23;
const RST: u32 = 1 << 24;
const TICK_SEL: u32 = 1 << 25;
const PARA_UP_TIMER: u32 = 1 << 26;
const DUTY_INC: u32 = 1 << 30;
const DUTY_START: u32 = 1 << 31;

/// Where a channel's duty change is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Change {
    Idle,
    /// DUTY_START written on a low-speed channel, PARA_UP not yet.
    Requested,
    /// Waiting for the timer's overflow to load the duty.
    Armed,
    /// Steps left, and periods to the next one.
    Fading {
        left: u32,
        wait: u32,
    },
}

#[derive(Debug, Clone)]
struct Channel {
    conf0: u32,
    hpoint: u32,
    duty: u32,
    conf1: u32,
    /// HPOINT and duty (with 4 fractional bits) in effect.
    hpoint_in_effect: u64,
    duty_in_effect: u32,
    change: Change,
    /// A known level: (period, count, level); count `None` is before the
    /// period's first count.
    snap: (u64, Option<u64>, bool),
    /// The output signal.
    level: bool,
    next: u64,
}

impl Channel {
    fn new() -> Self {
        Self {
            conf0: 0,
            hpoint: 0,
            duty: 0,
            conf1: DUTY_INC,
            hpoint_in_effect: 0,
            duty_in_effect: 0,
            change: Change::Idle,
            snap: (0, None, false),
            level: false,
            next: u64::MAX,
        }
    }
}

#[derive(Debug, Clone)]
struct Timer {
    /// Configuration as written, and in effect.
    written: u32,
    conf: u32,
    /// Counting: period `period_index` began at sub-cycle `origin`. Stopped: the count
    /// is `count` and `part` sub-cycles (of `tick` per count) into it.
    origin: Option<i128>,
    period_index: u64,
    count: u64,
    part: u64,
    tick: u64,
    /// The last period whose start (the overflow into it) was handled.
    done: u64,
}

/// The controller.
#[derive(Debug, Clone)]
pub(crate) struct Ledc {
    channels: [Channel; N_CH],
    timers: [Timer; N_TIMER],
    int_raw: u32,
    int_ena: u32,
    conf: u32,
    cpu_mhz: u64,
    /// CPU cycles per APB cycle.
    cpu_div: u64,
    next: u64,
}

impl Ledc {
    pub fn new(cpu_mhz: u64, cpu_div: u64) -> Self {
        let timer = Timer {
            written: RST,
            conf: RST,
            origin: None,
            period_index: 0,
            count: 0,
            part: 0,
            tick: 1,
            done: 0,
        };
        Self {
            channels: std::array::from_fn(|_| Channel::new()),
            timers: std::array::from_fn(|_| timer.clone()),
            int_raw: 0,
            int_ena: 0,
            conf: 0,
            cpu_mhz,
            cpu_div,
            next: u64::MAX,
        }
    }

    /// Output signal `k` (0–7 high-speed, 8–15 low-speed channels).
    pub fn signal(&self, k: usize) -> bool {
        self.channels[k].level
    }

    /// The interrupt line.
    pub fn irq(&self) -> bool {
        self.int_raw & self.int_ena != 0
    }

    pub fn next_event(&self) -> u64 {
        self.next
    }

    // --- Timers ------------------------------------------------------

    /// Sub-cycles per count of timer `t`.
    fn tick(&self, t: usize) -> u64 {
        let conf = self.timers[t].conf;
        let div = u64::from(conf >> 5 & 0x3_ffff).max(256);
        let src = if conf & TICK_SEL == 0 {
            // REF_TICK, 1 MHz.
            17 * self.cpu_mhz
        } else if t < 4 || self.conf & 1 != 0 {
            17 * self.cpu_div
        } else {
            // RTC8M, 8.5 MHz.
            2 * self.cpu_mhz
        };
        div * src
    }

    /// Counts per period of timer `t`.
    fn counts(&self, t: usize) -> u64 {
        1 << (self.timers[t].conf & 31).min(20)
    }

    /// Timer `t`'s (period, count, sub-cycles into the count) at `now`.
    fn pos(&self, t: usize, now: u64) -> (u64, u64, u64) {
        let tm = &self.timers[t];
        let Some(origin) = tm.origin else {
            return (tm.period_index, tm.count, tm.part);
        };
        let tick = u128::from(tm.tick);
        let e = (i128::from(now) * i128::from(D) - origin).max(0) as u128;
        let period = tick * u128::from(self.counts(t));
        let r = e % period;
        (
            tm.period_index + (e / period) as u64,
            (r / tick) as u64,
            (r % tick) as u64,
        )
    }

    /// The CPU cycle at which timer `t` reaches count `x` of period `k`.
    fn cycle_of(&self, t: usize, k: u64, x: u64) -> u64 {
        let tm = &self.timers[t];
        let Some(origin) = tm.origin else {
            return u64::MAX;
        };
        let counts = i128::from(k - tm.period_index) * i128::from(self.counts(t)) + i128::from(x);
        let sub = (origin + counts * i128::from(tm.tick)).max(0);
        u64::try_from((sub + i128::from(D) - 1) / i128::from(D)).unwrap_or(u64::MAX)
    }

    /// Does an overflow of timer `t` matter (a duty change or an interrupt
    /// waits for it)?
    fn wants_overflow(&self, t: usize) -> bool {
        (self.int_ena & !self.int_raw) >> t & 1 != 0
            || (0..N_CH).any(|i| {
                self.timer_of(i) == t
                    && matches!(
                        self.channels[i].change,
                        Change::Armed | Change::Fading { .. }
                    )
            })
    }

    // --- Channels ----------------------------------------------------

    fn timer_of(&self, i: usize) -> usize {
        i / 8 * 4 + (self.channels[i].conf0 & 3) as usize
    }

    /// (high point, low point) of channel `i` in period `k`.
    fn points(&self, i: usize, k: u64) -> (u64, u64) {
        let c = &self.channels[i];
        let f = u64::from(c.duty_in_effect & 15);
        let extra = (k + 1) * f / 16 - k * f / 16;
        (
            c.hpoint_in_effect,
            c.hpoint_in_effect + u64::from(c.duty_in_effect >> 4) + extra,
        )
    }

    /// The level after counts `from..=to` of period `k`, from `level`.
    fn step(&self, i: usize, k: u64, from: u64, to: u64, level: bool) -> bool {
        let n = self.counts(self.timer_of(i));
        let (h, l) = self.points(i, k);
        let hit = |x: u64| x < n && (from..=to).contains(&x);
        if hit(l) {
            false
        } else if hit(h) {
            true
        } else {
            level
        }
    }

    /// Channel `i`'s counter-driven level at count `c` of period `q`.
    fn level(&self, i: usize, q: u64, c: u64) -> bool {
        let (p, c0, s) = self.channels[i].snap;
        let from = c0.map_or(0, |c0| c0 + 1);
        if q < p || q == p && c0.is_some_and(|c0| c < c0) {
            return s;
        }
        if q == p {
            return self.step(i, p, from, c, s);
        }
        let n = self.counts(self.timer_of(i));
        let end = self.step(i, p, from, n - 1, s);
        // A period that reaches its high point ends low unless it never
        // reaches its low point.
        let (h, l) = self.points(i, q - 1);
        let start = if q - 1 > p && h < n { l >= n } else { end };
        self.step(i, q, 0, c, start)
    }

    fn level_now(&self, i: usize, now: u64) -> bool {
        let (q, c, _) = self.pos(self.timer_of(i), now);
        self.level(i, q, c)
    }

    /// The cycle of channel `i`'s next level change after `now`.
    fn next_change(&self, i: usize, now: u64) -> u64 {
        let t = self.timer_of(i);
        if self.timers[t].origin.is_none() {
            return u64::MAX;
        }
        let (q, c, _) = self.pos(t, now);
        let level = self.level(i, q, c);
        let n = self.counts(t);
        let ch = &self.channels[i];
        let low_point = ch.hpoint_in_effect + u64::from(ch.duty_in_effect >> 4);
        // Steady: never set, or set and cleared at once, or never cleared.
        let steady = if level {
            low_point >= n
        } else {
            ch.hpoint_in_effect >= n || ch.duty_in_effect == 0
        };
        if steady {
            return u64::MAX;
        }
        // The fractional duty repeats every 16 periods.
        for k in q..q + 18 {
            let (h, l) = self.points(i, k);
            for x in [h, l] {
                if x < n && (k > q || x > c) && self.step(i, k, x, x, level) != level {
                    return self.cycle_of(t, k, x);
                }
            }
        }
        u64::MAX
    }

    /// The overflow into period `k` of timer `t`.
    fn overflow(&mut self, t: usize, k: u64) {
        self.int_raw |= 1 << t;
        let n = self.counts(t);
        for i in 0..N_CH {
            let change = self.channels[i].change;
            if self.timer_of(i) != t || !matches!(change, Change::Armed | Change::Fading { .. }) {
                continue;
            }
            let end = self.level(i, k - 1, n - 1);
            let ch = &mut self.channels[i];
            let cycle = (ch.conf1 >> 10 & 0x3ff).max(1);
            let next = match change {
                Change::Armed => {
                    ch.hpoint_in_effect = u64::from(ch.hpoint);
                    ch.duty_in_effect = ch.duty;
                    Change::Fading {
                        left: ch.conf1 >> 20 & 0x3ff,
                        wait: cycle,
                    }
                }
                Change::Fading { left, wait: 1 } => {
                    let scale = (ch.conf1 & 0x3ff) << 4;
                    ch.duty_in_effect = if ch.conf1 & DUTY_INC != 0 {
                        (ch.duty_in_effect + scale).min(0x1ff_ffff)
                    } else {
                        ch.duty_in_effect.saturating_sub(scale)
                    };
                    Change::Fading {
                        left: left - 1,
                        wait: cycle,
                    }
                }
                Change::Fading { left, wait } => Change::Fading {
                    left,
                    wait: wait - 1,
                },
                c => c,
            };
            let finished = next
                == Change::Fading {
                    left: 0,
                    wait: cycle,
                };
            ch.change = if finished { Change::Idle } else { next };
            ch.snap = (k, None, end);
            self.int_raw |= u32::from(finished) << (8 + i);
        }
    }

    /// Handle the overflows due by `now` and update the outputs; true if
    /// one changed.
    fn advance(&mut self, now: u64) -> bool {
        for t in 0..N_TIMER {
            if self.timers[t].origin.is_none() {
                continue;
            }
            let q = self.pos(t, now).0;
            while self.timers[t].done < q && self.wants_overflow(t) {
                let k = self.timers[t].done + 1;
                self.overflow(t, k);
                self.timers[t].done = k;
            }
            self.timers[t].done = q;
        }
        let mut changed = false;
        for i in 0..N_CH {
            let c0 = self.channels[i].conf0;
            let sig = if c0 & 1 << 2 != 0 {
                self.level_now(i, now)
            } else {
                c0 & 1 << 3 != 0
            };
            changed |= std::mem::replace(&mut self.channels[i].level, sig) != sig;
        }
        changed
    }

    fn reschedule(&mut self, now: u64) {
        for i in 0..N_CH {
            self.channels[i].next = if self.channels[i].conf0 & 1 << 2 != 0 {
                self.next_change(i, now)
            } else {
                u64::MAX
            };
        }
        let overflows = (0..N_TIMER)
            .filter(|&t| self.wants_overflow(t))
            .map(|t| self.cycle_of(t, self.timers[t].done + 1, 0));
        self.next = self
            .channels
            .iter()
            .map(|c| c.next)
            .chain(overflows)
            .min()
            .unwrap_or(u64::MAX);
    }

    /// Change the configuration at `now` with `f`: the timers keep their
    /// counts and the channels their levels.
    fn reconfigure(&mut self, now: u64, f: impl FnOnce(&mut Self)) {
        let levels: [bool; N_CH] = std::array::from_fn(|i| self.level_now(i, now));
        for t in 0..N_TIMER {
            let (n, c, part) = self.pos(t, now);
            let tm = &mut self.timers[t];
            (tm.period_index, tm.count, tm.part, tm.origin) = (n, c, part, None);
        }
        f(self);
        for t in 0..N_TIMER {
            let (tick, counts) = (self.tick(t), self.counts(t));
            let tm = &mut self.timers[t];
            tm.part = (u128::from(tm.part) * u128::from(tick) / u128::from(tm.tick)) as u64;
            tm.count %= counts;
            tm.tick = tick;
            tm.done = tm.period_index;
            if tm.conf & (PAUSE | RST) == 0 {
                let off = tm.count * tick + tm.part;
                tm.origin = Some(i128::from(now) * i128::from(D) - i128::from(off));
            }
        }
        for (i, level) in levels.into_iter().enumerate() {
            let tm = &self.timers[self.timer_of(i)];
            let at_start = tm.count == 0 && tm.part == 0;
            self.channels[i].snap = (tm.period_index, (!at_start).then_some(tm.count), level);
        }
    }

    /// The CPU clock changed: CPU MHz and CPU cycles per APB cycle.
    pub fn set_clocks(&mut self, now: u64, cpu_mhz: u64, cpu_div: u64) {
        self.advance(now);
        self.reconfigure(now, |s| (s.cpu_mhz, s.cpu_div) = (cpu_mhz, cpu_div));
        self.reschedule(now);
    }

    /// Handle what is due at `now`; true if an output changed.
    pub fn service(&mut self, now: u64) -> bool {
        // Nothing changes between events.
        if now < self.next {
            return false;
        }
        let changed = self.advance(now);
        self.reschedule(now);
        changed
    }

    // --- Registers ---------------------------------------------------

    pub fn read(&self, off: u32, now: u64) -> u32 {
        let off = off as usize;
        match off {
            0..0x140 => {
                let ch = &self.channels[off / 0x14];
                match off % 0x14 / 4 {
                    0 => ch.conf0,
                    1 => ch.hpoint,
                    2 => ch.duty,
                    3 => {
                        ch.conf1
                            | if ch.change == Change::Idle {
                                0
                            } else {
                                DUTY_START
                            }
                    }
                    _ => ch.duty_in_effect,
                }
            }
            0x140..0x180 => {
                let t = (off - 0x140) / 8;
                if off % 8 == 0 {
                    self.timers[t].written
                } else {
                    self.pos(t, now).1 as u32
                }
            }
            0x180 => self.int_raw,
            0x184 => self.int_raw & self.int_ena,
            0x188 => self.int_ena,
            0x190 => self.conf,
            0x1fc => 0x1603_1700,
            _ => 0,
        }
    }

    /// Write a register; true if an output changed.
    pub fn write(&mut self, off: u32, v: u32, now: u64) -> bool {
        self.advance(now);
        let before: [bool; N_CH] = std::array::from_fn(|i| self.channels[i].level);
        self.reconfigure(now, |s| s.store(off as usize, v));
        self.advance(now);
        self.reschedule(now);
        (0..N_CH).any(|i| self.channels[i].level != before[i])
    }

    fn store(&mut self, offset: usize, value: u32) {
        match offset {
            0..0x140 => {
                let channel_index = offset / 0x14;
                let channel = &mut self.channels[channel_index];
                match offset % 0x14 / 4 {
                    0 => {
                        channel.conf0 = value & !PARA_UP_CH;
                        if channel_index >= 8
                            && value & PARA_UP_CH != 0
                            && channel.change == Change::Requested
                        {
                            channel.change = Change::Armed;
                        }
                    }
                    1 => channel.hpoint = value & 0xf_ffff,
                    2 => channel.duty = value & 0x1ff_ffff,
                    3 => {
                        channel.conf1 = value & !DUTY_START;
                        if value & DUTY_START != 0 && channel.change == Change::Idle {
                            channel.change = if channel_index < 8 {
                                Change::Armed
                            } else {
                                Change::Requested
                            };
                        }
                    }
                    _ => {}
                }
            }
            0x140..0x180 if offset % 8 == 0 => {
                let timer_index = (offset - 0x140) / 8;
                let timer = &mut self.timers[timer_index];
                timer.written = value & !PARA_UP_TIMER;
                timer.conf = if timer_index < 4 || value & PARA_UP_TIMER != 0 {
                    timer.written
                } else {
                    timer.conf & !(PAUSE | RST) | value & (PAUSE | RST)
                };
                if value & RST != 0 {
                    (timer.period_index, timer.count, timer.part) = (timer.period_index + 1, 0, 0);
                }
            }
            0x188 => self.int_ena = value & 0xff_ffff,
            0x18c => self.int_raw &= !value,
            0x190 => self.conf = value & 1,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const APB: u32 = TICK_SEL;

    /// High-speed timer `t`: resolution, divider (×256), source.
    fn timer(l: &mut Ledc, t: u32, res: u32, div: u32, src: u32) {
        l.write(0x140 + 8 * t, res | div << 5 | src, 0);
    }

    /// Channel `i` on timer `tm`, output enabled, with HPOINT and integer
    /// duty `duty`, loaded at the next overflow.
    fn channel(l: &mut Ledc, i: u32, tm: u32, hpoint: u32, duty: u32, now: u64) {
        let base = 0x14 * i;
        l.write(base, tm | 1 << 2, now);
        l.write(base + 4, hpoint, now);
        l.write(base + 8, duty << 4, now);
        l.write(base + 12, DUTY_START | DUTY_INC | 1 << 20 | 1 << 10, now);
        if i >= 8 {
            l.write(base, tm | 1 << 2 | PARA_UP_CH, now);
        }
    }

    /// Run to `until`: (cycle, level) of each change of signal `k`, and
    /// the number of events.
    fn run(l: &mut Ledc, k: usize, until: u64) -> (Vec<(u64, bool)>, usize) {
        let (mut v, mut events) = (Vec::new(), 0);
        let mut last = l.signal(k);
        while l.next_event() <= until {
            let at = l.next_event();
            l.service(at);
            events += 1;
            if l.signal(k) != last {
                last = l.signal(k);
                v.push((at, last));
            }
        }
        (v, events)
    }

    /// Rising edges and high times.
    fn rises_and_highs(e: &[(u64, bool)]) -> (Vec<u64>, Vec<u64>) {
        let rises: Vec<u64> = e.iter().filter(|x| x.1).map(|x| x.0).collect();
        let highs = e
            .windows(2)
            .filter(|w| w[0].1 && !w[1].1)
            .map(|w| w[1].0 - w[0].0)
            .collect();
        (rises, highs)
    }

    #[test]
    fn apb_and_ref_tick_frequency_and_duty() {
        // 1 kHz, 10 bits from APB at 80 MHz: divider 78.125.
        let mut l = Ledc::new(80, 1);
        timer(&mut l, 0, 10, 20000, APB);
        channel(&mut l, 0, 0, 0, 256, 0);
        let (e, _) = run(&mut l, 0, 1_000_000);
        let (rises, highs) = rises_and_highs(&e);
        // The duty loads at the first overflow, 1 ms in.
        assert_eq!(rises[0], 80_000);
        assert!(rises.windows(2).all(|w| w[1] - w[0] == 80_000), "{rises:?}");
        assert!(highs.iter().all(|&h| h == 20_000), "{highs:?}");
        assert_eq!(l.read(0x10, 0), 256 << 4);

        // REF_TICK (1 MHz) at a 240 MHz CPU: 4 bits, divider 2 → 31.25 kHz,
        // 3/16 high, from count 5.
        for (res, div) in [(4, 512), (8, 256), (13, 256)] {
            let mut l = Ledc::new(240, 3);
            timer(&mut l, 1, res, div, 0);
            let n = 1u64 << res;
            let duty = n as u32 * 3 / 16;
            channel(&mut l, 3, 1, 5, duty, 0);
            let period = 240 * n * u64::from(div) / 256;
            let (e, _) = run(&mut l, 3, 6 * period);
            let (rises, highs) = rises_and_highs(&e);
            let tick = period / n;
            assert_eq!(rises[0], period + 5 * tick, "res {res}");
            assert!(rises.windows(2).all(|w| w[1] - w[0] == period), "res {res}");
            assert!(
                highs.iter().all(|&h| h == u64::from(duty) * tick),
                "res {res}"
            );
        }
    }

    #[test]
    fn fractional_divider_keeps_the_long_run_frequency() {
        // Divider 0x34d / 256 = 3.30078…, 5 bits: 105.625 CPU cycles a
        // period.
        let mut l = Ledc::new(80, 1);
        timer(&mut l, 2, 5, 0x34d, APB);
        channel(&mut l, 1, 2, 0, 10, 0);
        let (e, events) = run(&mut l, 1, 10_000_000);
        let (rises, _) = rises_and_highs(&e);
        let exact = 32.0 * f64::from(0x34d) / 256.0;
        let mean = (rises[rises.len() - 1] - rises[0]) as f64 / (rises.len() - 1) as f64;
        assert!((mean - exact).abs() < 1e-4, "{mean} {exact}");
        let lo = exact.floor() as u64;
        assert!(rises
            .windows(2)
            .all(|w| (lo..=lo + 1).contains(&(w[1] - w[0]))));
        // Two edges a period, no more events.
        assert!(events <= 2 * rises.len() + 4, "{events} {}", rises.len());
    }

    #[test]
    fn duty_0_full_scale_and_the_fractional_duty() {
        let mut l = Ledc::new(80, 1);
        timer(&mut l, 0, 8, 256, APB);
        // 0 %: low, no events once loaded; 100 % (2^8): high.
        channel(&mut l, 0, 0, 0, 0, 0);
        channel(&mut l, 1, 0, 0, 256, 0);
        let (e, _) = run(&mut l, 1, 10_000);
        assert_eq!(e, [(256, true)]);
        assert!(!l.signal(0));
        assert_eq!(l.next_event(), u64::MAX);
        // Duty 10 + 4/16: 4 of every 16 periods are one count longer.
        l.write(0x08, 10 << 4 | 4, 10_000);
        l.write(0x0c, DUTY_START | 1 << 20 | 1 << 10, 10_000);
        let (e, _) = run(&mut l, 0, 10_000 + 256 * 40);
        let (_, highs) = rises_and_highs(&e);
        let long = highs[..32].iter().filter(|&&h| h == 11).count();
        assert_eq!(long, 8, "{highs:?}");
        assert!(highs.iter().all(|&h| h == 10 || h == 11));
    }

    #[test]
    fn duty_changes_at_the_overflow_and_ends_with_an_interrupt() {
        let mut l = Ledc::new(80, 1);
        timer(&mut l, 0, 8, 256, APB);
        channel(&mut l, 0, 0, 0, 64, 0);
        run(&mut l, 0, 1000);
        l.write(0x188, 1 << 8, 1000);
        l.write(0x18c, 0xff_ffff, 1000);
        // Halfway through the period from 768: the new duty applies at 1024.
        l.write(0x08, 192 << 4, 900);
        l.write(0x0c, DUTY_START | DUTY_INC | 1 << 20 | 1 << 10, 900);
        assert_ne!(l.read(0x0c, 900) & DUTY_START, 0);
        let (e, _) = run(&mut l, 0, 1500);
        assert_eq!(
            e,
            [(1024, true), (1216, false), (1280, true), (1472, false)]
        );
        // DUTY_START cleared and DUTY_CHNG_END raised a period later.
        assert_eq!(l.read(0x0c, 1500) & DUTY_START, 0);
        assert!(l.irq());
        assert_eq!(l.read(0x184, 1500), 1 << 8);
        l.write(0x18c, 1 << 8, 1500);
        assert!(!l.irq());
    }

    #[test]
    fn hpoint_and_the_idle_level() {
        let mut l = Ledc::new(80, 1);
        timer(&mut l, 0, 8, 256, APB);
        channel(&mut l, 2, 0, 100, 100, 0);
        // High from count 100 to 200.
        let (e, _) = run(&mut l, 2, 1000);
        assert_eq!(&e[..3], [(356, true), (456, false), (612, true)]);
        // A low point past the period is never reached: high from then on.
        l.write(0x34, DUTY_START | 1 << 20 | 1 << 10, 1000);
        l.write(0x2c, 200, 1000);
        let (e, _) = run(&mut l, 2, 3000);
        assert_eq!(e, [(1024 + 200, true)]);
        l.write(0x2c, 100, 3000);
        l.write(0x34, DUTY_START | 1 << 20 | 1 << 10, 3000);
        let (e, _) = run(&mut l, 2, 3400);
        assert_eq!(e, [(3072 + 200, false)]);
        // Output disabled: the idle level.
        l.write(0x28, 1 << 3, 3400);
        assert!(l.signal(2));
        l.write(0x28, 0, 3400);
        assert!(!l.signal(2));
        assert_eq!(l.next_event(), u64::MAX);
    }

    #[test]
    fn low_speed_parameters_wait_for_para_up() {
        let mut l = Ledc::new(80, 1);
        // Low-speed timer 0 (0x160) from SLOW_CLK = APB, 8 bits, divider 1,
        // loaded by PARA_UP while held in reset, released at 1000.
        l.write(0x190, 1, 0);
        l.write(0x160, RST | 8 | 256 << 5 | APB, 0);
        l.write(0x160, RST | 8 | 256 << 5 | APB | PARA_UP_TIMER, 500);
        l.write(0x160, 8 | 256 << 5 | APB, 1000);
        assert_eq!(l.read(0x164, 1100), 100);
        // Divider 2 without PARA_UP: not in effect.
        l.write(0x160, 8 | 512 << 5 | APB, 1100);
        assert_eq!(l.read(0x164, 1200), 200);
        // Low-speed channel 0 (0xa0): DUTY_START alone loads nothing.
        l.write(0xa0, 1 << 2, 1100);
        l.write(0xa8, 128 << 4, 1100);
        l.write(0xac, DUTY_START | 1 << 20 | 1 << 10, 1100);
        let (e, _) = run(&mut l, 8, 2000);
        assert_eq!(e, []);
        l.write(0xa0, 1 << 2 | PARA_UP_CH, 2000);
        let (e, _) = run(&mut l, 8, 2500);
        // Overflows at 1000 + 256k.
        assert_eq!(
            e,
            [(2024, true), (2152, false), (2280, true), (2408, false)]
        );
        // SLOW_CLK from RTC8M (8.5 MHz) at 80 MHz: 80/8.5 cycles a count.
        l.write(0x190, 0, 2500);
        let c0 = l.read(0x164, 2500);
        let c1 = l.read(0x164, 2500 + 9412);
        assert!([232, 233].contains(&((c1 + 256 - c0) % 256)), "{c0} {c1}");
    }

    #[test]
    fn pause_and_reset() {
        let mut l = Ledc::new(80, 1);
        timer(&mut l, 0, 8, 256, APB);
        channel(&mut l, 0, 0, 0, 128, 0);
        run(&mut l, 0, 300);
        assert!(l.signal(0));
        assert_eq!(l.read(0x144, 300), 44);
        // Paused at count 44 for 1000 cycles: edges move 1000 later.
        l.write(0x140, 8 | 256 << 5 | APB | PAUSE, 300);
        assert_eq!(l.read(0x144, 900), 44);
        assert_eq!(l.next_event(), u64::MAX);
        l.write(0x140, 8 | 256 << 5 | APB, 1300);
        let (e, _) = run(&mut l, 0, 1700);
        assert_eq!(
            e,
            [(1300 + 84, false), (1300 + 212, true), (1300 + 340, false)]
        );
        // Reset holds the count at 0; released, a period starts.
        l.write(0x140, 8 | 256 << 5 | APB | RST, 1700);
        assert_eq!(l.read(0x144, 2000), 0);
        l.write(0x140, 8 | 256 << 5 | APB, 2000);
        let (e, _) = run(&mut l, 0, 2300);
        assert_eq!(e, [(2128, false), (2256, true)]);
    }

    #[test]
    fn hardware_fade_steps_the_duty() {
        let mut l = Ledc::new(80, 1);
        timer(&mut l, 0, 8, 256, APB);
        channel(&mut l, 0, 0, 0, 10, 0);
        run(&mut l, 0, 600);
        // From 10, +5 every 2 periods, 4 times: 30.
        l.write(0x18c, 1 << 8, 600);
        l.write(0x188, 1 << 8, 600);
        l.write(0x08, 10 << 4, 600);
        l.write(0x0c, DUTY_START | DUTY_INC | 4 << 20 | 2 << 10 | 5, 600);
        let mut duties = Vec::new();
        for k in 3..14u64 {
            let at = 256 * k + 1;
            run(&mut l, 0, at);
            duties.push(l.read(0x10, at) >> 4);
        }
        assert_eq!(duties, [10, 10, 15, 15, 20, 20, 25, 25, 30, 30, 30]);
        assert!(l.irq());
        assert_eq!(l.read(0x0c, 3600) & DUTY_START, 0);
        // Down by 7 once from 30: 23.
        l.write(0x18c, 1 << 8, 3600);
        l.write(0x08, 30 << 4, 3600);
        l.write(0x0c, DUTY_START | 1 << 20 | 1 << 10 | 7, 3600);
        run(&mut l, 0, 4200);
        assert_eq!(l.read(0x10, 4200) >> 4, 23);
    }

    #[test]
    fn clock_switch_keeps_the_frequency_and_5_khz_costs_two_events_a_period() {
        // 5 kHz, 8 bits from APB (divider 62.5), 50 %.
        let mut l = Ledc::new(80, 1);
        timer(&mut l, 0, 8, 16000, APB);
        channel(&mut l, 0, 0, 0, 128, 0);
        let (e, events) = run(&mut l, 0, 80_000_000);
        let (rises, _) = rises_and_highs(&e);
        assert_eq!(rises.len(), 5000);
        assert!(events <= 10_003, "{events}");
        // CPU to 240 MHz 64 counts into a period: the cycles from there are
        // a third as long.
        let now = 80_000_000 + 4000;
        run(&mut l, 0, now);
        l.set_clocks(now, 240, 3);
        let (e, _) = run(&mut l, 0, now + 3 * 48_000);
        let (rises, highs) = rises_and_highs(&e);
        assert_eq!(e[0], (now + 64 * 375 / 2, false));
        assert_eq!(rises[0], now + 192 * 375 / 2);
        assert!(rises.windows(2).all(|w| w[1] - w[0] == 48_000));
        assert!(highs.iter().all(|&h| h == 24_000));
    }
}
