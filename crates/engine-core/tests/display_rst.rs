//! Display modules with RST left open or floating: the module's pull-up holds
//! it high, so the controller takes commands. RST tied low holds it in reset.
//! Each run sends "display on" and checks the screen's `on`.

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

/// Half-bit time of the stimuli.
const DT: f64 = 1e-6;

/// A source on `node` stepping through `levels` (0 / 5 V), one per `DT`.
fn levels(id: &str, node: &str, levels: &[bool]) -> ElementSpec {
    let v = |b: bool| if b { 5.0 } else { 0.0 };
    let mut points = vec![(0.0, v(levels[0]))];
    for (k, &b) in levels.iter().enumerate().skip(1) {
        let t = k as f64 * DT;
        points.push((t, v(levels[k - 1])));
        points.push((t + 1e-9, v(b)));
    }
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: node.into(),
        neg: "0".into(),
        volts: Source::Wave(Waveform::Pwl { points }),
    }
}

/// SID / SCLK (or SDA / SCL) levels clocking `bytes` out, most significant
/// bit first, sampled on the clock's rising edge.
fn serial(bytes: &[u8]) -> (Vec<bool>, Vec<bool>) {
    let (mut data, mut clock) = (vec![false], vec![false]);
    for b in bytes {
        for k in (0..8).rev() {
            let bit = b >> k & 1 == 1;
            data.extend([bit, bit]);
            clock.extend([false, true]);
        }
    }
    data.push(false);
    clock.push(false);
    (data, clock)
}

fn chip(chip: &str, pins: &[&str]) -> ElementSpec {
    ElementSpec::Logic {
        id: "D1".into(),
        chip: chip.into(),
        pins: pins.iter().map(|p| (*p).to_owned()).collect(),
        model: Default::default(),
        firmware: None,
        power: Default::default(),
        tolerant: None,
    }
}

/// Run `elements` past the stimuli; whether display D1 is on, and the
/// voltage of node `rst` if it exists.
fn run(mut elements: Vec<ElementSpec>, steps: usize) -> (bool, Option<f64>) {
    elements.push(ElementSpec::VoltageSource {
        id: "VCC".into(),
        pos: "vcc".into(),
        neg: "0".into(),
        volts: Source::Dc(5.0),
    });
    let tstop = (steps + 5) as f64 * DT;
    let p = TranParams {
        tstop,
        tstep: DT / 4.0,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements }, &p).unwrap();
    let rst = m.circuit().node_names.iter().position(|n| n == "rst");
    let mut v = None;
    m.advance(tstop, usize::MAX, &[], |_, x, _| {
        v = rst.map(|i| x[i]);
        true
    })
    .unwrap();
    let on = m
        .screens()
        .into_iter()
        .find(|(id, _)| id == "D1")
        .map(|(_, s)| match s {
            engine_core::digital::Screen::Dots(d) => d.on,
            engine_core::digital::Screen::Color(c) => c.on,
            _ => panic!("unexpected screen"),
        })
        .expect("a screen");
    (on, v)
}

/// RST open, on a net of its own, and tied low.
const RSTS: [&str; 3] = ["", "rst", "0"];

fn check(results: [(bool, Option<f64>); 3]) {
    assert!(results[0].0, "open RST");
    assert!(results[1].0, "floating RST");
    let v = results[1].1.unwrap();
    // To the chip's VCC (5 V, or 3.3 V for the TFT).
    assert!(v > 3.2, "the pull-up lifts a floating RST: {v} V");
    assert!(!results[2].0, "RST low holds the reset");
}

#[test]
fn st7920_with_open_rst_runs() {
    // Display on (0x0C): sync 0xF8, then the high and low nibbles.
    let (sid, sclk) = serial(&[0xF8, 0x00, 0xC0]);
    check(RSTS.map(|rst| {
        run(
            vec![
                levels("VSID", "sid", &sid),
                levels("VSCLK", "sclk", &sclk),
                chip("st7920", &["vcc", "sid", "sclk", rst]),
            ],
            sid.len(),
        )
    }));
}

#[test]
fn tft_with_open_rst_runs() {
    // SLPOUT, DISPON (4-wire, DC low).
    let (sda, scl) = serial(&[0x11, 0x29]);
    check(RSTS.map(|rst| {
        run(
            vec![
                levels("VSDA", "sda", &sda),
                levels("VSCL", "scl", &scl),
                chip("st7789", &["0", "scl", "sda", "0", rst]),
            ],
            sda.len(),
        )
    }));
}

#[test]
fn ks0108_with_open_rst_runs() {
    // Display on (0x3F) to the left half: written on E falling.
    let e = [false, true, true, false];
    let d = |k: usize| if 0x3F >> k & 1 == 1 { "vcc" } else { "0" };
    check(RSTS.map(|rst| {
        let mut pins = vec!["0", "0", "e"];
        pins.extend((0..8).map(d));
        pins.extend(["vcc", "0", rst]);
        run(vec![levels("VE", "e", &e), chip("ks0108", &pins)], e.len())
    }));
}
