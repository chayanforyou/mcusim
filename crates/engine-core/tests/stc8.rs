//! The STC8G1K08A in a mixed-signal run, with the test programs of the
//! `stc8` crate (`crates/stc8/tests/firmware`) and the example sketches of
//! the Arduino core Arduino-STC8 (built by `firmware/arduino.sh` there; the
//! tests that use one skip themselves when it is missing).

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::netlist::PowerPins;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

#[allow(dead_code)]
mod common;

use common::{chip, dc, r};

const PART: &str = "STC8G1K08A";

fn read(path: &str) -> Option<String> {
    std::fs::read_to_string(format!("{}/../../{path}", env!("CARGO_MANIFEST_DIR"))).ok()
}

/// The part with a test program, which are written for 24 MHz.
fn stc8(program: &str, nets: &[(&str, &str)]) -> ElementSpec {
    let hex = read(&format!("crates/stc8/tests/firmware/{program}.hex")).unwrap();
    with_clock(chip(PART, hex, nets), 24e6)
}

fn with_clock(mut c: ElementSpec, hz: f64) -> ElementSpec {
    if let ElementSpec::Logic { model, .. } = &mut c {
        model.insert("FOSC".into(), hz);
    }
    c
}

/// Arduino sketch `name` at the core's default 11.0592 MHz.
fn sketch(name: &str, nets: &[(&str, &str)]) -> Option<ElementSpec> {
    let Some(hex) = read(&format!("target/arduino/stc8/{name}.ino.hex")) else {
        eprintln!("skipped: run crates/stc8/tests/firmware/arduino.sh first");
        return None;
    };
    Some(chip(PART, hex, nets))
}

fn mixed(elements: Vec<ElementSpec>, tstop: f64, tstep: f64) -> Mixed {
    let p = TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    Mixed::new(&Netlist { elements }, &p).unwrap()
}

/// Run to `tstop`; the voltage of `net` over time.
fn watch(m: &mut Mixed, tstop: f64, net: &str) -> Vec<(f64, f64)> {
    let k = m
        .circuit()
        .node_names
        .iter()
        .position(|n| n == net)
        .unwrap();
    let mut w = Vec::new();
    m.advance(tstop, usize::MAX, &[], |t, x, _| {
        w.push((t, x[k]));
        true
    })
    .unwrap();
    w
}

fn serial(m: &mut Mixed) -> Vec<u8> {
    m.serial_output().into_iter().flat_map(|(_, b)| b).collect()
}

/// Time-weighted mean of a waveform after `from`.
fn mean(w: &[(f64, f64)], from: f64) -> f64 {
    let w: Vec<_> = w.iter().filter(|p| p.0 >= from).collect();
    let area: f64 = w
        .windows(2)
        .map(|p| (p[1].0 - p[0].0) * (p[0].1 + p[1].1) / 2.0)
        .sum();
    area / (w[w.len() - 1].0 - w[0].0)
}

fn pulse(id: &str, net: &str, v1: f64, v2: f64, delay: f64, width: f64) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: net.into(),
        neg: "0".into(),
        volts: Source::Wave(Waveform::Pulse {
            v1,
            v2,
            delay,
            rise: 1e-6,
            fall: 1e-6,
            width,
            period: 1e3,
        }),
    }
}

#[test]
fn pwm_drives_a_load() {
    let el = vec![stc8("pca", &[("P3.2", "pwm")]), r("RL", "pwm", "0", 1e3)];
    let w = watch(&mut mixed(el, 1e-3, 1e-6), 1e-3, "pwm");
    // A quarter of 5 V, behind 22 Ω.
    let want = 5.0 / 4.0 * 1000.0 / 1022.0;
    assert!(
        (mean(&w, 0.1e-3) - want).abs() < 0.02,
        "{}",
        mean(&w, 0.1e-3)
    );
}

#[test]
fn a_released_pin_is_only_pulled_up() {
    // P3.3 toggles in pca.hex as push-pull; P3.0 keeps its reset state,
    // quasi-bidirectional: 18.5 kΩ to 5 V.
    let el = vec![stc8("pca", &[("P3.0", "a")]), r("RL", "a", "0", 18.5e3)];
    let w = watch(&mut mixed(el, 100e-6, 1e-6), 100e-6, "a");
    assert!((w.last().unwrap().1 - 2.5).abs() < 0.01, "{:?}", w.last());
}

/// Intel HEX of `code` at address 0, one record.
fn hex(code: &[u8]) -> String {
    let mut record = vec![code.len() as u8, 0, 0, 0];
    record.extend(code);
    let sum = record
        .iter()
        .fold(0u8, |a, &b| a.wrapping_add(b))
        .wrapping_neg();
    let bytes: String = record.iter().map(|b| format!("{b:02X}")).collect();
    format!(":{bytes}{sum:02X}\n:00000001FF\n")
}

#[test]
fn the_port_pull_up_is_4k2_at_5_v() {
    // P3M1 = FEh (P3.1 an input); P3PU = 02h through the extended
    // registers; SJMP $.
    let code = [
        0x75, 0xB1, 0xFE, 0x43, 0xBA, 0x80, 0x90, 0xFE, 0x13, 0x74, 0x02, 0xF0, 0x80, 0xFE,
    ];
    let el = vec![
        with_clock(chip(PART, hex(&code), &[("P3.1", "a")]), 24e6),
        r("RL", "a", "0", 4.2e3),
    ];
    let w = watch(&mut mixed(el, 20e-6, 1e-6), 20e-6, "a");
    // Manual of 2025-03-04, Appendix E: 4.1 / 4.2 / 4.4 kΩ at 5 V.
    assert!((w.last().unwrap().1 - 2.5).abs() < 0.01, "{:?}", w.last());
}

#[test]
fn adc_reads_a_divider() {
    let el = vec![
        stc8("adc", &[("P3.2", "in")]),
        dc("V1", "vdd", 5.0),
        r("R1", "vdd", "in", 33e3),
        r("R2", "in", "0", 17e3),
    ];
    let mut m = mixed(el, 2e-3, 1e-6);
    watch(&mut m, 2e-3, "in");
    // 1.7 V of 5 V: 348 = 15Ch, right then left aligned; 1.19 V: F3h.
    assert_eq!(serial(&mut m), [0x01, 0x5C, 0x57, 0x00, 0x00, 0xF3]);
}

#[test]
fn a_low_supply_holds_the_chip() {
    let runs = |vdd: f64| {
        let mut c = stc8("pca", &[("P3.2", "out")]);
        if let ElementSpec::Logic { power, .. } = &mut c {
            *power = PowerPins {
                vdd: Some("vdd".into()),
                vss: Some("0".into()),
                ..Default::default()
            };
        }
        let el = vec![c, dc("V1", "vdd", vdd), r("RL", "out", "0", 10e3)];
        let w = watch(&mut mixed(el, 100e-6, 1e-6), 100e-6, "out");
        w.iter().any(|p| p.1 > vdd / 2.0)
    };
    assert!(!runs(1.6));
    assert!(runs(1.9));
    assert!(runs(3.3));
}

#[test]
fn arduino_serial_echoes_and_reads_a_button() {
    let Some(c) = sketch("Serial", &[("P3.2", "btn"), ("P5.5", "led")]) else {
        return;
    };
    let el = vec![
        c,
        pulse("VB", "btn", 5.0, 0.0, 0.2, 1.0),
        r("RL", "led", "0", 1e3),
    ];
    let mut m = mixed(el, 0.6, 1e-3);
    let w = watch(&mut m, 0.6, "led");
    assert_eq!(
        String::from_utf8(serial(&mut m)).unwrap(),
        "STC8G1K08A Serial Test\r\nTemperature: 25C\r\nTemperature: 25C\r\nButton pressed!\r\n"
    );
    assert!(w[0].1 < 0.5 && w.last().unwrap().1 > 4.5);
}

#[test]
fn arduino_analog_in_sets_pwm_out() {
    let Some(c) = sketch("ADC_PWM", &[("P5.4", "pot"), ("P3.3", "out")]) else {
        return;
    };
    let el = vec![c, dc("V1", "pot", 1.25), r("RL", "out", "0", 1e3)];
    let mut m = mixed(el, 20e-3, 1e-5);
    let w = watch(&mut m, 20e-3, "out");
    let text = String::from_utf8(serial(&mut m)).unwrap();
    // 1.25 / 5 · 1024 = 256; 256 · 255 / 1023 = 63.
    assert!(text.starts_with("sensor = 256\t output = 63\r\n"), "{text}");
    let duty = mean(&w, 10e-3) / (5.0 * 1000.0 / 1022.0);
    assert!((duty - 63.0 / 256.0).abs() < 0.01, "{duty}");
}

#[test]
fn arduino_interrupts_and_time_work() {
    let Some(c) = sketch("Interrupt", &[("P3.2", "btn")]) else {
        return;
    };
    let mut m = mixed(
        vec![c, pulse("VB", "btn", 5.0, 0.0, 50e-3, 1e-3)],
        0.3,
        1e-3,
    );
    watch(&mut m, 0.3, "btn");
    assert_eq!(serial(&mut m), b"Interrupt Test\r\nButton pressed!\r\n");
    let Some(c) = sketch("Blink", &[("P5.5", "led")]) else {
        return;
    };
    let mut m = mixed(vec![c, r("RL", "led", "0", 1e3)], 2.5, 1e-2);
    let w = watch(&mut m, 2.5, "led");
    let cross: Vec<f64> = w
        .windows(2)
        .filter(|p| (p[0].1 > 2.5) != (p[1].1 > 2.5))
        .map(|p| p[1].0)
        .collect();
    let half = cross[cross.len() - 1] - cross[cross.len() - 2];
    assert!((half - 1.0).abs() < 2e-3, "{cross:?}");
}
