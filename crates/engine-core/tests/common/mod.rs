//! Helpers shared by the ESP8266 and ESP32 circuit tests.

use engine_core::{ElementSpec, Source};

/// `path` (relative to the workspace's `crates/`) as base64 firmware.
pub fn firmware(path: &str) -> String {
    let path = format!("{}/../{path}", env!("CARGO_MANIFEST_DIR"));
    format!("base64:{}", base64(&std::fs::read(path).unwrap()))
}

pub fn base64(data: &[u8]) -> String {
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

pub fn chip(part: &str, fw: String, nets: &[(&str, &str)]) -> ElementSpec {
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

pub fn r(id: &str, a: &str, b: &str, ohms: f64) -> ElementSpec {
    ElementSpec::Resistor {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        ohms,
    }
}

pub fn dc(id: &str, net: &str, v: f64) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: net.into(),
        neg: "0".into(),
        volts: Source::Dc(v),
    }
}
