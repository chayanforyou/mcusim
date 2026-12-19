//! A real Arduino-ESP32 sketch (`tests/firmware/arduino/adc`, built by
//! `arduino/build.sh adc`; skipped when missing) reads the SAR ADCs through
//! ESP-IDF's `adc_oneshot` driver and its line-fitting calibration
//! (`analogRead`, `analogReadMilliVolts`, `analogSetPinAttenuation`,
//! `analogReadResolution`) and steps DAC1 (`dacWrite(25, …)`) with GPIO25
//! wired back to GPIO32. The run stops at each conversion and the test
//! gives the voltages of that instant.

use esp32::{Drive, Esp32, Image};

const VDD: f64 = 3.3;

#[test]
fn arduino_adc_and_dac() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/arduino-esp32/adc.ino.merged.bin"
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run tests/firmware/arduino/build.sh adc first");
        return;
    };
    let mut chip = Esp32::new(&Image::parse(&data).unwrap()).unwrap();
    chip.set_input(3, Some(true));
    chip.stop_on_sample = true;
    let text = |c: &Esp32| -> String { c.serial_log().iter().map(|e| char::from(e.1)).collect() };
    // Conversions: 7 for the lines up to "10bit", 2 per "dac" line, then
    // 2 per reading in `loop`.
    const SETUP: usize = 17;
    let (mut events, mut samples) = (Vec::new(), 0);
    while text(&chip).matches('\n').count() < 15 && chip.time() < 1.0 {
        chip.run_until(chip.time() + 1e-3);
        assert_eq!(chip.halted(), None);
        events.extend(chip.take_events());
        if chip.take_sample_stop() {
            // GPIO34 at 1.0 V in `setup`, then 0.5, 1.5, 2.5 and 3.0 V;
            // GPIO4 at 2.0 V; GPIO32 at DAC1's level, unloaded.
            let a1 = match samples {
                k if k < SETUP => 1.0,
                k => [0.5, 1.5, 2.5, 3.0][((k - SETUP) / 2).min(3)],
            };
            chip.set_analog(34, a1);
            chip.set_analog(4, 2.0);
            let back = match chip.drives()[25] {
                Drive::Analog(n) => VDD * f64::from(n) / 65536.0,
                _ => 0.0,
            };
            chip.set_analog(32, back);
            samples += 1;
        }
    }
    assert_eq!(samples, SETUP + 8);
    // Codes are those of the calibration (Vref 1100 mV), so the millivolts
    // are the inputs: 0 V reads code 0 and the 142 mV offset (the dead
    // band), and 3.29 V saturates at 4095 = 3134 mV (11 dB).
    assert_eq!(
        text(&chip),
        "start\r\n\
         a1 1065 1000\n\
         a2 2317 2000\n\
         0db 3929\n\
         10bit 266 579\n\
         dac 0 0 142\n\
         dac 64 848 825\n\
         dac 128 1872 1650\n\
         dac 200 3051 2578\n\
         dac 255 4095 3134\n\
         loop\r\n\
         a1 444 500\n\
         a1 1686 1500\n\
         a1 2940 2500\n\
         a1 3789 3000\n"
    );
    // DAC1 drives GPIO25 to VDD · code / 256 at each `dacWrite`.
    let dac: Vec<Drive> = events
        .iter()
        .filter(|e| e.pin == 25)
        .map(|e| e.drive)
        .collect();
    let want: Vec<Drive> = [0u16, 64, 128, 200, 255]
        .map(|c| Drive::Analog(c << 8))
        .into();
    assert_eq!(dac, want);
}
