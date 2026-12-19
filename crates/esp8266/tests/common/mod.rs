//! Helpers for the tests that run real Arduino sketches (built by
//! `tests/firmware/arduino/build.sh` into target/arduino, never committed).

#![allow(dead_code)]

use esp8266::{Drive, Esp8266, Image, PinEvent};

/// The chip running sketch `name`, or `None` (with a note) when it has
/// not been built.
pub fn sketch(name: &str) -> Option<Esp8266> {
    let path = format!(
        "{}/../../target/arduino/{name}.ino.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run tests/firmware/arduino/build.sh {name} first");
        return None;
    };
    Some(Esp8266::new(&Image::parse(&data).unwrap()).unwrap())
}

/// Everything the UARTs sent, as text.
pub fn text(chip: &Esp8266) -> String {
    chip.serial_log()
        .iter()
        .map(|&(_, b)| char::from(b))
        .collect()
}

/// Run until `out` appears in the serial output (or `limit` s), in slices
/// of `dt` s, collecting pin events.
pub fn run_until_text(chip: &mut Esp8266, out: &str, limit: f64, dt: f64) -> Vec<PinEvent> {
    let mut events = Vec::new();
    while !text(chip).contains(out) && chip.time() < limit {
        chip.run_until(chip.time() + dt);
        events.extend(chip.take_events());
        assert_eq!(chip.halted(), None, "{}", text(chip));
    }
    events
}

/// Whether a drive pulls the line low (open-drain buses).
pub fn pulls_low(d: Drive) -> bool {
    d == Drive::Low
}
