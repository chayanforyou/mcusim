//! The ESP32 as a digital part, from the `esp32` crate, run with the
//! speculation scheme of [`super::ahead`]. Pins are GPIO0–GPIO39 (pin n is
//! GPIOn; the ones the chip lacks stay floating); the program is an ELF
//! file, an app image or a merged `.bin`, as base64. Every pin's voltage
//! reaches the ADCs (a speculation stops at each conversion); the DACs
//! drive GPIO25 / GPIO26 as [`IoDrive::Analog`] through `ROUT`.

use super::ahead::{firmware_bytes, Ahead, Machine};
use super::esp8266::io_drive;
use super::{Burst, ChipDef, IoChange, IoDrive, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};
use esp32::{Esp32, Image};

const PARAMS: [Param; 6] = [
    param(&["VDD", "VCC"], 3.3),
    param(&["TR"], 5e-9),
    // Output: 20 mA default drive strength at 3.3 V (datasheet), ~40 Ω
    // (assumed). The DAC pads (GPIO25 / GPIO26) use it too: their RTC pad
    // driver has the same strength field (PDAC_DRV, reset 2), and bench
    // reports put the DAC's output resistance in the tens of ohms
    // (assumed; the datasheet gives no figure).
    param(&["ROUT"], 40.0),
    // Internal pull-ups: about 45 kΩ (datasheet, typical).
    param(&["RPULL"], 45e3),
    param(&["RIN"], 1e9),
    param(&["VIH"], f64::NAN),
];

/// Build an ESP32 ("ESP32", "ESP32-D0WD", "ESP32-WROOM-32"), or `None` if
/// `name` is not one.
pub fn build(
    name: &str,
    given: &ModelParams,
    firmware: Option<&str>,
) -> Option<Result<ChipDef, String>> {
    let n = name.to_ascii_lowercase();
    matches!(n.as_str(), "esp32" | "esp32-d0wd" | "esp32-wroom-32")
        .then(|| build_chip(given, firmware.unwrap_or("")))
}

fn build_chip(given: &ModelParams, firmware: &str) -> Result<ChipDef, String> {
    let [vdd, transition, rout, rpull, rin, vih] = read("esp32", &PARAMS, given)?;
    if !(vdd > 0.0 && transition >= 0.0 && rout > 0.0 && rpull > 0.0 && rin > 0.0) {
        return Err("esp32: need VDD, ROUT, RPULL, RIN > 0 and TR >= 0".into());
    }
    let empty = firmware.trim().is_empty();
    let image = if empty {
        Image::default()
    } else {
        let data = firmware_bytes(firmware)?;
        Image::parse(&data).map_err(|e| format!("firmware: {e}"))?
    };
    let mut d = Esp32::new(&image)?;
    d.stop_on_sample = true;
    let pins = Esp32::pin_names()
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

impl Machine for Esp32 {
    /// 2.3 V: VDDA / VDD3P3 minimum of the ESP32 (datasheet v5.3, Table
    /// 5-2; 3.0 V only for chips with in-package flash or PSRAM, which the
    /// DevKit's ESP32-D0WD is not). §2.5.3 asks for CHIP_PU low below 2.3 V;
    /// the chip is held below it (no brown-out level given: assumed).
    const MIN_SUPPLY: Option<f64> = Some(2.3);
    /// tRST: CHIP_PU below VIL_nRST for at least 50 µs resets (ESP32
    /// datasheet v5.3, §2.5.3, Table 2-4).
    const MIN_RESET_PULSE: f64 = 50e-6;

    fn time(&self) -> f64 {
        Esp32::time(self)
    }
    fn run_until(&mut self, t: f64) {
        Esp32::run_until(self, t);
    }
    fn drives(&self) -> Vec<IoDrive> {
        Esp32::drives(self).iter().map(|&d| io_drive(d)).collect()
    }
    fn take_events(&mut self) -> Vec<IoChange> {
        Esp32::take_events(self)
            .iter()
            .map(|e| (e.time, e.pin, io_drive(e.drive)))
            .collect()
    }
    fn set_links(&mut self, links: &[(usize, usize)]) {
        Esp32::set_links(self, links);
    }
    fn take_bursts(&mut self) -> Vec<Burst> {
        Esp32::take_bursts(self)
            .into_iter()
            .map(|b| Burst {
                at: b.at,
                first: b.first,
                period: b.period,
                bits: b.bits,
                count: b.count,
                pins: b.pins,
            })
            .collect()
    }
    fn set_input(&mut self, k: usize, level: Option<bool>) {
        Esp32::set_input(self, k, level);
    }
    fn set_analog(&mut self, k: usize, v: f64) {
        Esp32::set_analog(self, k, v);
    }
    fn take_sample_stop(&mut self) -> bool {
        Esp32::take_sample_stop(self)
    }
    fn halted(&self) -> bool {
        Esp32::halted(self).is_some()
    }
    fn serial_log(&self) -> Vec<(f64, u8)> {
        Esp32::serial_log(self)
    }
    fn forget_serial(&mut self, t: f64) {
        Esp32::forget_serial(self, t);
    }
    fn keep_flash_of(&mut self, other: &Self) {
        Esp32::keep_flash_of(self, other);
    }

    fn send_serial(&mut self, bytes: &[u8]) {
        Esp32::send_serial(self, bytes);
    }
}
