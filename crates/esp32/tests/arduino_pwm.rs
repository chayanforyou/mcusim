//! A real Arduino-ESP32 sketch (`tests/firmware/arduino/pwm`, built by
//! `arduino/build.sh pwm`; skipped when missing) drives the LED PWM
//! controller through ESP-IDF's ledc driver: `ledcAttach` (high-speed
//! channels 0 and 1 on GPIO16 / GPIO17), `analogWrite` (channel 2, GPIO18),
//! `ledcAttachChannel` (low-speed channel 0, GPIO19), then `ledcWrite`,
//! `ledcChangeFrequency`, `ledcWriteTone`, duty 0 and full scale, and a
//! hardware `ledcFade`. Each step prints a line first; the pins are
//! measured between them.

use esp32::{Drive, Esp32, Image, PinEvent};

const A: usize = 16;
const B: usize = 17;
const C: usize = 18;
const L: usize = 19;

/// (time, high) of `pin`'s changes in `from..to`.
fn edges(events: &[PinEvent], pin: usize, from: f64, to: f64) -> Vec<(f64, bool)> {
    events
        .iter()
        .filter(|e| e.pin == pin && (from..to).contains(&e.time))
        .map(|e| (e.time, e.drive == Drive::High))
        .collect()
}

/// Mean period (s) and duty of `pin` over the whole cycles in `from..to`.
fn measure(events: &[PinEvent], pin: usize, from: f64, to: f64) -> (f64, f64) {
    let ev = edges(events, pin, from, to);
    let rises: Vec<usize> = (1..ev.len()).filter(|&k| ev[k].1 && !ev[k - 1].1).collect();
    let (a, b) = (rises[0], *rises.last().unwrap());
    let span = ev[b].0 - ev[a].0;
    let high: f64 = (a..b)
        .filter(|&k| ev[k].1)
        .map(|k| ev[k + 1].0 - ev[k].0)
        .sum();
    (span / (rises.len() - 1) as f64, high / span)
}

#[test]
fn arduino_ledc_pwm_tone_and_fade() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/arduino-esp32/pwm.ino.merged.bin"
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run tests/firmware/arduino/build.sh pwm first");
        return;
    };
    let mut chip = Esp32::new(&Image::parse(&data).unwrap()).unwrap();
    chip.set_input(3, Some(true));
    let mut events = Vec::new();
    let text = |c: &Esp32| -> String { c.serial_log().iter().map(|e| char::from(e.1)).collect() };
    let done = |s: String| s.contains("done") && s.ends_with('\n');
    while !done(text(&chip)) && chip.time() < 1.0 {
        chip.run_until(chip.time() + 1e-3);
        assert_eq!(chip.halted(), None);
        events.extend(chip.take_events());
    }
    let out = text(&chip);
    assert_eq!(
        out,
        "start\r\nduty\r\nfreq\r\ngot 2500 440\nlevels\r\nfade\r\ndone 4096\n"
    );
    // When each line started.
    let log = chip.serial_log();
    let at = |word: &str| {
        let k = out.find(word).unwrap();
        log[k].0
    };
    let [start, duty, freq, got, levels, fade] =
        ["start", "duty", "freq", "got", "levels", "fade"].map(at);
    // A step waits for the last duty change to end, and its own takes
    // effect at an overflow: skip 5 ms after each line.
    let m = 5e-3;
    for (pin, from, to, period, want) in [
        (A, start + m, duty, 1e-3, 0.25),
        (B, start + m, duty, 0.2e-3, 0.75),
        (C, start + m, duty, 1e-3, 0.5),
        (L, start + m, duty, 0.5e-3, 0.25),
        (A, duty + m, freq, 1e-3, 0.75),
        (B, duty + m, freq, 0.2e-3, 0.75),
        (C, duty + m, freq, 1e-3, 0.125),
        (L, duty + m, freq, 0.5e-3, 0.75),
        (B, got + m, levels, 0.4e-3, 0.75),
        // 440 Hz: the driver picks REF_TICK (1 MHz) / (568 / 256) at 10
        // bits, 440.14 Hz.
        (C, got + m, levels, 568.0 * 4.0 * 1e-6, 0.5),
    ] {
        let (p, d) = measure(&events, pin, from, to);
        eprintln!(
            "GPIO{pin}: period {:.4} µs (want {:.4}), duty {:.4} % (want {:.2} %)",
            p * 1e6,
            period * 1e6,
            d * 100.0,
            want * 100.0
        );
        assert!((p / period - 1.0).abs() < 2e-5, "GPIO{pin} period {p}");
        assert!((d - want).abs() < 1e-4, "GPIO{pin} duty {d}");
    }
    // Duty 0 and full scale: steady levels, no edges.
    for (pin, drive) in [(A, Drive::Low), (B, Drive::High)] {
        assert_eq!(edges(&events, pin, levels + m, fade), []);
        let last = events
            .iter()
            .rfind(|e| e.pin == pin && e.time < fade)
            .unwrap();
        assert_eq!(last.drive, drive, "GPIO{pin}");
    }
    // The fade: 0 to 4096 (100 %) in 100 ms, in hardware steps; the duty
    // rises through the windows and ends high.
    let duties: Vec<f64> = (0..9)
        .map(|k| {
            let t = fade + 5e-3 + 10e-3 * f64::from(k);
            measure(&events, L, t, t + 10e-3).1
        })
        .collect();
    eprintln!("fade duties {duties:.3?}");
    assert!(duties.windows(2).all(|w| w[1] > w[0]), "{duties:?}");
    for (k, d) in duties.iter().enumerate() {
        let want = (10.0 + 10.0 * k as f64) / 100.0;
        assert!((d - want).abs() < 0.05, "fade window {k}: {d}");
    }
    let tail = edges(&events, L, fade + 0.11, fade + 0.15);
    assert_eq!(tail, []);
    assert_eq!(chip.drives()[L], Drive::High);
}
