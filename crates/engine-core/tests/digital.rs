//! Mixed-signal runs: digital parts on analog nodes. Expected timings come
//! from the library's documented delays (74HC: TPD 10 ns, TR 6 ns; CD4000:
//! TPD 60 ns) and hand calculation.

use engine_core::analysis::transient::{Start, TranParams};
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, ModelParams, Netlist, Source, Waveform};

fn logic(id: &str, chip: &str, pins: &[&str], model: &[(&str, f64)]) -> ElementSpec {
    ElementSpec::Logic {
        id: id.into(),
        chip: chip.into(),
        pins: pins.iter().map(|p| (*p).to_owned()).collect(),
        model: model
            .iter()
            .map(|(k, v)| ((*k).to_owned(), *v))
            .collect::<ModelParams>(),
        firmware: None,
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
fn source(id: &str, pos: &str, volts: Source) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: pos.into(),
        neg: "0".into(),
        volts,
    }
}
fn params(tstop: f64, tstep: f64) -> TranParams {
    TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    }
}

/// Run to `tstop`, returning (t, voltage of each `nodes`) at every point.
fn run(elements: Vec<ElementSpec>, tstop: f64, tstep: f64, nodes: &[&str]) -> Vec<(f64, Vec<f64>)> {
    let mut m = Mixed::new(&Netlist { elements }, &params(tstop, tstep)).unwrap();
    let idx: Vec<usize> = nodes
        .iter()
        .map(|n| {
            m.circuit()
                .node_names
                .iter()
                .position(|x| x == n)
                .unwrap_or_else(|| panic!("{n} not in {:?}", m.circuit().node_names))
        })
        .collect();
    let first = m.transient().solution().to_vec();
    let mut out = vec![(0.0, idx.iter().map(|&i| first[i]).collect())];
    m.advance(tstop, usize::MAX, &[], |t, x, _| {
        out.push((t, idx.iter().map(|&i| x[i]).collect()));
        true
    })
    .unwrap();
    out
}

/// First time after `after` where signal `k` crosses `level` in direction `up`.
fn crossing(w: &[(f64, Vec<f64>)], k: usize, level: f64, up: bool, after: f64) -> Option<f64> {
    w.windows(2).find_map(|p| {
        let (a, b) = (p[0].1[k], p[1].1[k]);
        let hit = if up {
            a < level && b >= level
        } else {
            a > level && b <= level
        };
        (p[0].0 > after && hit).then(|| p[0].0 + (level - a) / (b - a) * (p[1].0 - p[0].0))
    })
}

fn pulse(v2: f64, delay: f64, width: f64, period: f64) -> Source {
    Source::Wave(Waveform::Pulse {
        v1: 0.0,
        v2,
        delay,
        rise: 1e-9,
        fall: 1e-9,
        width,
        period,
    })
}

#[test]
fn inverter_follows_its_input_after_the_propagation_delay() {
    let w = run(
        vec![
            source("V1", "in", pulse(5.0, 1e-6, 1e-6, 2e-6)),
            logic("U1", "not", &["in", "out"], &[]),
            r("RL", "out", "0", 100e3),
        ],
        3e-6,
        10e-9,
        &["in", "out"],
    );
    assert!(w[0].1[1] > 4.9, "operating point: input Low, output High");
    // Input crosses 3.5 V (VIH) at 1.0007 µs; output starts 10 ns later and
    // ramps over 6 ns, crossing 2.5 V halfway.
    let t_in = crossing(&w, 0, 3.5, true, 0.0).unwrap();
    let t_out = crossing(&w, 1, 2.5, false, 0.0).unwrap();
    let expected = t_in + 10e-9 + 3e-9;
    assert!((t_out - expected).abs() < 1e-9, "{t_out} vs {expected}");
    // Loaded by 100 kΩ behind 50 Ω.
    let end = w.last().unwrap().1[1];
    assert!((end - 5.0 * 100e3 / 100_050.0).abs() < 1e-6, "{end}");
}

#[test]
fn powered_on_from_zero_a_gate_output_charges_its_load() {
    let elements = vec![
        logic("U1", "not", &["0", "out"], &[]),
        r("R1", "out", "c", 1e3),
        ElementSpec::Capacitor {
            id: "C1".into(),
            a: "c".into(),
            b: "0".into(),
            farads: 1e-9,
        },
    ];
    let node = |m: &Mixed, n: &str| m.circuit().node_names.iter().position(|x| x == n).unwrap();
    let start = |start| {
        let p = TranParams {
            start,
            ..params(5e-6, 10e-9)
        };
        Mixed::new(
            &Netlist {
                elements: elements.clone(),
            },
            &p,
        )
        .unwrap()
    };
    let m = start(Start::OperatingPoint);
    assert!(m.transient().solution()[node(&m, "c")] > 4.9);
    // From zero the gate still powers on High (input Low), but the capacitor
    // is empty: it charges through R1 and the 50 Ω output, tau = 1.05 µs.
    let mut m = start(Start::Zero);
    let (out, c) = (node(&m, "out"), node(&m, "c"));
    let x0 = m.transient().solution().to_vec();
    assert!(x0[c].abs() < 1e-6, "c(0) = {}", x0[c]);
    assert!(x0[out] > 2.0, "out(0) = {}", x0[out]);
    let mut at_1us = None;
    m.advance(5e-6, usize::MAX, &[], |t, x, _| {
        if at_1us.is_none() && t >= 1.05e-6 {
            at_1us = Some(x[c]);
        }
        true
    })
    .unwrap();
    let v = at_1us.unwrap();
    let exact = 5.0 * (1.0 - (-1.0f64).exp());
    assert!((v - exact).abs() < 0.1, "{v} vs {exact}");
}

#[test]
fn ring_of_three_inverters_oscillates() {
    // Each stage: 10 ns delay, then 70 % of the 6 ns ramp to reach the next
    // input's threshold (VIH 3.5 V rising, VIL 1.5 V falling): 14.2 ns.
    // Period = 2 · 3 · 14.2 ns = 85 ns.
    let w = run(
        vec![logic(
            "U1",
            "74hc04",
            &[
                "a", "b", "b", "c", "c", "a", "0", "x1", "0", "x2", "0", "x3",
            ],
            &[],
        )],
        2e-6,
        5e-9,
        &["a", "b", "c"],
    );

    let rises: Vec<f64> = (0..5)
        .scan(0.0, |t, _| {
            *t = crossing(&w, 0, 2.5, true, *t)?;
            Some(*t)
        })
        .collect();
    assert_eq!(rises.len(), 5, "keeps oscillating");
    let period = (rises[4] - rises[1]) / 3.0;
    assert!((period - 85.2e-9).abs() < 2e-9, "{period}");
    // Stages are a third of a period apart, not in lock-step.
    let b = crossing(&w, 1, 2.5, true, rises[1]).unwrap();
    assert!(b - rises[1] > 10e-9, "{}", b - rises[1]);
}

#[test]
fn clocked_counter_drives_a_dac_staircase() {
    // 1 MHz clock → 74HC161 → 4-bit DAC: one 0.3125 V step per rising edge.
    let mut e = vec![
        logic("CK", "clock", &["clk"], &[("FREQ", 1e6)]),
        source("VH", "hi", Source::Dc(5.0)),
        logic(
            "U1",
            "74hc161",
            &[
                "hi", "clk", "0", "0", "0", "0", "hi", "hi", "hi", "q0", "q1", "q2", "q3", "rco",
            ],
            &[],
        ),
        logic(
            "U2",
            "dac",
            &["q0", "q1", "q2", "q3", "out"],
            &[("BITS", 4.0)],
        ),
    ];
    e.push(r("RL", "out", "0", 1e6));
    let w = run(e, 5.5e-6, 50e-9, &["out", "rco"]);
    let at = |t: f64| w.iter().find(|p| p.0 >= t).unwrap().1[0];
    // The clock starts High at t = 0 without an edge; edges at 1, 2, ... µs.
    assert!(at(0.5e-6).abs() < 1e-3);
    for k in 1..=5 {
        let v = at(k as f64 * 1e-6 + 0.5e-6);
        assert!((v - 0.3125 * k as f64).abs() < 1e-3, "count {k}: {v}");
    }
}

#[test]
fn adc_converts_a_divider_on_each_clock() {
    // 2 V from a divider, read by an 8-bit ADC: floor(2/5·256) = 102 = 0b0110_0110.
    let mut e = vec![
        source("V1", "vcc", Source::Dc(5.0)),
        r("R1", "vcc", "vin", 3e3),
        r("R2", "vin", "0", 2e3),
        logic("CK", "clock", &["clk"], &[("FREQ", 1e6), ("DUTY", 0.5)]),
    ];
    let pins: Vec<String> = (0..8).map(|k| format!("d{k}")).collect();
    let mut all = vec!["vin", "clk"];
    all.extend(pins.iter().map(String::as_str));
    e.push(logic("U1", "adc", &all, &[]));
    let names: Vec<&str> = pins.iter().map(String::as_str).collect();
    let w = run(e, 1.5e-6, 50e-9, &names);
    let last = &w.last().unwrap().1;
    let code: u32 = last
        .iter()
        .enumerate()
        .map(|(k, v)| u32::from(*v > 2.5) << k)
        .sum();
    assert_eq!(code, 102);
}

#[test]
fn analog_switch_gates_a_signal() {
    let w = run(
        vec![
            source("V1", "sig", Source::Dc(3.0)),
            source("V2", "ctl", pulse(5.0, 1e-6, 1e-6, 4e-6)),
            logic("U1", "aswitch", &["sig", "out", "ctl"], &[("RON", 100.0)]),
            r("RL", "out", "0", 900.0),
        ],
        3e-6,
        50e-9,
        &["out"],
    );
    let at = |t: f64| w.iter().find(|p| p.0 >= t).unwrap().1[0];
    assert!(at(0.5e-6).abs() < 1e-5);
    assert!((at(1.5e-6) - 2.7).abs() < 1e-6, "3 V · 900/1000");
    assert!(at(2.8e-6).abs() < 1e-5);
}

#[test]
fn a_555_clocks_a_decade_counter() {
    // 555 astable: RA 1k, RB 10k, 10 nF → f = 1.44/((1k + 20k)·10 nF) ≈ 6.86 kHz.
    let e = vec![
        source("VCC", "vcc", Source::Dc(5.0)),
        r("RA", "vcc", "dis", 1e3),
        r("RB", "dis", "thr", 10e3),
        ElementSpec::Capacitor {
            id: "C1".into(),
            a: "thr".into(),
            b: "0".into(),
            farads: 10e-9,
        },
        ElementSpec::Timer555 {
            id: "U1".into(),
            gnd: "0".into(),
            trig: "thr".into(),
            out: "clk".into(),
            reset: "vcc".into(),
            ctrl: "ctrl".into(),
            thr: "thr".into(),
            dis: "dis".into(),
            vcc: "vcc".into(),
            model: ModelParams::new(),
        },
        logic(
            "U2",
            "4017",
            &[
                "clk", "0", "0", "q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8", "q9", "co",
            ],
            // A bipolar 555 swings to about VCC - 1.7 V, below a 5 V CMOS
            // input's VIH of 3.5 V (as on real parts), so lower it.
            &[("VIH", 3.0), ("VIL", 1.5)],
        ),
    ];
    let q = ["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8", "q9"];
    let w = run(e, 1e-3, 2e-6, &[&["clk"], &q[..]].concat());
    let edges = (0..)
        .scan(0.0, |t, _| {
            *t = crossing(&w, 0, 3.0, true, *t)?;
            Some(*t)
        })
        .count();
    let last = &w.last().unwrap().1;
    let lit: Vec<usize> = (0..10).filter(|&k| last[k + 1] > 2.5).collect();
    // The counter starts at 0 and steps once per rising 555 output edge.
    assert_eq!(lit.len(), 1, "one-hot");
    assert!(edges >= 6, "{edges}");
    assert_eq!(lit[0], edges % 10, "one count per edge");
}

/// Unconnected outputs and open-ended analog switches: the other pins still work.
#[test]
fn open_outputs_keep_the_others_in_place() {
    // 74HC04: inverter 1 has its output open, inverter 2 drives `y2` from a low input.
    let mut pins = vec!["0", "", "0", "y2"];
    pins.extend(["", ""].repeat(4));
    // CD4066: switch 1 with only its A end wired, switch 2 closed between `y2` and `out`.
    let sw = ["y2", "", "vdd", "y2", "out", "vdd", "", "", "", "", "", ""];
    let w = run(
        vec![
            logic("U1", "74HC04", &pins, &[]),
            logic("U2", "4066", &sw, &[]),
            source("V1", "vdd", Source::Dc(5.0)),
            r("R1", "out", "0", 100e3),
        ],
        1e-6,
        1e-8,
        &["y2", "out"],
    );
    let (_, last) = w.last().unwrap();
    assert!(last[0] > 4.9, "inverter 2 output high: {}", last[0]);
    assert!(last[1] > 4.5, "through the closed switch: {}", last[1]);
}

/// Two clocks whose edges almost coincide: a step that lands a hair before
/// a wake (merged breakpoints) must still take the edge, not loop on it.
#[test]
fn nearly_coincident_clock_edges_do_not_stall() {
    let e = vec![
        logic("CK1", "clock", &["a"], &[("FREQ", 1e3), ("DUTY", 0.5)]),
        logic(
            "CK2",
            "clock",
            &["b"],
            &[("FREQ", 1e3), ("DUTY", 0.500000002)],
        ),
        r("RA", "a", "0", 1e4),
        r("RB", "b", "0", 1e4),
    ];
    let tstop = 2.01;
    let (tx, rx) = std::sync::mpsc::channel();
    // A stall loops inside one `advance` call: run it on a thread to time out.
    std::thread::spawn(move || {
        let mut m = Mixed::new(&Netlist { elements: e }, &params(tstop, 1e-4)).unwrap();
        m.advance(tstop, 1_000_000, &[], |_, _, _| true).unwrap();
        tx.send(m.time()).unwrap();
    });
    let t = rx
        .recv_timeout(std::time::Duration::from_secs(60))
        .expect("the run stalled");
    assert!(t >= tstop * (1.0 - 1e-9), "stopped at {t}");
}

/// A CD4066 switch has no ramp: its node jumps. The gate after it must see
/// the jump then, not somewhere within the long step that follows in a
/// circuit without capacitance.
#[test]
fn a_gate_sees_an_analog_switch_at_once() {
    let step = Source::Wave(Waveform::Pulse {
        v1: 0.0,
        v2: 5.0,
        delay: 1e-3,
        rise: 1e-8,
        fall: 1e-8,
        width: 2e-3,
        period: 0.0,
    });
    let mut pins = [""; 12];
    pins[..3].copy_from_slice(&["v", "s", "c"]);
    let out = run(
        vec![
            source("V1", "v", Source::Dc(5.0)),
            source("V2", "c", step),
            logic("U1", "4066", &pins, &[]),
            r("R1", "s", "0", 10e3),
            logic("U2", "not", &["s", "q"], &[]),
            r("R2", "q", "0", 10e3),
        ],
        60e-3,
        1e-3,
        &["q"],
    );
    let after = |t: f64, high: bool| {
        let hit = out.iter().find(|p| p.0 > t && (p.1[0] > 2.5) == high);
        hit.expect("the gate switches").0 - t
    };
    for delay in [after(1e-3, false), after(3e-3, true)] {
        assert!(delay < 0.2e-6, "{delay:e} s after the control edge");
    }
}
