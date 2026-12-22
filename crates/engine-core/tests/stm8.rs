//! The STM8S003F3P6 in a mixed-signal run, with the test programs of the
//! `stm8` crate (`crates/stm8/tests/firmware`).

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, Netlist};

#[allow(dead_code)]
mod common;

use common::{chip, dc, r};

fn stm8(program: &str, nets: &[(&str, &str)]) -> ElementSpec {
    let dir = env!("CARGO_MANIFEST_DIR");
    let path = format!("{dir}/../stm8/tests/firmware/{program}.hex");
    chip("STM8S003F3P6", std::fs::read_to_string(path).unwrap(), nets)
}

/// Run to `tstop`; the serial output and the rising edges of `net`.
fn run(elements: Vec<ElementSpec>, tstop: f64, net: &str) -> (String, Vec<f64>) {
    let p = TranParams {
        tstop,
        tstep: 1e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements }, &p).unwrap();
    let k = (m.circuit().node_names.iter())
        .position(|n| n == net)
        .unwrap();
    let (mut rises, mut last) = (vec![], 0.0);
    m.advance(tstop, usize::MAX, &[], |t, x, _| {
        if x[k] > 2.5 && last <= 2.5 {
            rises.push(t);
        }
        last = x[k];
        true
    })
    .unwrap();
    let out = m.serial_output().into_iter().flat_map(|(_, b)| b);
    (out.map(char::from).collect(), rises)
}

#[test]
fn runs_its_peripherals_in_a_circuit() {
    let part = stm8(
        "chip",
        &[
            ("PD2", "ain"),
            ("PD4", "pwm"),
            // SPI looped back.
            ("PC6", "loop"),
            ("PC7", "loop"),
        ],
    );
    let el = vec![
        part,
        dc("V1", "vdd", 5.0),
        // 1.25 V on PD2 from a divider of 7.5 kΩ.
        r("R1", "vdd", "ain", 30e3),
        r("R2", "ain", "0", 10e3),
        r("RL", "pwm", "0", 10e3),
        r("RS", "loop", "0", 100e3),
    ];
    let (out, rises) = run(el, 12e-3, "pwm");
    assert!(out.starts_with("math 103\nspi 165\nadc 25"), "{out:?}");
    assert!(out.ends_with("eeprom 77 locked 0\n"), "{out:?}");
    assert!(rises.len() >= 10);
    let period = rises[5] - rises[4];
    assert!((period - 1e-3).abs() < 0.1e-6, "{period}");
}

/// The true open-drain pins of the I²C against a DS1307, with pull-ups.
#[test]
fn talks_to_a_clock_over_i2c() {
    let mut rtc = chip("ds1307", String::new(), &[("SCL", "scl"), ("SDA", "sda")]);
    if let ElementSpec::Logic { id, .. } = &mut rtc {
        *id = "U2".into();
    }
    let el = vec![
        stm8("bus", &[("PB4", "scl"), ("PB5", "sda")]),
        rtc,
        dc("V1", "vdd", 5.0),
        r("R1", "vdd", "scl", 4.7e3),
        r("R2", "vdd", "sda", 4.7e3),
    ];
    let (out, rises) = run(el, 5e-3, "scl");
    // The clock starts at 22:13:20 (its default START); 0x50 is nobody.
    assert_eq!(out, "201322-\n");
    let period = rises[4] - rises[3];
    assert!((period - 10e-6).abs() < 0.2e-6, "{period}");
}
