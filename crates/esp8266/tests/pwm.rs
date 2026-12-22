//! analogWrite: the Arduino core's software PWM, timed by the FRC1 NMI and
//! CCOUNT. Runs the sketch `tests/firmware/arduino/pwm` (skipped when not
//! built): 1 kHz with 25 % on GPIO5 and 75 % on GPIO4, then 2 kHz with
//! 50 % / 10 % (range 1023).

mod common;

use common::{sketch, text};
use esp8266::{Drive, PinEvent};

/// Mean period (s) and duty of `pin` over whole cycles in `from..to`.
fn measure(events: &[PinEvent], pin: usize, from: f64, to: f64) -> (f64, f64) {
    let ev: Vec<(f64, bool)> = events
        .iter()
        .filter(|e| e.pin == pin && (from..to).contains(&e.time))
        .map(|e| (e.time, e.drive == Drive::High))
        .collect();
    let rises: Vec<usize> = (1..ev.len()).filter(|&k| ev[k].1 && !ev[k - 1].1).collect();
    let (a, b) = (rises[0], *rises.last().unwrap());
    let n = (rises.len() - 1) as f64;
    let span = ev[b].0 - ev[a].0;
    let high: f64 = (a..b)
        .filter(|&k| ev[k].1)
        .map(|k| ev[k + 1].0 - ev[k].0)
        .sum();
    (span / n, high / span)
}

#[test]
fn arduino_analog_write_makes_pwm() {
    let Some(mut chip) = sketch("pwm") else {
        return;
    };
    let mut events = Vec::new();
    let mut start = None;
    while chip.time() < 1.0 {
        chip.run_until(chip.time() + 1e-3);
        assert_eq!(chip.halted(), None);
        events.extend(chip.take_events());
        if start.is_none() && text(&chip).contains("pwm 1000") {
            start = Some(chip.time());
        }
        if start.is_some_and(|s| chip.time() > s + 0.1) {
            break;
        }
    }
    let out = text(&chip);
    assert!(
        out.contains("pwm 1000 256 767\r\npwm 2000 512 102\r\n"),
        "{out:?}"
    );
    // The change comes 50 ms after the first line; skip 5 ms after each.
    let s = start.unwrap();
    for (pin, from, to, period, duty) in [
        (5, s + 0.005, s + 0.045, 1e-3, 256.0 / 1023.0),
        (4, s + 0.005, s + 0.045, 1e-3, 767.0 / 1023.0),
        (5, s + 0.06, s + 0.1, 0.5e-3, 512.0 / 1023.0),
        (4, s + 0.06, s + 0.1, 0.5e-3, 102.0 / 1023.0),
    ] {
        let (p, d) = measure(&events, pin, from, to);
        eprintln!(
            "GPIO{pin}: period {:.2} µs, duty {:.2} % (want {:.2} %)",
            p * 1e6,
            d * 100.0,
            duty * 100.0
        );
        assert!((p / period - 1.0).abs() < 0.02, "GPIO{pin} period {p}");
        assert!((d - duty).abs() < 0.02, "GPIO{pin} duty {d}");
    }
}
