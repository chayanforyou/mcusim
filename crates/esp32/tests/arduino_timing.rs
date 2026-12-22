//! A real Arduino-ESP32 sketch (`tests/firmware/arduino/timing`, built by
//! `arduino/build.sh timing`; skipped when missing) reads `micros()` /
//! `millis()` (esp_timer on TIMG0's LACT) and times `delay()` (the FreeRTOS
//! tick: CCOMPARE0 at 1 kHz), `delayMicroseconds()` and a busy loop, before
//! and right after Serial output, with GPIO2 high around each span; then
//! GPIO4 toggles every 10 ms of `millis()`. The test compares the
//! program's own readings with simulated time from the pins.
//!
//! Tolerances: the LACT and the CPU run on the same simulated clock, so
//! there is no drift; what is allowed for is a reading's truncation to
//! whole µs and the few µs of `digitalWrite` / `micros` calls between a
//! pin edge and the reading.

use esp32::{Drive, Esp32, Image};

const TICK: f64 = 1e-3;

#[test]
fn arduino_timing() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/arduino-esp32/timing.ino.merged.bin"
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run tests/firmware/arduino/build.sh timing first");
        return;
    };
    let mut chip = Esp32::new(&Image::parse(&data).unwrap()).unwrap();
    chip.set_input(3, Some(true));
    let mut events = Vec::new();
    while chip.time() < 0.15 {
        chip.run_until(chip.time() + 1e-3);
        assert_eq!(chip.halted(), None);
        events.extend(chip.take_events());
    }
    let out: String = chip.serial_log().iter().map(|e| char::from(e.1)).collect();
    let nums = |tag: &str| -> Vec<f64> {
        let line = out.lines().find(|l| l.starts_with(tag)).expect(&out);
        line.split_whitespace()
            .skip(1)
            .map(|w| w.parse().unwrap())
            .collect()
    };
    // (rise, fall) of GPIO2's high pulses, and GPIO4's edges.
    let (mut pulses, mut rise) = (Vec::new(), None);
    for e in events.iter().filter(|e| e.pin == 2) {
        match (e.drive, rise) {
            (Drive::High, None) => rise = Some(e.time),
            (Drive::Low, Some(r)) => {
                pulses.push((r, e.time));
                rise = None;
            }
            _ => {}
        }
    }
    assert_eq!(pulses.len(), 19, "{pulses:?}");
    // pinMode() first enables GPIO4's output low; the first `loop` sets
    // it high at once.
    let edges: Vec<f64> = events
        .iter()
        .filter(|e| e.pin == 4 && matches!(e.drive, Drive::High | Drive::Low))
        .skip(2)
        .map(|e| e.time)
        .collect();

    // micros() counts from esp_timer's start during ESP-IDF's startup
    // (simulated time 0 is the app's entry): `t0`, within the bounds the
    // first pulse gives. millis() is micros() / 1000.
    let now = nums("now");
    let (r, f) = pulses[0];
    let (t0_min, t0_max) = (r - (now[0] + 1.0) * 1e-6, f - now[0] * 1e-6);
    assert!(
        t0_min > 0.0 && t0_max < 20e-3,
        "esp_timer from {t0_min} to {t0_max}"
    );
    assert_eq!(now[1], (now[0] / 1000.0).floor());

    for (round, spans) in [nums("span0"), nums("span1")].iter().enumerate() {
        let p = &pulses[1 + 9 * round..10 + 9 * round];
        let width: Vec<f64> = p.iter().map(|(r, f)| f - r).collect();
        // The program's micros() differences match simulated time.
        for (w, us) in width.iter().zip(spans) {
            assert!(
                (w * 1e6 - us).abs() <= 3.0,
                "round {round}: {width:?} {spans:?}"
            );
        }
        // vTaskDelay(n) wakes at the n-th tick after the call: after more
        // than n - 1 and at most n tick periods (plus the switch back).
        for (k, n) in [
            (0, 1.0),
            (1, 10.0),
            (4, 1.0),
            (5, 1.0),
            (6, 1.0),
            (7, 1.0),
            (8, 1.0),
        ] {
            let w = width[k];
            assert!(
                w > (n - 1.0) * TICK && w < n * TICK + 20e-6,
                "round {round}: {width:?}"
            );
        }
        assert!(width[2] >= 100e-6 && width[2] < 103e-6, "{width:?}");
        // Back-to-back delay(1)s end a tick apart.
        for w in p[4..].windows(2) {
            assert!(
                (w[1].1 - w[0].1 - TICK).abs() < 2e-6,
                "round {round}: {p:?}"
            );
        }
    }
    // Every delay ends on the same tick grid, right after Serial output too.
    let grid = pulses[1].1;
    for k in [1, 2, 5, 6, 7, 8, 9, 10, 11, 14, 15, 16, 17, 18] {
        let d = (pulses[k].1 - grid) / TICK;
        assert!((d - d.round()).abs() < 2e-3, "pulse {k}: {pulses:?}");
    }

    // GPIO4 toggles every 10 ms of millis(), just after the millisecond
    // turns over in simulated time, without drift over 100 ms.
    assert!(edges.len() >= 9, "{edges:?}");
    for w in edges.windows(2) {
        assert!((w[1] - w[0] - 10e-3).abs() < 5e-6, "{edges:?}");
    }
    for &t in &edges {
        // With `t0_min`, the most esp_timer can read at `t`.
        let ms = (t - t0_min) * 1e3;
        assert!(ms - ms.floor() < 0.02, "edge at {t}: {ms} ms of esp_timer");
    }
}
