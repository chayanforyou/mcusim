//! Serial links that nobody looks at: an Uno draws on a TFT with whole
//! bursts, and the picture is the one it draws edge by edge.

use engine_core::analysis::transient::TranParams;
use engine_core::digital::{Mixed, Screen};
use engine_core::Netlist;

/// An Uno running `tft4.c` (SCK PB5, MOSI PB3, CS PB2, DC PB0, RST PB1) with
/// an ST7735 and the elements `extra`.
fn start(extra: &str) -> Mixed {
    let firmware = std::fs::read_to_string(format!(
        "{}/../avr/tests/firmware/tft4.hex",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    let mut pins = [""; 23];
    (pins[0], pins[1], pins[2]) = ("dc", "rst", "cs");
    (pins[3], pins[5]) = ("sda", "sck");
    let netlist: Netlist = serde_json::from_str(&format!(
        r#"{{"elements":[
        {{"kind":"voltageSource","id":"V1","pos":"5v","neg":"0","volts":5}},
        {{"kind":"resistor","id":"R1","a":"sck","b":"0","ohms":10000}},
        {{"kind":"logic","id":"U1","chip":"atmega328p","pins":{},"firmware":{}}},
        {{"kind":"logic","id":"T1","chip":"st7735","pins":["cs","sck","sda","dc","rst"],
          "model":{{"WIDTH":128,"HEIGHT":160,"VCC":5}}}}{extra}]}}"#,
        serde_json::to_string(&pins).unwrap(),
        serde_json::to_string(&firmware).unwrap(),
    ))
    .unwrap();
    let params = TranParams {
        tstop: f64::INFINITY,
        tstep: 1e-4,
        max_step: Some(1e-4),
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    Mixed::new(&netlist, &params).unwrap()
}

/// Run on by `seconds` in ticks of 100 µs, calling `each` before every tick;
/// returns the time points taken.
fn run(m: &mut Mixed, seconds: f64, mut each: impl FnMut(&mut Mixed, usize)) -> usize {
    let start = m.time();
    let ticks = (seconds / 1e-4).round() as usize;
    let mut points = 0;
    for tick in 0..ticks {
        each(m, tick);
        let until = start + (tick + 1) as f64 * 1e-4;
        points += m.advance(until, usize::MAX, &[], |_, _, _| true).unwrap();
    }
    points
}

fn picture(m: &mut Mixed) -> String {
    let screens = m.screens();
    let Some((_, Screen::Color(s))) = screens.into_iter().next() else {
        panic!("a colour screen");
    };
    assert!(s.on);
    assert_eq!((s.w, s.h), (128, 160));
    s.data
}

const SECONDS: f64 = 0.012;

fn node(m: &Mixed, name: &str) -> usize {
    let names = &m.circuit().node_names;
    names.iter().position(|n| n == name).unwrap()
}

#[test]
fn bursts_draw_the_same_picture() {
    let mut edges = start("");
    let many = run(&mut edges, SECONDS, |_, _| {});
    let want = picture(&mut edges);
    // Something was drawn: red, green and blue among the black.
    assert!(want.contains("+AD4") && want.contains("AB8A"));

    let mut quiet = start("");
    quiet.set_watched(&[], &[]);
    let few = run(&mut quiet, SECONDS, |_, _| {});
    assert_eq!(picture(&mut quiet), want);
    assert!(4 * few < many, "{few} and {many} points");

    // A probe put on the clock and taken off again, also within a byte.
    let mut mixed = start("");
    let clock = node(&mixed, "sck");
    run(&mut mixed, SECONDS, |m, tick| match tick % 3 {
        0 => m.set_watched(&[], &[]),
        1 => m.set_watched(&[clock], &[]),
        _ => {}
    });
    assert_eq!(picture(&mut mixed), want);
}

/// The time points of a run with nothing watched but `watched`.
fn points(extra: &str, watched: &[&str], devices: &[&str]) -> usize {
    let mut m = start(extra);
    let nodes: Vec<usize> = watched.iter().map(|name| node(&m, name)).collect();
    let placed = |id: &&str| {
        let mut devices = m.circuit().devices.iter();
        devices.position(|p| p.device.id() == *id).unwrap()
    };
    let devices: Vec<usize> = devices.iter().map(placed).collect();
    m.set_watched(&nodes, &devices);
    run(&mut m, 2e-3, |_, _| {})
}

#[test]
fn edges_stay_where_something_would_notice() {
    let few = points("", &[], &[]);
    assert!(2 * points("", &["cs", "dc"], &[]) < 3 * few);
    let led = r#",{"kind":"resistor","id":"R2","a":"5v","b":"lamp","ohms":470},
        {"kind":"diode","id":"D1","anode":"lamp","cathode":"0","model":{"CJO":1e-11}}"#;
    assert!(2 * points(led, &[], &[]) < 3 * few, "an LED elsewhere");
    for (what, extra, nets, devices) in [
        ("a probe on the clock", "", &["sck"][..], &[][..]),
        ("a probe on the data", "", &["sda"], &[]),
        ("a current probe", "", &[], &["R1"]),
        (
            "a capacitor",
            r#",{"kind":"capacitor","id":"C1","a":"sda","b":"0","farads":1e-11}"#,
            &[],
            &[],
        ),
        (
            "a heavy load",
            r#",{"kind":"resistor","id":"R2","a":"sda","b":"0","ohms":100}"#,
            &[],
            &[],
        ),
        (
            "another chip",
            r#",{"kind":"logic","id":"G1","chip":"74hc04",
                "pins":["sck","y","","","","","","","","","",""]}"#,
            &[],
            &[],
        ),
    ] {
        let many = points(extra, nets, devices);
        assert!(many > 3 * few, "{what}: {many} points, {few} without");
    }
}
