//! The ESP8266 as a digital part, from the `esp8266` crate, run with the
//! speculation scheme of [`super::ahead`]. Pins are GPIO0–GPIO16 and A0
//! (TOUT, the ADC input: an `Io` pin that never drives, so its voltage
//! reaches the chip; a speculation stops at each conversion); the program
//! is an ELF file or a `.bin` (esptool or Arduino), as base64.

use super::ahead::{firmware_bytes, Ahead, Machine};
use super::{ChipDef, IoChange, IoDrive, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};
use esp8266::{Drive, Esp8266, Image};

const PARAMS: [Param; 6] = [
    param(&["VDD", "VCC"], 3.3),
    param(&["TR"], 5e-9),
    // Output: about 12 mA drive at 3.3 V (datasheet), ~40 Ω (assumed).
    param(&["ROUT"], 40.0),
    // Pull-ups: 30–100 kΩ (assumed 50 kΩ).
    param(&["RPULL"], 50e3),
    param(&["RIN"], 1e9),
    param(&["VIH"], f64::NAN),
];

/// Build an ESP8266 ("ESP8266" or "ESP8266EX"), or `None` if `name` is
/// not one.
pub fn build(
    name: &str,
    given: &ModelParams,
    firmware: Option<&str>,
) -> Option<Result<ChipDef, String>> {
    let n = name.to_ascii_lowercase();
    (n == "esp8266" || n == "esp8266ex").then(|| build_chip(given, firmware.unwrap_or("")))
}

fn build_chip(given: &ModelParams, firmware: &str) -> Result<ChipDef, String> {
    let [vdd, transition, rout, rpull, rin, vih] = read("esp8266", &PARAMS, given)?;
    if !(vdd > 0.0 && transition >= 0.0 && rout > 0.0 && rpull > 0.0 && rin > 0.0) {
        return Err("esp8266: need VDD, ROUT, RPULL, RIN > 0 and TR >= 0".into());
    }
    let empty = firmware.trim().is_empty();
    let image = if empty {
        Image::default()
    } else {
        let data = firmware_bytes(firmware)?;
        Image::parse(&data).map_err(|e| format!("firmware: {e}"))?
    };
    let mut d = Esp8266::new(&image)?;
    d.stop_on_sample = true;
    let pins = Esp8266::pin_names()
        .into_iter()
        .map(|n| (n, PinKind::Io))
        .collect();
    // Input levels: VIL 0.25·VDD, VIH 0.75·VDD (datasheet).
    let timing = Timing {
        vcc: vdd,
        vil: 0.25 * vdd,
        vih: if vih.is_nan() { 0.75 * vdd } else { vih },
        delay: 0.0,
        transition,
        rout,
        rin,
        rpull,
        ron: 100.0,
    };
    Ok(ChipDef {
        pins,
        logic: Box::new(Ahead::new(d, empty)),
        timing,
    })
}

pub(super) fn io_drive(d: Drive) -> IoDrive {
    match d {
        Drive::Low => IoDrive::Low,
        Drive::High => IoDrive::High,
        Drive::PullUp => IoDrive::PullUp,
        Drive::PullDown => IoDrive::PullDown,
        Drive::Float => IoDrive::Float,
        Drive::Analog(n) => IoDrive::Analog(n),
    }
}

impl Machine for Esp8266 {
    /// Working voltage 2.5–3.6 V (ESP8266EX datasheet v7.1, Table 5-1).
    /// Brown-out at it is assumed (the datasheet gives no level).
    const MIN_SUPPLY: Option<f64> = Some(2.5);
    /// Assumed as the ESP32's 50 µs: the ESP8266EX datasheet v7.1 (§5.1,
    /// Table 5-2) gives reset rise times and delays but no minimum width,
    /// nor does the ESP8266 System Description v1.4 (§1.4.2). The hardware
    /// design guidelines (too large to fetch; quoted by search excerpts only)
    /// give CHIP_EN below 0.6 V for at least 200 µs, not an EXT_RSTB width.
    const MIN_RESET_PULSE: f64 = 50e-6;

    fn time(&self) -> f64 {
        Esp8266::time(self)
    }
    fn run_until(&mut self, t: f64) {
        Esp8266::run_until(self, t);
    }
    fn drives(&self) -> Vec<IoDrive> {
        Esp8266::drives(self).iter().map(|&d| io_drive(d)).collect()
    }
    fn take_events(&mut self) -> Vec<IoChange> {
        Esp8266::take_events(self)
            .iter()
            .map(|e| (e.time, e.pin, io_drive(e.drive)))
            .collect()
    }
    fn set_input(&mut self, k: usize, level: Option<bool>) {
        Esp8266::set_input(self, k, level);
    }
    fn set_analog(&mut self, k: usize, v: f64) {
        Esp8266::set_analog(self, k, v);
    }
    fn take_sample_stop(&mut self) -> bool {
        Esp8266::take_sample_stop(self)
    }
    fn halted(&self) -> bool {
        Esp8266::halted(self).is_some()
    }
    fn serial_log(&self) -> Vec<(f64, u8)> {
        Esp8266::serial_log(self)
    }
    fn forget_serial(&mut self, t: f64) {
        Esp8266::forget_serial(self, t);
    }
    fn keep_flash_of(&mut self, other: &Self) {
        Esp8266::keep_flash_of(self, other);
    }

    fn send_serial(&mut self, bytes: &[u8]) {
        Esp8266::send_serial(self, bytes);
    }
}
