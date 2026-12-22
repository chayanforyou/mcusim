//! Boots a real Arduino-ESP32 sketch (`tests/firmware/arduino/blink`, built
//! by its `build.sh` into target/arduino-esp32) through ESP-IDF and the
//! Arduino core on both CPUs: IDF startup (cache MMU, RTC clock calibration,
//! SPI flash detection, partition table MD5), FreeRTOS SMP with
//! cross-core interrupts and window spills on context switches, setup and
//! loop on the APP CPU, delay() on the FreeRTOS tick, digitalWrite and
//! Serial (UART driver, REF_TICK baud clock) in both directions. Skipped
//! when the sketch has not been built (it is not committed: it holds LGPL
//! code).

use esp32::{Drive, Esp32, Image};

#[test]
fn arduino_blink_sketch() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/arduino-esp32/blink.ino.merged.bin"
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run tests/firmware/arduino/build.sh first");
        return;
    };
    let mut chip = Esp32::new(&Image::parse(&data).unwrap()).unwrap();
    // U0RXD idles high, as the board's USB-UART bridge drives it.
    chip.set_input(3, Some(true));
    let mut events = Vec::new();
    let mut t = 0.0;
    while t < 0.8 {
        t += 1e-3;
        chip.run_until(t);
        events.extend(chip.take_events());
        assert_eq!(chip.halted(), None);
        if (t - 0.5).abs() < 1e-4 {
            chip.send_serial(b"x");
        }
    }
    let log = chip.serial_log();
    let out: String = log.iter().map(|&(_, b)| char::from(b)).collect();
    assert!(
        out.starts_with("hello from arduino\r\ntick 0\r\ntick 1\r\n"),
        "{out}"
    );
    assert!(out.contains("got x\r\n"), "{out}");

    // 115200 baud: back-to-back 10-bit frames of 86.8 µs within a line.
    let gap = (log[15].0 - log[5].0) / 10.0;
    assert!((gap - 10.0 / 115_200.0).abs() < 1e-6, "{gap}");

    // The LED (GPIO2) is low and high for 100 ms each (delay() runs on the
    // 1 kHz FreeRTOS tick: within 1 ms).
    let at = |d| {
        events
            .iter()
            .filter(|e| e.pin == 2 && e.drive == d)
            .map(|e| e.time)
            .collect::<Vec<_>>()
    };
    // pinMode() enables the output low just before the first HIGH.
    let high = at(Drive::High);
    let low: Vec<f64> = at(Drive::Low)
        .into_iter()
        .filter(|&l| l > high[0])
        .collect();
    assert!(low.len() >= 3, "{low:?}");
    for (h, l) in high.iter().zip(&low) {
        assert!((l - h - 0.1).abs() < 1e-3, "high for {}", l - h);
    }
    for (l, h) in low.iter().zip(high.iter().filter(|&&h| h > low[0])) {
        assert!((h - l - 0.1).abs() < 1e-3, "low for {}", h - l);
    }
}
