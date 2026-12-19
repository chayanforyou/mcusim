//! STM32F103 / STM32F401 as digital parts, from the `stm32` crate, run
//! with the speculation scheme of [`super::ahead`]. Time is kept in
//! seconds, since the core clock changes when the program starts the PLL.

use super::ahead::{firmware_bytes, Ahead, Machine};
use super::{ChipDef, IoChange, IoDrive, PinKind, Timing};
use crate::devices::params::{p, read, ModelParams, Param};
use stm32::{by_name, Drive, Image, Stm32};

const PARAMS: [Param; 7] = [
    p(&["VDD", "VCC"], 3.3),
    // Crystal: the board's (8 MHz Blue Pill, 25 MHz Black Pill) if not given.
    p(&["HSE", "XTAL"], f64::NAN),
    p(&["TR"], 5e-9),
    // Output: VOL 0.4 V at 8 mA (datasheet), about 50 Ω.
    p(&["ROUT"], 50.0),
    // Pull-up / pull-down: 40 kΩ typical.
    p(&["RPULL"], 40e3),
    p(&["RIN"], 1e9),
    p(&["VIH"], f64::NAN),
];

/// Build STM32 `name` (e.g. "STM32F103C8"), or `None` if it is not one.
pub fn build(
    name: &str,
    given: &ModelParams,
    firmware: Option<&str>,
) -> Option<Result<ChipDef, String>> {
    let v = by_name(name)?;
    Some(make(v, given, firmware.unwrap_or("")))
}

fn make(
    v: &'static stm32::Variant,
    given: &ModelParams,
    firmware: &str,
) -> Result<ChipDef, String> {
    let lname = v.name.to_ascii_lowercase();
    let [vdd, hse, tr, rout, rpull, rin, vih] = read(&lname, &PARAMS, given)?;
    let hse = if hse.is_nan() { v.hse } else { hse };
    if !(vdd > 0.0 && hse > 0.0 && tr >= 0.0 && rout > 0.0 && rpull > 0.0 && rin > 0.0) {
        return Err(format!(
            "{lname}: need VDD, HSE, ROUT, RPULL, RIN > 0 and TR >= 0"
        ));
    }
    let empty = firmware.trim().is_empty();
    let image = if empty {
        Image::default()
    } else {
        let data = firmware_bytes(firmware)?;
        Image::parse(&data, 0x0800_0000).map_err(|e| format!("firmware: {e}"))?
    };
    let mut d = Stm32::new(v, &image, hse)?;
    d.set_vdd(vdd);
    d.stop_on_sample = true;
    let pins = d
        .pin_names()
        .into_iter()
        .map(|n| (n, PinKind::Io))
        .collect();
    // CMOS input levels (VIL 0.3·VDD, VIH 0.7·VDD).
    let timing = Timing {
        vcc: vdd,
        vil: 0.3 * vdd,
        vih: if vih.is_nan() { 0.7 * vdd } else { vih },
        tpd: 0.0,
        tr,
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

fn io_drive(d: Drive) -> IoDrive {
    match d {
        Drive::Low => IoDrive::Low,
        Drive::High => IoDrive::High,
        Drive::PullUp => IoDrive::PullUp,
        Drive::PullDown => IoDrive::PullDown,
        Drive::Float => IoDrive::Float,
    }
}

impl Machine for Stm32 {
    /// STM32F103: VDD 2–3.6 V (DS5319 Rev 20, Table 9); the same level is
    /// used for the F401 (not checked). Brown-out at it is assumed (the
    /// POR/PDR at 1.88–1.92 V typical, Table 11, and the PVD are not modelled).
    const MIN_SUPPLY: Option<f64> = Some(2.0);
    /// NRST: pulses up to VF(NRST) 100 ns are filtered, from VNF(NRST)
    /// 300 ns they reset (DS5319 Rev 20, Table 39); 300 ns is used. Assumed
    /// for the F401.
    const MIN_RESET_PULSE: f64 = 300e-9;

    fn time(&self) -> f64 {
        Stm32::time(self)
    }
    fn run_until(&mut self, t: f64) {
        Stm32::run_until(self, t);
    }
    fn drives(&self) -> Vec<IoDrive> {
        Stm32::drives(self).iter().map(|&d| io_drive(d)).collect()
    }
    fn take_events(&mut self) -> Vec<IoChange> {
        Stm32::take_events(self)
            .iter()
            .map(|e| (e.t, e.pin, io_drive(e.drive)))
            .collect()
    }
    fn set_input(&mut self, k: usize, level: Option<bool>) {
        Stm32::set_input(self, k, level);
    }
    fn set_analog(&mut self, k: usize, v: f64) {
        Stm32::set_analog(self, k, v);
    }
    fn take_sample_stop(&mut self) -> bool {
        Stm32::take_sample_stop(self)
    }
    fn halted(&self) -> bool {
        Stm32::halted(self).is_some()
    }
    fn serial_log(&self) -> Vec<(f64, u8)> {
        Stm32::serial_log(self)
    }
    fn forget_serial(&mut self, t: f64) {
        Stm32::forget_serial(self, t);
    }
    fn keep_flash_of(&mut self, other: &Self) {
        Stm32::keep_flash_of(self, other);
    }

    fn send_serial(&mut self, bytes: &[u8]) {
        Stm32::send_serial(self, bytes);
    }
}
