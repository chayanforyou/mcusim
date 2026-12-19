//! dsPIC30F2010 in mixed-signal runs. Programs: tests/firmware/dspic/*.s
//! (assembled with XC16). FCY 24.576 MHz: 1 Tcy = 40.69 ns.

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

const TCY: f64 = 1.0 / 24.576e6;
const PINS: [&str; 20] = [
    "RB0", "RB1", "RB2", "RB3", "RB4", "RB5", "RC13", "RC14", "RC15", "RD0", "RD1", "RE0", "RE1",
    "RE2", "RE3", "RE4", "RE5", "RE8", "RF2", "RF3",
];

fn pic(prog: &str, nets: &[(&str, &str)]) -> ElementSpec {
    let hex = std::fs::read_to_string(format!(
        "{}/tests/firmware/dspic/{prog}.hex",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    ElementSpec::Logic {
        id: "U1".into(),
        chip: "dsPIC30F2010".into(),
        pins: PINS
            .iter()
            .map(|p| {
                nets.iter()
                    .find(|n| n.0 == *p)
                    .map_or(String::new(), |n| n.1.to_owned())
            })
            .collect(),
        model: Default::default(),
        firmware: Some(hex),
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

fn source(id: &str, net: &str, w: Waveform) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: net.into(),
        neg: "0".into(),
        volts: Source::Wave(w),
    }
}

type Wave = Vec<(f64, Vec<f64>)>;

fn run(elements: Vec<ElementSpec>, tstop: f64, tstep: f64, nodes: &[&str]) -> Wave {
    let p = TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements }, &p).unwrap();
    let idx: Vec<usize> = nodes
        .iter()
        .map(|n| m.circuit().node_names.iter().position(|x| x == n).unwrap())
        .collect();
    let mut out = Vec::new();
    m.advance(tstop, usize::MAX, &[], |t, x, _| {
        out.push((t, idx.iter().map(|&i| x[i]).collect()));
        true
    })
    .unwrap();
    out
}

/// Times signal `k` crosses `level`, with the direction (true = rising).
fn crossings(w: &Wave, k: usize, level: f64) -> Vec<(f64, bool)> {
    w.windows(2)
        .filter(|p| (p[0].1[k] - level) * (p[1].1[k] - level) < 0.0)
        .map(|p| {
            let (a, b) = (p[0].1[k], p[1].1[k]);
            (p[0].0 + (level - a) / (b - a) * (p[1].0 - p[0].0), b > a)
        })
        .collect()
}

#[test]
fn output_follows_an_input_inverted() {
    let pulse = Waveform::Pulse {
        v1: 0.0,
        v2: 5.0,
        delay: 10e-6,
        rise: 10e-9,
        fall: 10e-9,
        width: 20e-6,
        period: 40e-6,
    };
    let el = vec![
        pic("follow", &[("RB0", "in"), ("RD1", "out")]),
        source("V1", "drv", pulse),
        r("R1", "drv", "in", 1e3),
        r("RL", "out", "0", 10e3),
    ];
    let w = run(el, 80e-6, 1e-7, &["in", "out"]);
    let ins = crossings(&w, 0, 4.0);
    let outs = crossings(&w, 1, 2.5);
    // The output answers a rising input within a loop pass (≤ 8 Tcy).
    assert!(outs.len() >= 4, "{outs:?}");
    for &(ti, up) in ins.iter().filter(|c| c.1) {
        let o = outs.iter().find(|o| o.0 > ti).unwrap();
        assert!(!o.1 && o.0 - ti < 10.0 * TCY, "in {ti} {up} -> out {o:?}");
    }
}

#[test]
fn pwm_pair_with_dead_time() {
    let el = vec![
        pic("pwm", &[("RE0", "l"), ("RE1", "h")]),
        r("RL", "l", "0", 10e3),
        r("RH", "h", "0", 10e3),
    ];
    let w = run(el, 30e-6, 2e-9, &["h", "l"]);
    let (h, l) = (crossings(&w, 0, 2.5), crossings(&w, 1, 2.5));
    let width = |c: &[(f64, bool)]| {
        let r = c.iter().rposition(|x| !x.1).unwrap();
        let rise = c[..r].iter().rposition(|x| x.1).unwrap();
        (c[r].0 - c[rise].0) / TCY
    };
    let period = |c: &[(f64, bool)]| {
        let r: Vec<f64> = c.iter().filter(|x| x.1).map(|x| x.0).collect();
        (r[r.len() - 1] - r[r.len() - 2]) / TCY
    };
    // High 50 Tcy minus 5 Tcy dead time on each output, period 100 Tcy.
    for (name, c) in [("H", &h), ("L", &l)] {
        assert!(
            (period(c) - 100.0).abs() < 0.2,
            "{name} period {}",
            period(c)
        );
        assert!((width(c) - 45.0).abs() < 0.3, "{name} width {}", width(c));
    }
    // Never both high.
    assert!(w.iter().all(|p| p.1[0] < 2.5 || p.1[1] < 2.5));
}

#[test]
fn adc_reads_the_voltage_at_the_sample() {
    // AN2 ramps 0 -> 5 V over 400 µs: the output goes high once a
    // conversion reads >= 512 codes (2.5 V): the first sample after 200 µs,
    // within one loop pass (~40 Tcy) plus the conversion (24 Tcy) and the
    // compare. Without re-sampling, the voltage would be up to a whole
    // speculation window (16 000 Tcy, 650 µs) old.
    let ramp = Waveform::Pwl {
        points: vec![(0.0, 0.0), (400e-6, 5.0)],
    };
    let el = vec![
        pic("adc", &[("RB2", "an"), ("RD0", "out")]),
        source("V1", "an", ramp),
        r("RL", "out", "0", 10e3),
    ];
    let w = run(el, 300e-6, 2e-7, &["an", "out"]);
    let up = crossings(&w, 1, 2.5);
    assert_eq!(up.len(), 1, "{up:?}");
    let t = up[0].0;
    assert!((0.0..3e-6).contains(&(t - 200e-6)), "output rose at {t}");
}
