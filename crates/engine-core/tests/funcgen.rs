//! Function generator: waveforms, breakpoints at the corners, and settings
//! changed while running (phase-continuous frequency change). Expected values
//! follow from the waveform definitions.

use engine_core::analysis::transient::{TranParams, Transient};
use engine_core::devices::funcgen::Wave;
use engine_core::{Circuit, ElementSpec, Netlist};

fn generator(wave: Wave, freq: f64, duty: f64) -> Circuit {
    Circuit::compile(&Netlist {
        elements: vec![
            ElementSpec::FunctionGenerator {
                id: "FG".into(),
                pos: "o".into(),
                neg: "0".into(),
                wave,
                freq,
                amplitude: 2.0,
                offset: 1.0,
                duty,
                phase: 0.0,
            },
            ElementSpec::Resistor {
                id: "R".into(),
                a: "o".into(),
                b: "0".into(),
                ohms: 1e3,
            },
        ],
    })
    .unwrap()
}

/// Run to `until`, returning `(t, v(o))` per accepted point.
fn run(c: &Circuit, tr: &mut Transient, until: f64) -> Vec<(f64, f64)> {
    let o = c.node_names.iter().position(|n| n == "o").unwrap();
    let mut out = Vec::new();
    tr.advance(c, until, usize::MAX, &[], |t, x, _| {
        out.push((t, x[o]));
        true
    })
    .unwrap();
    out
}

fn transient(c: &Circuit, max_step: f64) -> Transient {
    let p = TranParams {
        tstop: f64::INFINITY,
        tstep: max_step,
        max_step: Some(max_step),
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    Transient::new(c, &p).unwrap()
}

#[test]
fn square_wave_lands_on_its_edges() {
    // 1 kHz, 25 % duty, 1 V ± 2 V: high 3 V for 0.25 ms, low −1 V for 0.75 ms.
    let c = generator(Wave::Square, 1e3, 0.25);
    // A step far longer than the edges: only breakpoints keep them sharp.
    let mut tr = transient(&c, 0.2e-3);
    let pts = run(&c, &mut tr, 3e-3);
    let at = |t: f64| pts.iter().find(|p| (p.0 - t).abs() < 1e-12).map(|p| p.1);
    for k in 0..3 {
        let t = f64::from(k) * 1e-3;
        assert!(
            (at(t + 1e-6).unwrap() - 3.0).abs() < 1e-9,
            "rising edge done at {t}"
        );
        assert!(
            (at(t + 0.25e-3).unwrap() - 3.0).abs() < 1e-9,
            "falling edge starts"
        );
        assert!(
            (at(t + 0.251e-3).unwrap() + 1.0).abs() < 1e-9,
            "falling edge done"
        );
    }
}

#[test]
fn frequency_changes_while_running_without_a_jump() {
    let c = generator(Wave::Sine, 1e3, 0.5);
    let (slot, n) = c.inputs_of("FG").unwrap();
    assert_eq!(n, 8);
    let mut tr = transient(&c, 1e-6);
    let before = run(&c, &mut tr, 1.3e-3);
    let (t0, v0) = *before.last().unwrap();
    tr.set_device_input(&c, slot + 1, 5e3);
    let after = run(&c, &mut tr, t0 + 1e-3);
    // Continuous at the change...
    assert!((after[0].1 - v0).abs() < 0.05, "{} vs {v0}", after[0].1);
    // ... then repeating every 0.2 ms.
    let at = |t: f64| {
        after
            .iter()
            .min_by(|a, b| (a.0 - t).abs().total_cmp(&(b.0 - t).abs()))
            .unwrap()
            .1
    };
    for k in 1..4 {
        let t = t0 + 0.1e-3 + f64::from(k) * 0.2e-3;
        assert!((at(t) - at(t0 + 0.1e-3)).abs() < 0.02);
    }
    // The level settings change at once.
    tr.set_device_input(&c, slot + 3, 0.0);
    let t1 = tr.time();
    let last = run(&c, &mut tr, t1 + 1e-3);
    let peak = last.iter().map(|p| p.1).fold(f64::MIN, f64::max);
    assert!((peak - 2.0).abs() < 0.01, "{peak}");
}
