//! Boots a real Arduino sketch (`tests/firmware/arduino/blink`, built by
//! its `build.sh` into target/arduino) through Espressif's NONOS SDK and
//! the Arduino core: setup, loop, delay() on the SDK's software timers
//! (FRC2), digitalWrite and Serial in both directions. Skipped when the
//! sketch has not been built (it is not committed: it holds LGPL code).

use esp8266::{Drive, Esp8266, Image};

#[test]
fn arduino_blink_sketch() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/arduino/blink.ino.bin"
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run tests/firmware/arduino/build.sh first");
        return;
    };
    let mut chip = Esp8266::new(&Image::parse(&data).unwrap()).unwrap();
    let mut events = Vec::new();
    let mut t = 0.0;
    while t < 1.3 {
        t += 1e-3;
        chip.run_until(t);
        events.extend(chip.take_events());
        assert_eq!(chip.halted(), None);
        if (t - 0.9).abs() < 1e-4 {
            chip.send_serial(b"x");
        }
    }
    let out: String = chip
        .serial_log()
        .iter()
        .map(|&(_, b)| char::from(b))
        .collect();
    assert!(
        out.contains("hello from arduino\r\ntick 0\r\ntick 1\r\n"),
        "{out}"
    );
    assert!(out.contains("got x\r\n"), "{out}");

    // The LED (GPIO2) is low and high for 100 ms each (delay() runs on
    // the SDK timer: within 1 ms).
    let at = |d| {
        events
            .iter()
            .filter(|e| e.pin == 2 && e.drive == d)
            .map(|e| e.time)
            .collect::<Vec<_>>()
    };
    let (low, high) = (at(Drive::Low), at(Drive::High));
    assert!(low.len() >= 4, "{low:?}");
    for (l, h) in low.iter().zip(high.iter().filter(|&&h| h > low[0])) {
        assert!((h - l - 0.1).abs() < 1e-3, "low for {}", h - l);
    }
}
