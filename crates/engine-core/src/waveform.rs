//! Independent-source stimulus: DC, sine, pulse and piecewise-linear.
//!
//! The definitions follow the usual SPICE source functions so netlists can be
//! cross-checked against ngspice. One deliberate difference: a pulse with zero
//! rise or fall time uses [`MIN_EDGE`] instead of the analysis time step, so the
//! waveform does not depend on analysis settings.

use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

/// Edge time used for pulse rise/fall times given as zero.
pub const MIN_EDGE: f64 = 1e-9;

/// Source value: a plain number (DC) or a time-dependent waveform.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Source {
    /// Constant value.
    Dc(f64),
    /// Time-dependent value.
    Wave(Waveform),
}

/// Time-dependent stimulus. `shape` selects the variant in JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "shape", rename_all = "camelCase")]
pub enum Waveform {
    /// `offset + amplitude * exp(-damping (t - delay)) * sin(2π freq (t - delay) + phase)`
    /// for `t >= delay`; before `delay` the value at the start of the sine.
    Sine {
        /// DC offset.
        offset: f64,
        /// Peak amplitude.
        amplitude: f64,
        /// Frequency in hertz.
        freq: f64,
        /// Start delay in seconds.
        #[serde(default)]
        delay: f64,
        /// Damping factor in 1/s.
        #[serde(default)]
        damping: f64,
        /// Phase in degrees.
        #[serde(default)]
        phase: f64,
    },
    /// Trapezoidal pulse train between `v1` (initial) and `v2` (pulsed).
    #[serde(rename_all = "camelCase")]
    Pulse {
        /// Initial value.
        v1: f64,
        /// Pulsed value.
        v2: f64,
        /// Delay before the first rising edge.
        #[serde(default)]
        delay: f64,
        /// Rise time.
        #[serde(default)]
        rise: f64,
        /// Fall time.
        #[serde(default)]
        fall: f64,
        /// Time at `v2`.
        width: f64,
        /// Period; zero or absent means a single pulse.
        #[serde(default)]
        period: f64,
    },
    /// Piecewise linear through `(time, value)` points with increasing time;
    /// constant before the first and after the last point.
    Pwl {
        /// Corner points.
        points: Vec<(f64, f64)>,
    },
}

impl Source {
    /// Value at time `t`.
    pub fn at(&self, t: f64) -> f64 {
        match self {
            Self::Dc(v) => *v,
            Self::Wave(w) => w.at(t),
        }
    }

    /// First corner strictly after `t`.
    pub fn next_breakpoint(&self, t: f64) -> Option<f64> {
        match self {
            Self::Dc(_) => None,
            Self::Wave(w) => w.next_breakpoint(t),
        }
    }

    /// Check parameters; returns a human-readable reason on failure.
    pub fn validate(&self) -> Result<(), String> {
        let finite = |vals: &[f64]| vals.iter().all(|v| v.is_finite());
        match self {
            Self::Dc(v) if !v.is_finite() => Err("value must be finite".into()),
            Self::Dc(_) => Ok(()),
            Self::Wave(Waveform::Sine {
                offset,
                amplitude,
                freq,
                delay,
                damping,
                phase,
            }) => {
                if !finite(&[*offset, *amplitude, *freq, *delay, *damping, *phase]) {
                    Err("sine parameters must be finite".into())
                } else if *freq < 0.0 || *delay < 0.0 {
                    Err("sine frequency and delay must be >= 0".into())
                } else {
                    Ok(())
                }
            }
            Self::Wave(Waveform::Pulse {
                v1,
                v2,
                delay,
                rise,
                fall,
                width,
                period,
            }) => {
                if !finite(&[*v1, *v2, *delay, *rise, *fall, *width, *period]) {
                    Err("pulse parameters must be finite".into())
                } else if [*delay, *rise, *fall, *width, *period]
                    .iter()
                    .any(|v| *v < 0.0)
                {
                    Err("pulse times must be >= 0".into())
                } else {
                    Ok(())
                }
            }
            Self::Wave(Waveform::Pwl { points }) => {
                if points.is_empty() {
                    Err("PWL needs at least one point".into())
                } else if !points.iter().all(|(t, v)| t.is_finite() && v.is_finite()) {
                    Err("PWL points must be finite".into())
                } else if points.windows(2).any(|w| w[1].0 <= w[0].0) {
                    Err("PWL times must be strictly increasing".into())
                } else {
                    Ok(())
                }
            }
        }
    }
}

/// Pulse edge times with zero replaced by [`MIN_EDGE`].
fn edges(rise: f64, fall: f64) -> (f64, f64) {
    let e = |v: f64| if v > 0.0 { v } else { MIN_EDGE };
    (e(rise), e(fall))
}

impl Waveform {
    /// Value at time `t`.
    pub fn at(&self, t: f64) -> f64 {
        match *self {
            Self::Sine {
                offset,
                amplitude,
                freq,
                delay,
                damping,
                phase,
            } => {
                let ph = phase * PI / 180.0;
                if t < delay {
                    offset + amplitude * ph.sin()
                } else {
                    let tt = t - delay;
                    offset + amplitude * (-damping * tt).exp() * (2.0 * PI * freq * tt + ph).sin()
                }
            }
            Self::Pulse {
                v1,
                v2,
                delay,
                rise,
                fall,
                width,
                period,
            } => {
                let (rise, fall) = edges(rise, fall);
                let mut tt = t - delay;
                if tt < 0.0 {
                    return v1;
                }
                if period > 0.0 {
                    tt %= period;
                }
                if tt < rise {
                    v1 + (v2 - v1) * tt / rise
                } else if tt < rise + width {
                    v2
                } else if tt < rise + width + fall {
                    v2 + (v1 - v2) * (tt - rise - width) / fall
                } else {
                    v1
                }
            }
            Self::Pwl { ref points } => {
                let i = points.partition_point(|&(pt, _)| pt <= t);
                match (i.checked_sub(1).map(|j| points[j]), points.get(i)) {
                    (None, Some(&(_, v))) | (Some((_, v)), None) => v,
                    (Some((t0, v0)), Some(&(t1, v1))) => v0 + (v1 - v0) * (t - t0) / (t1 - t0),
                    (None, None) => 0.0,
                }
            }
        }
    }

    /// First corner strictly after `t` (with a relative guard against round-off).
    pub fn next_breakpoint(&self, t: f64) -> Option<f64> {
        let after = |c: f64| c > t + 1e-12 * t.abs().max(1e-9);
        match *self {
            Self::Sine { delay, .. } => Some(delay).filter(|&d| after(d)),
            Self::Pulse {
                delay,
                rise,
                fall,
                width,
                period,
                ..
            } => {
                let (rise, fall) = edges(rise, fall);
                let corners = [0.0, rise, rise + width, rise + width + fall];
                if period <= 0.0 {
                    return corners.iter().map(|c| delay + c).find(|&c| after(c));
                }
                // `floor` can land one period off when `t` sits on a period
                // boundary, so scan the neighbouring periods too. Corners at or
                // past `period` are cut off by the next period's start (as in `at`).
                let n = ((t - delay) / period).floor().max(0.0);
                (-1..=2)
                    .map(|i| n + f64::from(i))
                    .filter(|&k| k >= 0.0)
                    .flat_map(|k| {
                        let base = delay + k * period;
                        corners
                            .iter()
                            .filter(|&&c| c < period)
                            .map(move |c| base + c)
                    })
                    .filter(|&c| after(c))
                    .min_by(f64::total_cmp)
            }
            Self::Pwl { ref points } => points.iter().map(|p| p.0).find(|&c| after(c)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pulse_shape_and_breakpoints() {
        let p = Waveform::Pulse {
            v1: 0.0,
            v2: 5.0,
            delay: 1.0,
            rise: 1.0,
            fall: 1.0,
            width: 2.0,
            period: 10.0,
        };
        let vals: Vec<f64> = [0.5, 1.5, 3.0, 4.5, 6.0, 11.5]
            .iter()
            .map(|&t| p.at(t))
            .collect();
        assert_eq!(vals, vec![0.0, 2.5, 5.0, 2.5, 0.0, 2.5]);
        let bps: Vec<f64> = [0.0, 1.0, 2.0, 4.0, 5.0]
            .iter()
            .map(|&t| p.next_breakpoint(t).unwrap())
            .collect();
        assert_eq!(bps, vec![1.0, 2.0, 4.0, 5.0, 11.0]);
    }

    fn pulse(rise: f64, width: f64, fall: f64, period: f64) -> Waveform {
        Waveform::Pulse {
            v1: 0.0,
            v2: 1.0,
            delay: 0.0,
            rise,
            fall,
            width,
            period,
        }
    }

    /// Follow `next_breakpoint` from 0 and compare with the expected corners.
    fn assert_walk(p: &Waveform, want: &[f64]) {
        let mut t = 0.0;
        for &w in want {
            let bp = p.next_breakpoint(t).expect("missing breakpoint");
            assert!(
                (bp - w).abs() < 1e-12 * w.max(1e-9),
                "after {t}: {bp} != {w}"
            );
            t = bp;
        }
    }

    #[test]
    fn pulse_breakpoints_on_period_boundaries() {
        // Every corner is returned once, in order, over many periods.
        let (w, e) = (0.5e-6, MIN_EDGE);
        let p = pulse(0.0, w, 0.0, 1e-6);
        let want: Vec<f64> = (0..200)
            .flat_map(|n| {
                let b = n as f64 * 1e-6;
                [b, b + e, b + e + w, b + 2.0 * e + w]
            })
            .skip(1)
            .collect();
        assert_walk(&p, &want);
        // From times reached by accumulating a 0.2 µs step (31 µs, 34 µs, ...).
        let mut t = 0.0;
        while t < 199e-6 {
            let next = *want.iter().find(|&&c| c > t + 1e-12 * t).unwrap();
            let bp = p.next_breakpoint(t);
            assert!(
                bp.is_some_and(|b| (b - next).abs() < 1e-18),
                "at {t}: {bp:?} != {next}"
            );
            t += 0.2e-6;
        }
        // 1 kHz at t = 1.001 s and 10 Hz at t = 0.6 s: the edge just after.
        for (period, t) in [(1e-3, 1.001), (0.1, 0.6)] {
            let bp = pulse(0.0, period / 2.0, 0.0, period).next_breakpoint(t);
            assert!(
                bp.is_some_and(|b| (b - t - e).abs() < 1e-12),
                "{period}: {bp:?}"
            );
        }
    }

    #[test]
    fn pulse_longer_than_period_wraps() {
        // rise + width + fall = 1.2 > period: the fall is cut by the next period.
        let p = pulse(0.3, 0.5, 0.4, 1.0);
        assert_walk(&p, &[0.3, 0.8, 1.0, 1.3, 1.8, 2.0, 2.3]);
        assert!((p.at(0.9) - 0.75).abs() < 1e-12 && p.at(1.0) == 0.0);
    }

    #[test]
    fn sine_and_pwl() {
        let s = Waveform::Sine {
            offset: 1.0,
            amplitude: 2.0,
            freq: 1.0,
            delay: 0.0,
            damping: 0.0,
            phase: 90.0,
        };
        assert!((s.at(0.0) - 3.0).abs() < 1e-12 && (s.at(0.5) + 1.0).abs() < 1e-12);
        let p = Waveform::Pwl {
            points: vec![(1.0, 0.0), (2.0, 4.0)],
        };
        assert_eq!([p.at(0.0), p.at(1.5), p.at(3.0)], [0.0, 2.0, 4.0]);
        assert_eq!(p.next_breakpoint(1.0), Some(2.0));
    }

    #[test]
    fn json_forms() {
        let dc: Source = serde_json::from_str("5").unwrap();
        assert_eq!(dc, Source::Dc(5.0));
        let w: Source =
            serde_json::from_str(r#"{"shape":"pwl","points":[[0,0],[1e-3,1]]}"#).unwrap();
        assert!(matches!(w, Source::Wave(Waveform::Pwl { .. })));
        assert!(Source::Wave(Waveform::Pwl { points: vec![] })
            .validate()
            .is_err());
    }
}
