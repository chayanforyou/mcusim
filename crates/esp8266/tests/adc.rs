//! analogRead(A0): the SDK's `system_adc_read` on the SAR ADC model. Runs
//! the sketch `tests/firmware/arduino/adc` (skipped when not built), which
//! prints a reading every 10 ms.

mod common;

use common::{sketch, text};
use esp8266::A0;

#[test]
fn arduino_analog_read_follows_the_tout_voltage() {
    let Some(mut chip) = sketch("adc") else {
        return;
    };
    common::run_until_text(&mut chip, "adc ", 1.0, 1e-3);
    for (volts, want) in [(0.0, 0), (0.25, 256), (0.5, 512), (1.0, 1023), (1.5, 1024)] {
        chip.set_analog(A0, volts);
        chip.forget_serial(chip.time());
        let t = chip.time();
        let lines = |s: &str| -> Vec<i32> {
            s.split_inclusive('\n')
                .filter_map(|l| l.strip_prefix("adc ")?.strip_suffix('\n')?.parse().ok())
                .collect()
        };
        while chip.time() < t + 0.1 && lines(&text(&chip)).len() < 2 {
            chip.run_until(chip.time() + 1e-3);
            assert_eq!(chip.halted(), None);
        }
        let out = text(&chip);
        // The second reading is wholly after the change.
        let got = lines(&out)[1];
        eprintln!("{volts} V: {got}");
        // Within one code of 1023 per volt (the SDK's integer maths).
        assert!((got - want).abs() <= 1, "{volts} V: {out:?}");
    }
}
