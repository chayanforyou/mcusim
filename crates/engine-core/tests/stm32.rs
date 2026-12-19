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

#[test]
fn stm32f401_runs_its_peripherals_in_a_circuit() {
    whole_chip("STM32F401CC", "chip-f401", 84_000_000);
}
