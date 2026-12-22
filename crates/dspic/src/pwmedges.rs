//! Expand recorded PWM generator states ([`Dspic::pwm_log`]) into exact output
//! edges of PWM1L..PWM3H.
//!
//! Times are in half-Tcy units (2 * cycle + half) because duty cycles have
//! Tcy/2 resolution. Model:
//! * a state recorded at t describes the generator from cycle t on; periods
//!   start at T0 + k*P;
//! * free-running mode: generator n active for u2 in [0, PDCn), u2 = half
//!   cycles since period start; up/down mode: active for u2 < PDCn or
//!   u2 >= 2P - PDCn (pulses centred on PTMR = 0);
//! * complementary pair (PMODn = 0): the output turning on is delayed by the
//!   dead time, turning off is immediate; a pulse shorter than the dead time
//!   never turns the output on;
//! * OVDCON POVD = 0 overrides the pin with POUT; PTEN = 0: inactive;
//! * polarity from FBORPOR HPOL / LPOL (1 = active high).

use crate::periph::pwm_enabled;
use crate::trace::PwmState;
use crate::Dspic;

/// A level change list: the first entry is the level at the window start.
pub type Edges = Vec<(i64, bool)>;

/// A state from its first to before its last cycle.
type Segment = (u64, u64, PwmState);

/// The state after a reset (but for PWMCON1, see `Dspic::pwmcon1_reset`).
const INIT: PwmState = PwmState {
    period_start: 0,
    period: 1,
    ptper: 0,
    pdc: [0; 3],
    ovdcon: 0x3F00,
    pwmcon1: 0,
    dtcon1: 0,
    ptcon: 0,
    running: false,
};

fn segments(records: &[(u64, PwmState)], t0: u64, t1: u64) -> Vec<Segment> {
    let mut segs = Vec::new();
    let mut cur: Option<(u64, PwmState)> = None;
    for &(t, st) in records {
        if let Some((ct, cs)) = cur {
            if t > t0 && ct < t1 {
                let (s, e) = (ct.max(t0), t.min(t1));
                if s < e {
                    segs.push((s, e, cs));
                }
            }
        }
        if t <= t0 || cur.is_none() || t < t1 {
            cur = Some((t, st));
        }
        if t >= t1 {
            break;
        }
    }
    if let Some((ct, cs)) = cur {
        let s = ct.max(t0);
        if s < t1 {
            segs.push((s, t1, cs));
        }
    }
    segs
}

fn gen_points(seg: Segment, n: usize, margin2: i64) -> Edges {
    let (s, e, st) = seg;
    let (s2, e2) = (2 * s as i64 - margin2, 2 * e as i64);
    if !st.running || st.period == 0 {
        return vec![(s2, false)];
    }
    let d = i64::from(st.pdc[n - 1]);
    let updown = st.ptcon & 3 >= 2;
    let (p, p2, t0_2) = (
        st.period as i64,
        2 * st.period as i64,
        2 * st.period_start as i64,
    );
    let mut pts = Vec::new();
    let mut k = if s2 >= t0_2 { (s2 - t0_2) / p2 } else { 0 };
    if s2 < t0_2 {
        pts.push((s2, false));
    }
    loop {
        let ps = t0_2 + k * p2;
        if ps >= e2 {
            break;
        }
        if updown {
            if d <= 0 {
                pts.push((ps, false));
            } else if d >= p {
                pts.push((ps, true));
            } else {
                pts.extend([(ps, true), (ps + d, false), (ps + p2 - d, true)]);
            }
        } else if d <= 0 {
            pts.push((ps, false));
        } else if d >= p2 {
            pts.push((ps, true));
        } else {
            pts.extend([(ps, true), (ps + d, false)]);
        }
        k += 1;
    }
    let mut lvl0 = false;
    let mut out = Vec::new();
    let mut lvl = None;
    for (t, v) in pts {
        if t <= s2 {
            lvl0 = v;
            continue;
        }
        if t >= e2 {
            break;
        }
        let l = *lvl.get_or_insert(lvl0);
        if v != l {
            out.push((t, v));
            lvl = Some(v);
        }
    }
    let mut r = vec![(s2, lvl0)];
    r.extend(out);
    r
}

fn merge(lists: Vec<Edges>) -> Edges {
    let mut res: Edges = Vec::new();
    for pts in lists {
        for (t, v) in pts {
            while res.last().is_some_and(|l| l.0 >= t) {
                res.pop();
            }
            if res.last().map_or(true, |l| l.1 != v) {
                res.push((t, v));
            }
        }
    }
    res
}

fn dead_time(g: &Edges, dt2: i64, high: bool) -> Edges {
    let want: Edges = g.iter().map(|&(t, v)| (t, v == high)).collect();
    if dt2 <= 0 {
        return want;
    }
    let mut out = Vec::new();
    for (i, &(t, v)) in want.iter().enumerate() {
        if v {
            let on = if i > 0 { t + dt2 } else { t };
            if want.get(i + 1).is_some_and(|n| n.0 <= on) {
                continue;
            }
            out.push((on, true));
        } else {
            out.push((t, false));
        }
    }
    let mut res: Edges = Vec::new();
    for (t, v) in out {
        if res.last().map_or(true, |l| l.1 != v) {
            res.push((t, v));
        }
    }
    res
}

fn dt_cycles(dtc: u16) -> i64 {
    i64::from(dtc & 0x3F) * [1, 2, 4, 8][usize::from((dtc >> 6) & 3)]
}

/// Edges of PWM1L, PWM1H, PWM2L, PWM2H, PWM3L, PWM3H (port E bits 0..5)
/// over the cycles of `segs`, times in half cycles.
fn edges(segs: &[Segment], hpol: bool, lpol: bool) -> [Edges; 6] {
    let maxdt = segs
        .iter()
        .map(|s| dt_cycles(s.2.dtcon1))
        .max()
        .unwrap_or(0);
    let margin2 = 2 * maxdt + 2;
    std::array::from_fn(|bit| {
        let (n, high) = (bit / 2 + 1, bit & 1 == 1);
        let g = merge(
            segs.iter()
                .enumerate()
                .map(|(i, &s)| gen_points(s, n, if i == 0 { margin2 } else { 0 }))
                .collect(),
        );
        let outs = segs
            .iter()
            .enumerate()
            .map(|(i, &(s, e, st))| {
                let mut lv = if (st.pwmcon1 >> (8 + n - 1)) & 1 == 1 {
                    g.clone()
                } else {
                    dead_time(&g, 2 * dt_cycles(st.dtcon1), high)
                };
                if (st.ovdcon >> (8 + bit)) & 1 == 0 {
                    lv = vec![(
                        2 * s as i64 - if i == 0 { margin2 } else { 0 },
                        (st.ovdcon >> bit) & 1 == 1,
                    )];
                }
                let (s2, e2) = (2 * s as i64, 2 * e as i64);
                let mut cur = false;
                let mut pts = Vec::new();
                for (t, v) in lv {
                    if t <= s2 {
                        cur = v;
                    } else if t < e2 {
                        pts.push((t, v));
                    }
                }
                let mut r = vec![(s2, cur)];
                r.extend(pts);
                r
            })
            .collect();
        let pol = if high { hpol } else { lpol };
        merge(outs)
            .into_iter()
            .map(|(t, v)| (t, v == pol))
            .collect()
    })
}

impl Dspic {
    /// The generator states over cycles [t0, t1).
    fn pwm_segments(&mut self, t0: u64, t1: u64) -> Vec<Segment> {
        let c = self.cycle();
        self.pwm_catch_up(t1.min(c));
        let mut records = Vec::with_capacity(self.pwm_log.len() + 1);
        if self.pwm_log.first().map_or(true, |r| r.0 > 0) {
            let pwmcon1 = self.pwmcon1_reset();
            records.push((0, PwmState { pwmcon1, ..INIT }));
        }
        records.extend_from_slice(&self.pwm_log);
        segments(&records, t0, t1)
    }

    /// PWM generator edges over cycles [t0, t1) (see [`edges`]), whether or
    /// not the PWM module drives the pins.
    pub fn pwm_edges(&mut self, t0: u64, t1: u64) -> [Edges; 6] {
        edges(&self.pwm_segments(t0, t1), self.hpol, self.lpol)
    }

    /// What the PWM module puts on port E pins 0–5 over cycles [t0, t1):
    /// their level whenever it takes a pin (or has it at `t0`) and every edge
    /// until it gives the pin back to the port.
    pub fn pwm_drives(&mut self, t0: u64, t1: u64) -> [Edges; 6] {
        let segs = self.pwm_segments(t0, t1);
        let mut bit = 0;
        edges(&segs, self.hpol, self.lpol).map(|levels| {
            let mut out = Edges::new();
            let mut had = false;
            for &(s, e, st) in &segs {
                let (s2, e2) = (2 * s as i64, 2 * e as i64);
                let has = pwm_enabled(st.pwmcon1, bit);
                if has && !had {
                    out.extend(levels.iter().rfind(|l| l.0 <= s2).map(|l| (s2, l.1)));
                }
                if has {
                    let from = if had { s2 } else { s2 + 1 };
                    out.extend(levels.iter().filter(|l| (from..e2).contains(&l.0)));
                }
                had = has;
            }
            bit += 1;
            out
        })
    }
}
