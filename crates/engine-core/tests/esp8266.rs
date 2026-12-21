//! The ESP8266 in a mixed-signal run, with the chip test program of the
//! `esp8266` crate (`crates/esp8266/tests/firmware/chip.c`, as the Arduino
//! `.bin` in base64) and real Arduino sketches
//! (`crates/esp8266/tests/firmware/arduino`, built by its `build.sh`; the
//! tests that use one skip themselves when it is missing).

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

mod common;
#[path = "common/uart.rs"]
mod uart;

use common::{base64, chip, dc, r};
use uart::uart;

fn firmware(name: &str) -> String {
    common::firmware(&format!("esp8266/tests/firmware/{name}"))
}

/// Sketch `name` as base64 firmware, or `None` when it has not been built.
fn sketch(name: &str) -> Option<String> {
    let path = format!(
        "{}/../../target/arduino/{name}.ino.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run crates/esp8266/tests/firmware/arduino/build.sh {name} first");
        return None;
    };
    Some(format!("base64:{}", base64(&data)))
}

fn tran(tstop: f64, tstep: f64) -> TranParams {
    TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    }
}

/// Run to `tstop` and return the serial output.
fn serial(m: &mut Mixed, tstop: f64) -> String {
    m.advance(tstop, usize::MAX, &[], |_, _, _| true).unwrap();
    m.serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect()
}

#[test]
fn esp8266_runs_its_program_in_a_circuit() {
    let el = vec![
        chip(
            "ESP8266",
            firmware("chip.bin"),
            &[
                ("GPIO1", "tx"),
                ("GPIO2", "led"),
                ("GPIO4", "frc"),
                ("GPIO5", "btn"),
            ],
        ),
        dc("V1", "vdd", 3.3),
        // LED-like load on GPIO2, light loads elsewhere.
        r("RL", "led", "0", 1e3),
        r("RF", "frc", "0", 10e3),
        r("RT", "tx", "0", 100e3),
        // GPIO5 pulled low, then driven high at 61 ms.
        ElementSpec::VoltageSource {
            id: "VB".into(),
            pos: "btn".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Pulse {
                v1: 0.0,
                v2: 3.3,
                delay: 61e-3,
                rise: 1e-6,
                fall: 1e-6,
                width: 1.0,
                period: 2.0,
            }),
        },
    ];
    let p = TranParams {
        tstop: 70e-3,
        tstep: 1e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let node = |n: &str| m.circuit().node_names.iter().position(|x| x == n).unwrap();
    let (frc, led, tx) = (node("frc"), node("led"), node("tx"));
    let (mut tx_edges, mut tx_high) = (Vec::new(), false);
    let (mut edges, mut last) = (Vec::new(), false);
    let mut led_high = 0.0f64;
    m.advance(63e-3, usize::MAX, &[], |t, x, _| {
        let hi = x[frc] > 1.65;
        if hi != last {
            edges.push(t);
        }
        last = hi;
        led_high = led_high.max(x[led]);
        if (x[tx] > 1.65) != tx_high {
            tx_high = !tx_high;
            tx_edges.push(t);
        }
        true
    })
    .unwrap();
    // GPIO1 carries what the program printed, from the first bit on and across the change of the
    // CPU clock (the first edge is the line going idle high).
    let wire = uart(&tx_edges[1..], 1.0 / 115_200.0);
    assert!(
        wire.starts_with("boot 80\ndiv -14 -2 333333 4886718\n"),
        "{wire:?}"
    );
    assert!(
        wire.ends_with("frc1 4\ncpu 160\nready\ngpio 1\n"),
        "{wire:?}"
    );
    assert!(m.serial_input("U1", b"ok!"));
    m.advance(66e-3, usize::MAX, &[], |_, _, _| true).unwrap();
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    assert!(
        out.starts_with("boot 80\ndiv -14 -2 333333 4886718\n"),
        "{out:?}"
    );
    assert!(out.ends_with("cpu 160\nready\ngpio 1\nOK!"), "{out:?}");
    // FRC1 toggles GPIO4 every 500 µs, four times.
    assert_eq!(edges.len(), 4, "{edges:?}");
    for w in edges.windows(2) {
        assert!(
            (w[1] - w[0] - 500e-6).abs() < 0.5e-6,
            "period {}",
            w[1] - w[0]
        );
    }
    // 3.3 V through ~40 Ω into 1 kΩ.
    assert!(led_high > 3.1 && led_high < 3.3, "{led_high}");
}

/// A real Arduino sketch (`crates/esp8266/tests/firmware/arduino`, built
/// by its `build.sh`; skipped when missing) blinking an LED in a circuit.
#[test]
fn arduino_sketch_blinks_an_led() {
    let Some(fw) = sketch("blink") else {
        return;
    };
    let el = vec![
        chip("ESP8266", fw, &[("GPIO2", "led")]),
        dc("V1", "vdd", 3.3),
        // LED from 3.3 V to GPIO2 (active low), as on the NodeMCU.
        r("RL", "vdd", "led", 1e3),
    ];
    let mut m = Mixed::new(&Netlist { elements: el }, &tran(1.0, 1e-5)).unwrap();
    let led = m
        .circuit()
        .node_names
        .iter()
        .position(|x| x == "led")
        .unwrap();
    let (mut falls, mut last) = (Vec::new(), true);
    m.advance(1.0, usize::MAX, &[], |t, x, _| {
        let hi = x[led] > 1.65;
        if !hi && last {
            falls.push(t);
        }
        last = hi;
        true
    })
    .unwrap();
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    assert!(out.contains("hello from arduino\r\ntick 0\r\n"), "{out:?}");
    // GPIO2 goes low every 200 ms (+ the time to print a line).
    assert!(falls.len() >= 3, "{falls:?}");
    for w in falls.windows(2) {
        assert!((w[1] - w[0] - 0.2).abs() < 2e-3, "period {}", w[1] - w[0]);
    }
}

/// Wire (bit-banged I2C on GPIO4 / GPIO5) sets the engine's DS1307 and
/// reads the time back; 4.7 kΩ pull-ups to 3.3 V (sketch `rtc`).
#[test]
fn arduino_wire_sets_and_reads_a_ds1307() {
    let Some(fw) = sketch("rtc") else {
        return;
    };
    let el = vec![
        chip("ESP8266", fw, &[("GPIO4", "sda"), ("GPIO5", "scl")]),
        ElementSpec::Logic {
            id: "RTC".into(),
            chip: "ds1307".into(),
            pins: vec!["scl".into(), "sda".into(), String::new()],
            // Input thresholds of the 3.3 V bus (the DS1307's VIH is 2.2 V).
            model: [("VCC".to_owned(), 3.3)].into_iter().collect(),
            firmware: None,
            power: Default::default(),
            tolerant: None,
        },
        dc("V1", "vdd", 3.3),
        r("R1", "vdd", "sda", 4.7e3),
        r("R2", "vdd", "scl", 4.7e3),
    ];
    let mut m = Mixed::new(&Netlist { elements: el }, &tran(1.7, 1e-5)).unwrap();
    let out = serial(&mut m, 1.7);
    // Written at 12:34:56; the second restarts at the write.
    assert!(
        out.contains("set 0\n2025-11-18 12:34:56\n2025-11-18 12:34:56\n2025-11-18 12:34:57\n"),
        "{out:?}"
    );
}

/// The SPI library on HSPI shifts bytes into the engine's 74HC595 at
/// 4 MHz, latched by GPIO4 (sketch `shift595`): QA..QH show 0xA5, then 0x3C.
#[test]
fn arduino_spi_drives_a_74hc595() {
    let Some(fw) = sketch("shift595") else {
        return;
    };
    let q: Vec<String> = (0..8).map(|k| format!("q{k}")).collect();
    let mut pins = vec!["mosi", "sck", "vdd", "latch", "0"];
    pins.extend(q.iter().map(String::as_str));
    pins.push("");
    let el = vec![
        chip(
            "ESP8266",
            fw,
            &[("GPIO13", "mosi"), ("GPIO14", "sck"), ("GPIO4", "latch")],
        ),
        ElementSpec::Logic {
            id: "U2".into(),
            chip: "74hc595".into(),
            pins: pins.into_iter().map(String::from).collect(),
            model: [("VCC".to_owned(), 3.3)].into_iter().collect(),
            firmware: None,
            power: Default::default(),
            tolerant: None,
        },
        dc("V1", "vdd", 3.3),
    ];
    let mut m = Mixed::new(&Netlist { elements: el }, &tran(0.37, 1e-5)).unwrap();
    let nodes: Vec<usize> = q
        .iter()
        .map(|n| m.circuit().node_names.iter().position(|x| x == n).unwrap())
        .collect();
    let mut shown = vec![0u8];
    m.advance(0.37, usize::MAX, &[], |_, x, _| {
        let v = (0..8).fold(0u8, |v, k| v | u8::from(x[nodes[k]] > 1.65) << k);
        if *shown.last().unwrap() != v {
            shown.push(v);
        }
        true
    })
    .unwrap();
    let out = serial(&mut m, 0.37);
    assert!(out.contains("out a5\nout 3c\n"), "{out:?}");
    assert_eq!(shown, [0, 0xa5, 0x3c]);
}

/// analogWrite on GPIO5 into an RC low-pass (10 kΩ, 100 nF; τ = 1 ms):
/// the mean voltage is duty × 3.3 V, 25 % then 50 % (sketch `pwm`).
#[test]
fn arduino_pwm_through_an_rc_filter() {
    let Some(fw) = sketch("pwm") else {
        return;
    };
    let el = vec![
        chip("ESP8266", fw, &[("GPIO5", "pwm")]),
        dc("V1", "vdd", 3.3),
        r("R1", "pwm", "rc", 10e3),
        ElementSpec::Capacitor {
            id: "C1".into(),
            a: "rc".into(),
            b: "0".into(),
            farads: 100e-9,
        },
    ];
    let tstop = 0.47;
    let mut m = Mixed::new(&Netlist { elements: el }, &tran(tstop, 1e-5)).unwrap();
    let rc = m
        .circuit()
        .node_names
        .iter()
        .position(|x| x == "rc")
        .unwrap();
    let mut wave = Vec::new();
    m.advance(tstop, usize::MAX, &[], |t, x, _| {
        wave.push((t, x[rc]));
        true
    })
    .unwrap();
    // The first line is printed when the PWM starts; the change is 50 ms later.
    let log = m.serial_output();
    let out: String = log
        .iter()
        .flat_map(|(_, b)| b)
        .map(|&b| char::from(b))
        .collect();
    assert!(out.contains("pwm 1000 256 767\r\n"), "{out:?}");
    let start = wave.iter().find(|w| w.1 > 0.1).map(|w| w.0).unwrap();
    let mean = |a: f64, b: f64| {
        let w: Vec<_> = wave.iter().filter(|w| (a..b).contains(&w.0)).collect();
        let area: f64 = w
            .windows(2)
            .map(|p| (p[1].0 - p[0].0) * (p[0].1 + p[1].1) / 2.0)
            .sum();
        area / (w.last().unwrap().0 - w[0].0)
    };
    for (a, b, duty) in [(0.01, 0.045, 256.0 / 1023.0), (0.06, 0.1, 512.0 / 1023.0)] {
        let v = mean(start + a, start + b);
        eprintln!("mean {v:.4} V, want {:.4} V", duty * 3.3);
        assert!((v / (duty * 3.3) - 1.0).abs() < 0.02, "{v}");
    }
}

/// analogRead(A0) through a 56 kΩ / 10 kΩ divider whose top steps from
/// 1.65 V to 3.3 V at 400 ms: 0.25 V then 0.5 V at A0 (sketch `adc`, a
/// reading every 10 ms; each conversion samples the node at that instant).
#[test]
fn arduino_analog_read_through_a_divider() {
    let Some(fw) = sketch("adc") else {
        return;
    };
    let el = vec![
        chip("ESP8266", fw, &[("A0", "a0")]),
        ElementSpec::VoltageSource {
            id: "V1".into(),
            pos: "top".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Pulse {
                v1: 1.65,
                v2: 3.3,
                delay: 0.4,
                rise: 1e-6,
                fall: 1e-6,
                width: 1.0,
                period: 2.0,
            }),
        },
        r("R1", "top", "a0", 56e3),
        r("R2", "a0", "0", 10e3),
    ];
    let mut m = Mixed::new(&Netlist { elements: el }, &tran(0.46, 1e-5)).unwrap();
    let readings = |s: String| -> Vec<i32> {
        s.lines()
            .filter_map(|l| l.strip_prefix("adc ")?.parse().ok())
            .collect()
    };
    let before = readings(serial(&mut m, 0.398));
    let after = readings(serial(&mut m, 0.46));
    eprintln!("{before:?} {after:?}");
    assert!(
        before.len() >= 3 && after.len() >= 5,
        "{before:?} {after:?}"
    );
    assert!(before.iter().all(|&c| (c - 256).abs() <= 1), "{before:?}");
    assert!(
        after[1..].iter().all(|&c| (c - 511).abs() <= 1),
        "{after:?}"
    );
}
