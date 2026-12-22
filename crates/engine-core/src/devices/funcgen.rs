//! Function generator: a voltage source whose waveform, frequency, level,
//! duty and phase are device inputs, so they can change while the circuit
//! runs. A frequency or phase change keeps the waveform continuous in phase,
//! as a bench generator does.

use serde::{Deserialize, Serialize};

use crate::device::{Ctx, Device, Node, Slots, Stamper};
use crate::waveform::{Source, Waveform};

/// Waveforms (input 0).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Wave {
    #[default]
    /// `offset + amplitude · sin(2π·cycles)`.
    Sine,
    /// High for `duty` of each period, edges 1/1000 of the period.
    Square,
    /// Rises for `duty` of each period, falls for the rest.
    Triangle,
    /// Rises over the period, falls in 1/1000 of it.
    Sawtooth,
}

impl Wave {
    /// The waveform an input value selects (rounded; out of range is sine).
    pub fn from_input(v: f64) -> Self {
        #[allow(clippy::cast_possible_truncation)]
        let k = v.round() as i64;
        match k {
            1 => Self::Square,
            2 => Self::Triangle,
            3 => Self::Sawtooth,
            _ => Self::Sine,
        }
    }
}

/// Input slots.
pub mod input {
    /// Waveform (see [`super::Wave`]).
    pub const WAVE: usize = 0;
    /// Frequency (Hz).
    pub const FREQ: usize = 1;
    /// Peak amplitude (V).
    pub const AMPLITUDE: usize = 2;
    /// DC offset (V).
    pub const OFFSET: usize = 3;
    /// Duty / symmetry (fraction 0..1).
    pub const DUTY: usize = 4;
    /// Phase (degrees).
    pub const PHASE: usize = 5;
    /// Phase-continuity bookkeeping, not set from outside: time of the last
    /// frequency or phase change, and the cycles completed by then.
    pub const T0: usize = 6;
    /// See [`T0`].
    pub const CYCLES0: usize = 7;
    /// Number of input slots.
    pub const COUNT: usize = 8;
}

/// Edge time of square and sawtooth waves, as a fraction of the period.
const EDGE: f64 = 1e-3;

/// Settings at the start of a run.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Settings {
    /// Waveform.
    pub wave: Wave,
    /// Frequency (Hz, > 0).
    pub freq: f64,
    /// Peak amplitude (V).
    pub amplitude: f64,
    /// DC offset (V).
    pub offset: f64,
    /// Duty / symmetry (fraction, clamped to 0.001..0.999).
    pub duty: f64,
    /// Phase (degrees).
    pub phase: f64,
}

/// Function generator between `pos` and `neg` (an ideal source).
#[derive(Debug, Clone)]
pub struct FunctionGenerator {
    /// Element id.
    pub id: String,
    /// Output.
    pub pos: Node,
    /// Common.
    pub neg: Node,
    /// Settings at the start.
    pub start: Settings,
}

/// Cycles completed at time `t` (fractional), from the inputs.
fn cycles(i: &[f64], t: f64) -> f64 {
    i[input::CYCLES0] + i[input::FREQ] * (t - i[input::T0]) + i[input::PHASE] / 360.0
}

fn duty(i: &[f64]) -> f64 {
    i[input::DUTY].clamp(0.001, 0.999)
}

/// Corners of one period (fractions in [0, 1)), ascending.
fn corners(wave: Wave, d: f64) -> Vec<f64> {
    match wave {
        Wave::Sine => Vec::new(),
        Wave::Square => vec![0.0, EDGE, d, d + EDGE],
        Wave::Triangle => vec![0.0, d],
        Wave::Sawtooth => vec![0.0, 1.0 - EDGE],
    }
}

impl Settings {
    /// The same output as a plain source (no live changes), for export.
    pub fn as_source(&self) -> Source {
        let (a, o, d) = (self.amplitude, self.offset, self.duty.clamp(0.001, 0.999));
        let period = 1.0 / self.freq;
        let delay = self.phase.rem_euclid(360.0) / 360.0 * period;
        // A pulse starting low (one period early, so the phase is a delay into it).
        let pulse = |rise: f64, fall: f64, width: f64| {
            Source::Wave(Waveform::Pulse {
                v1: o - a,
                v2: o + a,
                delay: if delay > 0.0 { period - delay } else { 0.0 },
                rise,
                fall,
                width: width.max(0.0),
                period,
            })
        };
        match self.wave {
            Wave::Sine => Source::Wave(Waveform::Sine {
                offset: o,
                amplitude: a,
                freq: self.freq,
                delay: 0.0,
                damping: 0.0,
                phase: self.phase,
            }),
            Wave::Square => pulse(EDGE * period, EDGE * period, (d - EDGE) * period),
            Wave::Triangle => pulse(d * period, (1.0 - d) * period, 0.0),
            Wave::Sawtooth => pulse((1.0 - EDGE) * period, EDGE * period, 0.0),
        }
    }
}

/// Output at time `t` for the inputs `i`.
pub fn value(i: &[f64], t: f64) -> f64 {
    let (a, o, d) = (i[input::AMPLITUDE], i[input::OFFSET], duty(i));
    let c = cycles(i, t);
    let f = c - c.floor();
    // Unit shape in [-1, 1].
    let u = match Wave::from_input(i[input::WAVE]) {
        Wave::Sine => (std::f64::consts::TAU * c).sin(),
        Wave::Square => {
            if f < EDGE {
                -1.0 + 2.0 * f / EDGE
            } else if f < d {
                1.0
            } else if f < d + EDGE {
                1.0 - 2.0 * (f - d) / EDGE
            } else {
                -1.0
            }
        }
        Wave::Triangle => {
            if f < d {
                -1.0 + 2.0 * f / d
            } else {
                1.0 - 2.0 * (f - d) / (1.0 - d)
            }
        }
        Wave::Sawtooth => {
            if f < 1.0 - EDGE {
                -1.0 + 2.0 * f / (1.0 - EDGE)
            } else {
                1.0 - 2.0 * (f - (1.0 - EDGE)) / EDGE
            }
        }
    };
    o + a * u
}

/// Set input `k` to `v` at time `t`. A frequency change keeps the phase
/// continuous; a phase change shifts the wave, as on a bench generator.
pub fn set_input(i: &mut [f64], k: usize, v: f64, t: f64) {
    if k == input::FREQ {
        i[input::CYCLES0] = cycles(i, t) - i[input::PHASE] / 360.0;
        i[input::T0] = t;
        i[k] = v.max(f64::MIN_POSITIVE);
    } else {
        i[k] = v;
    }
}

impl Device for FunctionGenerator {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.pos, self.neg]
    }

    fn branch_count(&self) -> usize {
        1
    }

    fn input_count(&self) -> usize {
        input::COUNT
    }

    fn initial_inputs(&self) -> Vec<f64> {
        let s = self.start;
        let wave = match s.wave {
            Wave::Sine => 0.0,
            Wave::Square => 1.0,
            Wave::Triangle => 2.0,
            Wave::Sawtooth => 3.0,
        };
        vec![
            wave,
            s.freq,
            s.amplitude,
            s.offset,
            s.duty,
            s.phase,
            0.0,
            0.0,
        ]
    }

    fn set_input(&self, inputs: &mut [f64], k: usize, value: f64, t: f64) {
        set_input(inputs, k, value, t);
    }

    fn next_breakpoint(&self, t: f64, i: &[f64]) -> Option<f64> {
        let freq = i[input::FREQ];
        let marks = corners(Wave::from_input(i[input::WAVE]), duty(i));
        if marks.is_empty() || freq <= 0.0 {
            return None;
        }
        let c = cycles(i, t);
        let whole = c.floor();
        // The first corner at least a hair after `t` (corners on `t` itself
        // are behind us).
        let after = c + 1e-9;
        let next = marks
            .iter()
            .map(|m| whole + m)
            .chain(marks.iter().map(|m| whole + 1.0 + m))
            .find(|&m| m > after)?;
        Some(t + (next - c) / freq)
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let i = &ctx.states.inputs[at.input..at.input + input::COUNT];
        let v = value(i, ctx.time) * ctx.source_scale;
        stamper.voltage(self.pos, self.neg, at.branch, v);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inputs(wave: f64, freq: f64) -> Vec<f64> {
        vec![wave, freq, 1.0, 0.0, 0.5, 0.0, 0.0, 0.0]
    }

    #[test]
    fn square_corners_are_breakpoints() {
        let i = inputs(1.0, 1e3);
        let b = FunctionGenerator {
            id: "FG".into(),
            pos: Node(None),
            neg: Node(None),
            start: Settings {
                wave: Wave::Square,
                freq: 1e3,
                amplitude: 1.0,
                offset: 0.0,
                duty: 0.5,
                phase: 0.0,
            },
        };
        let close = |a: f64, b: f64| (a - b).abs() < 1e-12;
        assert!(close(b.next_breakpoint(0.0, &i).unwrap(), 1e-6));
        assert!(close(b.next_breakpoint(1e-6, &i).unwrap(), 0.5e-3));
        assert!(close(b.next_breakpoint(0.6e-3, &i).unwrap(), 1e-3));
        assert_eq!(value(&i, 0.25e-3), 1.0);
        assert_eq!(value(&i, 0.75e-3), -1.0);
    }

    #[test]
    fn frequency_change_keeps_the_phase() {
        let mut i = inputs(0.0, 1e3);
        let t = 0.1e-3 + 0.37e-3;
        let before = value(&i, t);
        set_input(&mut i, input::FREQ, 2.5e3, t);
        assert!((value(&i, t) - before).abs() < 1e-12);
        // From there on it runs at the new frequency: one period later, same value.
        assert!((value(&i, t + 0.4e-3) - before).abs() < 1e-9);
    }
}
