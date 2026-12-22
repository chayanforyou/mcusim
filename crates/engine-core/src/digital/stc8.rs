//! The STC8G1K08A (8051 core) as a digital part, from the `stc8` crate, run
//! with the speculation scheme of [`super::ahead`]. Pins are P3.0–P3.3, P5.4
//! and P5.5, all of them ADC inputs too; the program is Intel HEX text.
//! P5.4 is an I/O pin: its reset function, a programmer option, is off.

use super::ahead::{Ahead, Machine};
use super::{ChipDef, IoChange, IoDrive, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};
use stc8::{Drive, Stc8, PIN_NAMES};

const PARAMS: [Param; 8] = [
    param(&["VDD", "VCC"], 5.0),
    // System clock, as set by the programmer.
    param(&["FOSC", "F_CPU"], 11.0592e6),
    param(&["TR"], 5e-9),
    // Sinks 20 mA at 0.45 V (manual, Appendix O); the push-pull High side is
    // weaker (20 mA at 2.4 V with 5 V) but shares this value.
    param(&["ROUT"], 22.0),
    // Quasi-bidirectional High: 270 µA at 5 V. The port pull-up (PxPU) is
    // its own: see `port_pull_up`.
    param(&["RPULL"], 18.5e3),
    param(&["RIN"], 1e9),
    param(&["VIL"], f64::NAN),
    param(&["VIH"], f64::NAN),
];

/// Input thresholds (V) at supply `vdd`: the manual's Schmitt levels,
/// 0.99 / 1.18 V at 3.3 V and 1.32 / 1.60 V at 5 V, on a line.
fn thresholds(vdd: f64) -> (f64, f64) {
    let line = |a: f64, b: f64| a + (b - a) * (vdd - 3.3) / (5.0 - 3.3);
    (line(0.99, 1.32), line(1.18, 1.60))
}

/// Build an STC8G1K08A, or `None` if `name` is not one.
pub fn build(
    name: &str,
    given: &ModelParams,
    firmware: Option<&str>,
) -> Option<Result<ChipDef, String>> {
    name.eq_ignore_ascii_case("stc8g1k08a")
        .then(|| build_chip(given, firmware.unwrap_or("")))
}

fn build_chip(given: &ModelParams, firmware: &str) -> Result<ChipDef, String> {
    let [vdd, fosc, transition, rout, rpull, rin, vil, vih] = read("stc8g1k08a", &PARAMS, given)?;
    if !(vdd > 0.0 && transition >= 0.0 && rout > 0.0 && rpull > 0.0 && rin > 0.0) {
        return Err("stc8g1k08a: need VDD, ROUT, RPULL, RIN > 0 and TR >= 0".into());
    }
    let code = stc8::parse_hex(firmware).map_err(|e| format!("firmware: {e}"))?;
    let mut d = Stc8::new(code, fosc).map_err(|e| format!("stc8g1k08a: {e}"))?;
    d.stop_on_sample = true;
    d.vcc = vdd;
    let (low, high) = thresholds(vdd);
    let or = |given: f64, level| if given.is_nan() { level } else { given };
    Ok(ChipDef {
        pins: PIN_NAMES.map(|n| (n.into(), PinKind::Io)).into(),
        logic: Box::new(Ahead::new(d, firmware.trim().is_empty())),
        timing: Timing {
            vcc: vdd,
            vil: or(vil, low),
            vih: or(vih, high),
            delay: 0.0,
            transition,
            rout,
            rin,
            rpull,
            ron: 100.0,
        },
    })
}

/// The port pull-up resistor (PxPU, Ω) at supply `vdd`: 5.9 kΩ at 3.3 V
/// and 4.2 kΩ at 5 V (manual of 2025-03-04, Appendix E, typ), on a line
/// (assumed between and past them).
fn port_pull_up(vdd: f64) -> f64 {
    5.9e3 + (4.2e3 - 5.9e3) * (vdd - 3.3) / (5.0 - 3.3)
}

fn io_drive(d: Drive) -> IoDrive {
    match d {
        Drive::Low => IoDrive::Low,
        Drive::High => IoDrive::High,
        Drive::PullUp => IoDrive::PullUp,
        Drive::PortPullUp => IoDrive::StrongPullUp,
        Drive::Float => IoDrive::Float,
    }
}

impl Machine for Stc8 {
    /// Power-on reset at 1.69–1.82 V (manual, Appendix O).
    const MIN_SUPPLY: Option<f64> = Some(1.75);
    /// Assumed: the manual gives no width, and the pin is a reset input only
    /// if the programmer made it one.
    const MIN_RESET_PULSE: f64 = 1e-6;

    fn strong_pull_up(&self) -> Option<f64> {
        Some(port_pull_up(self.vcc))
    }

    fn time(&self) -> f64 {
        Stc8::time(self)
    }
    fn run_until(&mut self, t: f64) {
        Stc8::run_until(self, t);
    }
    fn drives(&self) -> Vec<IoDrive> {
        Stc8::drives(self).iter().map(|&d| io_drive(d)).collect()
    }
    fn take_events(&mut self) -> Vec<IoChange> {
        Stc8::take_events(self)
            .iter()
            .map(|e| (e.time, e.pin, io_drive(e.drive)))
            .collect()
    }
    fn set_input(&mut self, k: usize, level: Option<bool>) {
        Stc8::set_input(self, k, level);
    }
    fn set_analog(&mut self, k: usize, v: f64) {
        Stc8::set_analog(self, k, v);
    }
    fn take_sample_stop(&mut self) -> bool {
        Stc8::take_sample_stop(self)
    }
    fn halted(&self) -> bool {
        Stc8::halted(self).is_some()
    }
    fn serial_log(&self) -> Vec<(f64, u8)> {
        Stc8::serial_log(self)
    }
    fn forget_serial(&mut self, t: f64) {
        Stc8::forget_serial(self, t);
    }
    fn keep_flash_of(&mut self, other: &Self) {
        Stc8::keep_eeprom_of(self, other);
    }

    fn send_serial(&mut self, bytes: &[u8]) {
        Stc8::send_serial(self, bytes);
    }
}
