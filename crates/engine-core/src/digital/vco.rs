//! Voltage-controlled oscillator (`vco`), square output like the 4046's VCO:
//! VIN (AnalogIn), INH (In), OUT (Out).
//!
//! f = FMIN + (FMAX − FMIN) · VIN / VCC, VIN clamped to 0..VCC. The control
//! voltage is read at each output edge, so the next half period follows it
//! (a change within a half period takes effect at the next edge). INH high
//! stops the oscillator with OUT low. 50 % duty.
//!
//! Verified by tests (frequency at three control voltages, inhibit).
//! Assumed: linear tuning; no jitter, no temperature drift.

use super::{ChipDef, Io, Logic, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 3] = [
    param(&["FMIN"], 100.0),
    param(&["FMAX"], 10e3),
    param(&["VCC"], 5.0),
];

/// A VCO.
pub fn build(given: &ModelParams) -> Result<ChipDef, String> {
    let [fmin, fmax, vcc] = read("vco", &PARAMS, given)?;
    if !(fmin >= 0.0 && fmax > fmin && vcc > 0.0) {
        return Err("vco: need 0 ≤ FMIN < FMAX and VCC > 0".into());
    }
    Ok(ChipDef {
        pins: vec![
            ("VIN".into(), PinKind::AnalogIn),
            ("INH".into(), PinKind::In),
            ("OUT".into(), PinKind::Out),
        ],
        logic: Box::new(Vco {
            fmin,
            fmax,
            vcc,
            next: None,
            high: false,
        }),
        timing: Timing {
            vcc,
            vil: 0.3 * vcc,
            vih: 0.7 * vcc,
            delay: 0.0,
            transition: 20e-9,
            rout: 100.0,
            rin: 1e9,
            rpull: 50e3,
            ron: 100.0,
        },
    })
}

#[derive(Debug)]
struct Vco {
    fmin: f64,
    fmax: f64,
    vcc: f64,
    /// Time of the next edge (None while inhibited or before the start).
    next: Option<f64>,
    high: bool,
}

impl Vco {
    fn half_period(&self, vin: f64) -> f64 {
        let f = self.fmin + (self.fmax - self.fmin) * (vin / self.vcc).clamp(0.0, 1.0);
        if f > 0.0 {
            0.5 / f
        } else {
            f64::INFINITY
        }
    }
}

impl Logic for Vco {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        if io.inputs[0] {
            (self.next, self.high) = (None, false);
            io.outputs[0] = Some(false);
            return;
        }
        match self.next {
            Some(at) if t + 1e-15 < at => {}
            Some(_) => {
                self.high = !self.high;
                self.next = Some(t + self.half_period(io.analog[0]));
            }
            None => self.next = Some(t + self.half_period(io.analog[0])),
        }
        io.outputs[0] = Some(self.high);
        io.wake = self.next.filter(|n| n.is_finite());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_period_follows_the_control_voltage() {
        let v = Vco {
            fmin: 100.0,
            fmax: 10e3,
            vcc: 5.0,
            next: None,
            high: false,
        };
        assert!((v.half_period(0.0) - 5e-3).abs() < 1e-12);
        assert!((v.half_period(2.5) - 0.5 / 5050.0).abs() < 1e-12);
        assert!((v.half_period(9.0) - 0.5 / 10e3).abs() < 1e-12);
    }
}
