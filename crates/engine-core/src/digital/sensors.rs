//! Digital sensors whose reading comes from an analog input (a sensor
//! part's slider drives it through a `variable` voltage):
//!
//! - `hcsr04` ultrasonic ranger: TRIG (In), ECHO (Io, driven), DIST (AnalogIn,
//!   1 V per metre). A TRIG pulse of at least 10 µs, on its falling edge,
//!   starts a burst; 450 µs later ECHO goes high for the round trip at
//!   343 m/s (58.3 µs per cm). Out of range (2 cm – 4 m): ECHO high 38 ms.
//!   Retriggers during a measurement are ignored.
//! - `dht11` / `dht22` humidity and temperature: DATA (Io, open drain), TEMP
//!   and HUM (AnalogIn, 0.01 V per °C and per %RH). The host pulls DATA low
//!   (DHT11 ≥ 18 ms, DHT22 ≥ 1 ms; accepted from 0.8 ms) and releases it;
//!   after 30 µs the sensor answers 80 µs low, 80 µs high, then 40 bits
//!   (50 µs low, then high 26 µs for 0 or 70 µs for 1, MSB first) and a
//!   final 50 µs low. DHT11 bytes: humidity, its tenths, temperature, its
//!   tenths, checksum; DHT22: humidity × 10 and temperature × 10 as 16-bit
//!   words (bit 15 = below zero), then the checksum.
//!
//! With VCC wired (`PowerPins`) the levels follow it, and below
//! [`MIN_SUPPLY`] the sensor is off.
//!
//! Verified against the HC-SR04 and the Aosong DHT11 / AM2302 datasheets.
//! Assumed: the HC-SR04 runs from 3 V (it is specified at 5 V only), no minimum time between readings, no noise; the DHT11 rounds to
//! whole units (the newer DHT11 also gives tenths of a degree).

use super::{ChipDef, Io, IoDrive, Logic, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

const PARAMS: [Param; 1] = [param(&["VCC"], 5.0)];

/// Lowest supply (V) the sensors run at (DHT11: 3 V).
const MIN_SUPPLY: f64 = 3.0;

/// Pins at `vcc` that read Low below `vil` and High above `vih` (fractions of it).
fn timing(vcc: f64, [vil, vih]: [f64; 2]) -> Timing {
    Timing {
        vcc,
        vil: vil * vcc,
        vih: vih * vcc,
        delay: 0.0,
        transition: 50e-9,
        rout: 100.0,
        rin: 1e9,
        rpull: 10e3,
        ron: 100.0,
    }
}

fn pins(list: &[(&str, PinKind)]) -> Vec<(String, PinKind)> {
    list.iter().map(|(n, k)| ((*n).to_owned(), *k)).collect()
}

/// HC-SR04 ultrasonic ranger.
pub fn hcsr04(given: &ModelParams) -> Result<ChipDef, String> {
    let [vcc] = read("hcsr04", &PARAMS, given)?;
    Ok(ChipDef {
        pins: pins(&[
            ("TRIG", PinKind::In),
            ("ECHO", PinKind::Io),
            ("DIST", PinKind::AnalogIn),
        ]),
        logic: Box::new(Ranger::default()),
        // A TTL trigger input: 0.8 V and 2.0 V at 5 V.
        timing: timing(vcc, [0.16, 0.4]),
    })
}

/// Speed of sound (m/s) at 20 °C.
const SOUND: f64 = 343.0;
/// From the end of TRIG to the rise of ECHO (the 40 kHz burst).
const BURST: f64 = 450e-6;
/// ECHO width when nothing is in range.
const NO_ECHO: f64 = 38e-3;

#[derive(Debug, Default)]
struct Ranger {
    started: bool,
    trig_rose: f64,
    busy_until: f64,
}

impl Logic for Ranger {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        if !std::mem::replace(&mut self.started, true) {
            io.forecast = Some((t, vec![(t, 0, IoDrive::Low)]));
        }
        if io.rose(0) {
            self.trig_rose = t;
        }
        if !io.fell(0) || t < self.busy_until || t - self.trig_rose < 9e-6 {
            return;
        }
        let metres = io.analog[1];
        let width = if (0.02..=4.0).contains(&metres) {
            2.0 * metres / SOUND
        } else {
            NO_ECHO
        };
        let rise = t + BURST;
        self.busy_until = rise + width;
        io.forecast = Some((
            t,
            vec![(rise, 0, IoDrive::High), (rise + width, 0, IoDrive::Low)],
        ));
    }

    fn min_supply(&self) -> Option<f64> {
        Some(MIN_SUPPLY)
    }

    fn reset(&mut self, t: f64) -> f64 {
        *self = Self::default();
        t
    }
}

/// DHT11 (`dht22` false) or DHT22 / AM2302 (`dht22` true).
pub fn dht(dht22: bool, given: &ModelParams) -> Result<ChipDef, String> {
    let [vcc] = read(if dht22 { "dht22" } else { "dht11" }, &PARAMS, given)?;
    Ok(ChipDef {
        pins: pins(&[
            ("DATA", PinKind::Io),
            ("TEMP", PinKind::AnalogIn),
            ("HUM", PinKind::AnalogIn),
        ]),
        logic: Box::new(Dht {
            dht22,
            low_since: None,
            busy_until: 0.0,
        }),
        timing: timing(vcc, [0.3, 0.7]),
    })
}

#[derive(Debug)]
struct Dht {
    dht22: bool,
    low_since: Option<f64>,
    busy_until: f64,
}

/// The 5 bytes a DHT sends for `temp` °C and `hum` %RH.
fn frame(dht22: bool, temp: f64, hum: f64) -> [u8; 5] {
    let [h, tc] = if dht22 {
        let h = (hum.clamp(0.0, 100.0) * 10.0).round() as u16;
        let t10 = (temp.clamp(-40.0, 80.0) * 10.0).round();
        let t = (t10.abs() as u16) | if t10 < 0.0 { 0x8000 } else { 0 };
        [h, t]
    } else {
        let h = hum.clamp(20.0, 90.0).round() as u16;
        let t = temp.clamp(0.0, 50.0).round() as u16;
        [h << 8, t << 8]
    };
    let [a, b] = h.to_be_bytes();
    let [c, d] = tc.to_be_bytes();
    let sum = a.wrapping_add(b).wrapping_add(c).wrapping_add(d);
    [a, b, c, d, sum]
}

impl Logic for Dht {
    fn eval(&mut self, io: &mut Io<'_>) {
        let t = io.time;
        if t < self.busy_until {
            return; // our own answer on the line
        }
        if io.fell(0) {
            self.low_since = Some(t);
        }
        if !io.rose(0) {
            return;
        }
        let Some(since) = self.low_since.take() else {
            return;
        };
        if t - since < 0.8e-3 {
            return;
        }
        let bytes = frame(self.dht22, io.analog[1] * 100.0, io.analog[2] * 100.0);
        let mut at = t + 30e-6;
        let mut drives = vec![(at, 0, IoDrive::Low), (at + 80e-6, 0, IoDrive::Float)];
        at += 160e-6;
        for byte in bytes {
            for b in (0..8).rev() {
                drives.push((at, 0, IoDrive::Low));
                drives.push((at + 50e-6, 0, IoDrive::Float));
                at += 50e-6 + if byte >> b & 1 == 1 { 70e-6 } else { 26e-6 };
            }
        }
        drives.push((at, 0, IoDrive::Low));
        drives.push((at + 50e-6, 0, IoDrive::Float));
        self.busy_until = at + 60e-6;
        io.forecast = Some((t, drives));
    }

    fn min_supply(&self) -> Option<f64> {
        Some(MIN_SUPPLY)
    }

    fn reset(&mut self, t: f64) -> f64 {
        (self.low_since, self.busy_until) = (None, t);
        t
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dht_frames() {
        // AM2302 datasheet example: 65.2 %RH, 35.1 °C.
        assert_eq!(frame(true, 35.1, 65.2), [0x02, 0x8C, 0x01, 0x5F, 0xEE]);
        // Below zero: -10.1 °C.
        assert_eq!(frame(true, -10.1, 50.0)[2..4], [0x80, 0x65]);
        assert_eq!(frame(false, 24.6, 40.0), [40, 0, 25, 0, 65]);
    }
}
