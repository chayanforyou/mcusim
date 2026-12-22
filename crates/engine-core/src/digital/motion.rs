//! Position-controlled actuators as digital parts. Each reports its shaft
//! angle on an analog output (1 V per 100°), which the UI reads to draw it.
//!
//! - `servo`: hobby servo (SG90, MG996R). SIG pulses of `PMIN`–`PMAX` s
//!   (default 544–2400 µs, the Arduino Servo library's range) set the target
//!   angle 0–180°; the horn turns towards it at `RATE` °/s (SG90: 0.1 s/60°
//!   = 600 °/s). Pulses outside 0.3–3 ms are ignored, and the servo holds its
//!   angle without pulses. Pins: SIG, ANGLE.
//! - `stepper`: unipolar 28BYJ-48 behind a ULN2003 (a coil is energised
//!   while its pin is low). Coil order A, B, C, D (IN1–IN4); one or two
//!   adjacent energised coils pull the rotor to that half-step (8 per
//!   electrical turn); `STEPS` half-steps per output turn (28BYJ-48: 4096,
//!   its datasheet's 5.625°/64). A pattern 3 or 4 half-steps away, or a
//!   step faster than `MAXRATE` half-steps/s, is missed. Pins: A, B, C, D,
//!   ANGLE.
//!
//! With its supply pins wired (`PowerPins`) the servo runs from
//! [`SERVO_MIN_SUPPLY`]; off, the horn stays where it is.
//!
//! Assumed: that minimum (servos are specified from 4.8 V but run on less) and
//! signal levels that do not depend on the supply; no torque, load or overshoot; the servo moves at constant speed.

use super::{ChipDef, Io, Logic, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

/// Angle output scale (V per degree).
pub const VOLTS_PER_DEGREE: f64 = 0.01;
/// Lowest supply a servo moves at (V).
const SERVO_MIN_SUPPLY: f64 = 3.5;
/// Time between position updates while moving (s).
const FRAME: f64 = 2e-3;

const SERVO: [Param; 5] = [
    param(&["PMIN"], 544e-6),
    param(&["PMAX"], 2400e-6),
    param(&["RATE"], 600.0),
    param(&["START"], 90.0),
    param(&["VCC"], 5.0),
];

const STEPPER: [Param; 3] = [
    param(&["STEPS"], 4096.0),
    param(&["MAXRATE"], 1000.0),
    param(&["VCC"], 5.0),
];

fn timing(vcc: f64) -> Timing {
    Timing {
        vcc,
        vil: 0.3 * vcc,
        vih: 0.6 * vcc,
        delay: 0.0,
        transition: 1e-6,
        rout: 1.0,
        rin: 1e6,
        rpull: 1e9,
        ron: 100.0,
    }
}

/// A hobby servo.
pub fn servo(given: &ModelParams) -> Result<ChipDef, String> {
    let [pmin, pmax, rate, start, vcc] = read("servo", &SERVO, given)?;
    if !(pmin > 0.0 && pmax > pmin && rate > 0.0 && (0.0..=180.0).contains(&start) && vcc > 0.0) {
        return Err("servo: need 0 < PMIN < PMAX, RATE > 0, START 0–180 and VCC > 0".into());
    }
    Ok(ChipDef {
        pins: vec![
            ("SIG".into(), PinKind::In),
            ("ANGLE".into(), PinKind::AnalogOut),
        ],
        logic: Box::new(Servo {
            pmin,
            pmax,
            rate,
            angle: start,
            target: start,
            updated_at: 0.0,
            rose: None,
        }),
        timing: timing(vcc),
    })
}

#[derive(Debug)]
struct Servo {
    pmin: f64,
    pmax: f64,
    rate: f64,
    angle: f64,
    target: f64,
    /// Time `angle` was last updated.
    updated_at: f64,
    rose: Option<f64>,
}

impl Servo {
    /// Move towards the target over the time since the last update.
    fn turn(&mut self, t: f64) {
        let step = self.rate * (t - self.updated_at).max(0.0);
        self.angle += (self.target - self.angle).clamp(-step, step);
        self.updated_at = t;
    }
}

impl Logic for Servo {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        self.turn(t);
        if io.rose(0) {
            self.rose = Some(t);
        } else if io.fell(0) {
            if let Some(r) = self.rose.take() {
                let width = t - r;
                if (0.3e-3..=3e-3).contains(&width) {
                    let k = ((width - self.pmin) / (self.pmax - self.pmin)).clamp(0.0, 1.0);
                    self.target = 180.0 * k;
                }
            }
        }
        io.analog_out[0] = self.angle * VOLTS_PER_DEGREE;
        io.wake = ((self.target - self.angle).abs() > 1e-9).then_some(t + FRAME);
    }

    fn min_supply(&self) -> Option<f64> {
        Some(SERVO_MIN_SUPPLY)
    }

    fn regulated(&self) -> bool {
        true
    }

    fn reset(&mut self, t: f64) -> f64 {
        self.turn(t);
        (self.target, self.rose) = (self.angle, None);
        t
    }
}

/// A 28BYJ-48-style unipolar stepper.
pub fn stepper(given: &ModelParams) -> Result<ChipDef, String> {
    let [steps, max_rate, vcc] = read("stepper", &STEPPER, given)?;
    if !(steps >= 8.0 && max_rate > 0.0 && vcc > 0.0) {
        return Err("stepper: need STEPS >= 8, MAXRATE > 0 and VCC > 0".into());
    }
    let mut pins: Vec<_> = ["A", "B", "C", "D"]
        .map(|n| (n.to_owned(), PinKind::In))
        .into();
    pins.push(("ANGLE".into(), PinKind::AnalogOut));
    Ok(ChipDef {
        pins,
        logic: Box::new(Stepper {
            steps,
            min_gap: 1.0 / max_rate,
            position: 0,
            last: f64::NEG_INFINITY,
        }),
        timing: timing(vcc),
    })
}

#[derive(Debug)]
struct Stepper {
    steps: f64,
    min_gap: f64,
    /// Half-steps from the start (the rotor starts aligned with coil A).
    position: i64,
    last: f64,
}

/// Half-step (0–7) the energised coils pull to: A 0, AB 1, B 2, … DA 7.
fn pulled(coils: u8) -> Option<i64> {
    Some(match coils {
        0b0001 => 0,
        0b0011 => 1,
        0b0010 => 2,
        0b0110 => 3,
        0b0100 => 4,
        0b1100 => 5,
        0b1000 => 6,
        0b1001 => 7,
        _ => return None,
    })
}

impl Logic for Stepper {
    fn eval(&mut self, io: &mut Io<'_>) {
        let coils = (0..4).fold(0u8, |c, k| c | u8::from(!io.inputs[k]) << k);
        if let Some(target) = pulled(coils) {
            // Shortest way round the electrical turn: −3…+4 half-steps.
            let d = (target - self.position.rem_euclid(8) + 3).rem_euclid(8) - 3;
            if (-2..=2).contains(&d)
                && d != 0
                && io.time - self.last >= self.min_gap * d.unsigned_abs() as f64
            {
                self.position += d;
                self.last = io.time;
            }
        }
        #[allow(clippy::cast_precision_loss)]
        let degrees = 360.0 * self.position as f64 / self.steps;
        io.analog_out[0] = degrees * VOLTS_PER_DEGREE;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eval(l: &mut dyn Logic, t: f64, inputs: &[bool], prev: &[bool]) -> f64 {
        let mut out = [0.0];
        let mut io = Io {
            time: t,
            inputs,
            prev,
            analog: &[],
            outputs: &mut [],
            analog_out: &mut out,
            switches: &mut [],
            wake: None,
            forecast: None,
            bursts: None,
        };
        l.eval(&mut io);
        out[0] / VOLTS_PER_DEGREE
    }

    #[test]
    fn servo_follows_pulse_width_at_its_speed() {
        let def = servo(&ModelParams::new()).unwrap();
        let mut s = def.logic;
        // A 2400 µs pulse: target 180°, from 90° at 600 °/s.
        eval(s.as_mut(), 0.0, &[true], &[false]);
        eval(s.as_mut(), 2.4e-3, &[false], &[true]);
        let a = eval(s.as_mut(), 2.4e-3 + 0.1, &[false], &[false]);
        assert!((a - 150.0).abs() < 1e-6, "{a}");
        let a = eval(s.as_mut(), 1.0, &[false], &[false]);
        assert!((a - 180.0).abs() < 1e-9);
        // 1472 µs: 90° again; a 5 ms pulse is ignored.
        eval(s.as_mut(), 2.0, &[true], &[false]);
        eval(s.as_mut(), 2.0 + 1472e-6, &[false], &[true]);
        eval(s.as_mut(), 3.0, &[true], &[false]);
        eval(s.as_mut(), 3.005, &[false], &[true]);
        let a = eval(s.as_mut(), 4.0, &[false], &[false]);
        assert!((a - 90.0).abs() < 1e-6, "{a}");
    }

    #[test]
    fn stepper_half_steps_both_ways_and_misses_jumps() {
        let mut s = stepper(&ModelParams::new()).unwrap().logic;
        // Low = energised: A, AB, B (forward two half-steps).
        let pins = |c: u8| [c & 1 == 0, c & 2 == 0, c & 4 == 0, c & 8 == 0];
        let mut t = 0.0;
        let mut step = |s: &mut Box<dyn Logic>, c: u8| {
            t += 2e-3;
            eval(s.as_mut(), t, &pins(c), &pins(0))
        };
        step(&mut s, 0b0001);
        step(&mut s, 0b0011);
        let a = step(&mut s, 0b0010);
        assert!((a - 2.0 * 360.0 / 4096.0).abs() < 1e-9);
        // Backwards to DA (−3 from B): too far, missed.
        assert!((step(&mut s, 0b1001) - a).abs() < 1e-12);
        // Full steps back: A then D (−2 each).
        step(&mut s, 0b0001);
        let b = step(&mut s, 0b1000);
        assert!((b + 2.0 * 360.0 / 4096.0).abs() < 1e-9, "{b}");
    }
}
