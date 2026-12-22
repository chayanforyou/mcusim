//! The example sketches of the Arduino core Arduino-STC8 on the bare chip.
//! `firmware/arduino.sh` builds them into `target/arduino/stc8`; a test
//! skips itself when its sketch is missing.

use stc8::{parse_hex, Drive, Stc8};

const P33: usize = 3;
const P54: usize = 4;
const P55: usize = 5;

/// The sketch after `seconds` at the core's default 11.0592 MHz.
fn run(name: &str, seconds: f64) -> Option<Stc8> {
    let path = format!(
        "{}/../../target/arduino/stc8/{name}.ino.hex",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(hex) = std::fs::read_to_string(path) else {
        eprintln!("skipped {name}: run crates/stc8/tests/firmware/arduino.sh first");
        return None;
    };
    let mut chip = Stc8::new(parse_hex(&hex).unwrap(), 11.0592e6).unwrap();
    chip.run_until(seconds);
    assert_eq!(chip.halted(), None, "{name}");
    Some(chip)
}

fn text(chip: &Stc8) -> String {
    let sent = chip.serial_log().iter().map(|&(_, b)| b).collect();
    String::from_utf8(sent).unwrap()
}

#[test]
fn every_sketch_keeps_running() {
    for name in ["ADC", "Button", "EEPROM_SaveState", "Millis_Micros", "PWM"] {
        run(name, 0.3);
    }
}

#[test]
fn eeprom_reads_back_what_it_wrote() {
    if let Some(chip) = run("EEPROM", 0.1) {
        assert_eq!(
            text(&chip),
            "Byte 0: 42\r\nByte 1: 100\r\nString: Hello STC8!\r\n"
        );
        assert_eq!(chip.eeprom()[..2], [42, 100]);
    }
}

#[test]
fn timer_interrupts_every_half_second() {
    if let Some(chip) = run("Timer", 1.7) {
        assert!(text(&chip).ends_with("Timer Tick #1\r\nTimer Tick #2\r\nTimer Tick #3\r\n"));
    }
}

#[test]
fn pwm_and_timer_work_together() {
    let Some(mut chip) = run("PWM_Timer", 1.2) else {
        return;
    };
    let events = chip.take_events();
    let edges = |pin: usize, from: f64| -> Vec<(f64, bool)> {
        let on = events.iter().filter(|e| e.pin == pin && e.time > from);
        on.map(|e| (e.time, e.drive != Drive::Low)).collect()
    };
    // analogWrite 64 and 192 of 256, at 11.0592 MHz / 256.
    for (pin, duty) in [(P33, 0.25), (P54, 0.75)] {
        let e = edges(pin, 1.0);
        let k = e.iter().position(|e| e.1).unwrap();
        let period = e[k + 2].0 - e[k].0;
        assert!((period * 43.2e3 - 1.0).abs() < 1e-6, "{period}");
        let high = (e[k + 1].0 - e[k].0) / period;
        assert!((high - duty).abs() < 0.005, "{high}");
    }
    let led = edges(P55, 1e-3);
    assert!((led[1].0 - led[0].0 - 0.5).abs() < 1e-3, "{led:?}");
}
