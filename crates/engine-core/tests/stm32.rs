//! STM32 parts in mixed-signal runs, with the whole-chip test program of the
//! `stm32` crate (`crates/stm32/tests/firmware/chip.c`, as an ELF in base64).

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

fn base64(data: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::new();
    for c in data.chunks(3) {
        let v = c
            .iter()
            .enumerate()
            .fold(0u32, |v, (k, &b)| v | u32::from(b) << (16 - 8 * k));
        for k in 0..4 {
            s.push(if k <= c.len() {
                A[(v >> (18 - 6 * k) & 63) as usize] as char
            } else {
                '='
            });
        }
    }
    s
}

fn firmware(name: &str) -> String {
    let path = format!(
        "{}/../stm32/tests/firmware/{name}.elf",
        env!("CARGO_MANIFEST_DIR")
    );
    format!("base64:{}", base64(&std::fs::read(path).unwrap()))
}

fn chip(part: &str, fw: String, nets: &[(&str, &str)]) -> ElementSpec {
    let names = engine_core::digital::build(part, &Default::default(), None)
        .unwrap()
        .pins;
    ElementSpec::Logic {
        id: "U1".into(),
        chip: part.into(),
        pins: names
            .iter()
            .map(|(p, _)| {
                nets.iter()
                    .find(|n| n.0 == p)
                    .map_or(String::new(), |n| n.1.to_owned())
            })
            .collect(),
        model: Default::default(),
        firmware: Some(fw),
        power: Default::default(),
        tolerant: None,
    }
}

fn r(id: &str, a: &str, b: &str, ohms: f64) -> ElementSpec {
    ElementSpec::Resistor {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        ohms,
    }
}

fn dc(id: &str, net: &str, v: f64) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: net.into(),
        neg: "0".into(),
        volts: Source::Dc(v),
    }
}

fn whole_chip(part: &str, fw: &str, hclk: u32) {
    let el = vec![
        chip(
            part,
            firmware(fw),
            &[
                ("PA0", "pwm"),
                ("PA1", "ain"),
                ("PA6", "vdd"),
                ("PA9", "tx"),
                ("PB0", "btn"),
            ],
        ),
        dc("V1", "vdd", 3.3),
        // 1.0 V on PA1 from a divider.
        r("R1", "vdd", "ain", 23e3),
        r("R2", "ain", "0", 10e3),
        r("RL", "pwm", "0", 10e3),
        r("RT", "tx", "0", 100e3),
        // Button to VDD on PB0 (pull-down in the program), closed at 13 ms.
        ElementSpec::VoltageSource {
            id: "VB".into(),
            pos: "btn".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Pulse {
                v1: 0.0,
                v2: 3.3,
                delay: 13e-3,
                rise: 1e-6,
                fall: 1e-6,
                width: 1.0,
                period: 2.0,
            }),
        },
    ];
    let p = TranParams {
        tstop: 20e-3,
        tstep: 1e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let pwm = m
        .circuit()
        .node_names
        .iter()
        .position(|x| x == "pwm")
        .unwrap();
    let mut rises = Vec::new();
    let mut last = 0.0;
    m.advance(15e-3, usize::MAX, &[], |t, x, _| {
        if x[pwm] > 1.65 && last <= 1.65 {
            rises.push(t);
        }
        last = x[pwm];
        true
    })
    .unwrap();
    assert!(m.serial_input("U1", b"ok"));
    m.advance(20e-3, usize::MAX, &[], |_, _, _| true).unwrap();
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    let adc: f64 = out
        .lines()
        .find_map(|l| l.strip_prefix("adc "))
        .unwrap()
        .parse()
        .unwrap();
    // 1.0 V of 3.3 V; the 7.2 kΩ source charges the sampling capacitor in time.
    assert!((adc - 1241.0).abs() < 8.0, "{out:?}");
    assert!(
        out.starts_with(&format!("boot {hclk}\nspi ff\n")),
        "{out:?}"
    );
    assert!(out.ends_with("exti 1\nOK"), "{out:?}");
    assert!(rises.len() >= 10, "{rises:?}");
    for w in rises[1..].windows(2) {
        assert!(
            (w[1] - w[0] - 1e-3).abs() < 0.2e-6,
            "period {}",
            w[1] - w[0]
        );
    }
}

#[test]
fn stm32f103_runs_its_peripherals_in_a_circuit() {
    whole_chip("STM32F103C8", "chip-f103", 72_000_000);
}

/// No byte is lost or sent twice when the program changes the clock, however
/// often the console looks.
#[test]
fn serial_output_survives_clock_changes() {
    for step in [1e-4, 3.7e-4, 2e-3] {
        let el = vec![
            chip("STM32F103C8", firmware("clock-f103"), &[("PA9", "tx")]),
            dc("V1", "vdd", 3.3),
            r("RT", "tx", "0", 100e3),
        ];
        let p = TranParams {
            tstop: 6e-3,
            tstep: 1e-5,
            max_step: None,
            method: Default::default(),
            tolerances: Default::default(),
            start: Default::default(),
        };
        let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
        let mut out = String::new();
        for n in 1..=(6e-3 / step) as u32 {
            m.advance(f64::from(n) * step, usize::MAX, &[], |_, _, _| true)
                .unwrap();
            let new = m.serial_output().into_iter().flat_map(|(_, b)| b);
            out.extend(new.map(char::from));
        }
        assert_eq!(out, "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "looking every {step} s");
    }
}

#[test]
fn stm32f401_runs_its_peripherals_in_a_circuit() {
    whole_chip("STM32F401CC", "chip-f401", 84_000_000);
}

#[test]
fn stm32f446_runs_its_peripherals_in_a_circuit() {
    whole_chip("STM32F446RE", "chip-f446", 180_000_000);
}

/// The SOP-8 CH32V003 in a 5 V circuit: its serial output leaves on the pin
/// that PD5 shares with PD4 and PD1.
#[test]
fn ch32v003_runs_in_eight_pins() {
    let el = vec![
        chip(
            "CH32V003J4M6",
            firmware("chip-ch32"),
            &[
                ("PD6/PA1", "rx"),
                ("PA2", "ain"),
                ("PC4", "pwm"),
                ("PD4/PD5/PD1", "tx"),
            ],
        ),
        dc("V1", "vdd", 3.3),
        r("R1", "vdd", "ain", 23e3),
        r("R2", "ain", "0", 10e3),
        r("RL", "pwm", "0", 10e3),
        r("RT", "tx", "0", 100e3),
        r("RR", "vdd", "rx", 10e3),
    ];
    let p = TranParams {
        tstop: 20e-3,
        tstep: 1e-5,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let node = |m: &Mixed, name: &str| {
        let names = &m.circuit().node_names;
        names.iter().position(|x| x == name).unwrap()
    };
    let (pwm, tx) = (node(&m, "pwm"), node(&m, "tx"));
    let (mut rises, mut sent) = (Vec::new(), 0);
    let mut last = (0.0, 0.0);
    m.advance(20e-3, usize::MAX, &[], |t, x, _| {
        if x[pwm] > 1.65 && last.0 <= 1.65 {
            rises.push(t);
        }
        sent += usize::from(x[tx] < 1.65 && last.1 >= 1.65);
        last = (x[pwm], x[tx]);
        true
    })
    .unwrap();
    let out: Vec<u8> = m.serial_output().into_iter().flat_map(|o| o.1).collect();
    // 1.0 V and the 1.2 V reference of 3.3 V in 1024 steps.
    let text = "boot 48000000\nspi 255\nadc 310\nref 372\ntrap 11\nnest 2\nflash 17\ntim2 100\n";
    assert_eq!(String::from_utf8_lossy(&out), text);
    assert!(sent > text.len(), "{sent} falling edges on the serial pin");
    for w in rises[1..].windows(2) {
        assert!((w[1] - w[0] - 1e-3).abs() < 0.2e-6, "{}", w[1] - w[0]);
    }
}
