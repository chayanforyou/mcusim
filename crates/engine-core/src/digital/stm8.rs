//! The STM8S003F3P6 as a digital part, from the `stm8` crate, run with the
//! speculation scheme of [`super::ahead`]. The program is Intel HEX text; it
//! may bring data EEPROM and option bytes.

use super::ahead::{Ahead, Machine};
use super::{ChipDef, IoChange, IoDrive, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};
use stm8::{Drive, Stm8, PIN_NAMES};

const PARAMS: [Param; 7] = [
    param(&["VDD", "VCC"], 5.0),
    // Crystal or clock on OSCIN, used if the program chooses it.
    param(&["HSE", "XTAL"], 16e6),
    param(&["TR"], 5e-9),
    // Assumed for all pins: half of the largest VOL of the high-sink ports,
    // 0.8 V at 10 mA (DS7147 table 41).
    param(&["ROUT"], 40.0),
    // Weak pull-up, typical at 5 V (table 38).
    param(&["RPULL"], 55e3),
    param(&["RIN"], 1e9),
    param(&["VIH"], f64::NAN),
];

/// Build an STM8S003F3P6, or `None` if `name` is not one.
pub fn build(
    name: &str,
    given: &ModelParams,
    firmware: Option<&str>,
) -> Option<Result<ChipDef, String>> {
    name.eq_ignore_ascii_case("stm8s003f3p6")
        .then(|| build_chip(given, firmware.unwrap_or("")))
}

fn build_chip(given: &ModelParams, firmware: &str) -> Result<ChipDef, String> {
    let [vdd, hse, transition, rout, rpull, rin, vih] = read("stm8s003f3p6", &PARAMS, given)?;
    if !(vdd > 0.0 && hse > 0.0 && transition >= 0.0 && rout > 0.0 && rpull > 0.0 && rin > 0.0) {
        return Err("stm8s003f3p6: need VDD, HSE, ROUT, RPULL, RIN > 0 and TR >= 0".into());
    }
    let memory = stm8::parse_hex(firmware).map_err(|e| format!("firmware: {e}"))?;
    let mut d = Stm8::new(memory, hse);
    d.stop_on_sample = true;
    d.set_vdd(vdd);
    Ok(ChipDef {
        pins: PIN_NAMES.map(|n| (n.into(), PinKind::Io)).into(),
        logic: Box::new(Ahead::new(d, firmware.trim().is_empty())),
        timing: Timing {
            vcc: vdd,
            // Table 38; the 0.7 V of hysteresis lie between.
            vil: 0.3 * vdd,
            vih: if vih.is_nan() { 0.7 * vdd } else { vih },
            delay: 0.0,
            transition,
            rout,
            rin,
            rpull,
            ron: 100.0,
        },
    })
}

fn io_drive(d: Drive) -> IoDrive {
    match d {
        Drive::Low => IoDrive::Low,
        Drive::High => IoDrive::High,
        Drive::PullUp => IoDrive::PullUp,
        Drive::Float => IoDrive::Float,
    }
}

impl Machine for Stm8 {
    /// Brown-out reset at 2.65 V typical (DS7147 table 20).
    const MIN_SUPPLY: Option<f64> = Some(2.65);
    /// Pulses up to 75 ns on NRST are filtered, from 500 ns they reset
    /// (table 42).
    const MIN_RESET_PULSE: f64 = 500e-9;

    fn time(&self) -> f64 {
        Stm8::time(self)
    }
    fn run_until(&mut self, t: f64) {
        Stm8::run_until(self, t);
    }
    fn drives(&self) -> Vec<IoDrive> {
        Stm8::drives(self).iter().map(|&d| io_drive(d)).collect()
    }
    fn take_events(&mut self) -> Vec<IoChange> {
        Stm8::take_events(self)
            .iter()
            .map(|e| (e.time, e.pin, io_drive(e.drive)))
            .collect()
    }
    fn set_input(&mut self, k: usize, level: Option<bool>) {
        Stm8::set_input(self, k, level);
    }
    fn set_analog(&mut self, k: usize, v: f64) {
        Stm8::set_analog(self, k, v);
    }
    fn take_sample_stop(&mut self) -> bool {
        Stm8::take_sample_stop(self)
    }
    /// An illegal instruction resets the chip, so it never stops.
    fn halted(&self) -> bool {
        false
    }
    fn serial_log(&self) -> Vec<(f64, u8)> {
        Stm8::serial_log(self)
    }
    fn forget_serial(&mut self, t: f64) {
        Stm8::forget_serial(self, t);
    }
    fn keep_flash_of(&mut self, other: &Self) {
        Stm8::keep_memory_of(self, other);
    }

    fn send_serial(&mut self, bytes: &[u8]) {
        Stm8::send_serial(self, bytes);
    }
}
