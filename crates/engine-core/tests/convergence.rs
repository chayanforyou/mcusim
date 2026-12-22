//! Newton convergence in stiff switching circuits.

use engine_core::analysis::transient::{self, Method, TranParams};
use engine_core::Netlist;

/// An IR2104 half bridge (as the web part builds it: behavioural outputs, a
/// 1N4148 bootstrap diode, 1 µF bootstrap capacitor, two IRF3205, 48 V bus,
/// 10 Ω load). At the input edge the step gets short, the bootstrap
/// capacitor's C/h makes the solve's round-off in the bus source's tiny
/// current larger than ABSTOL, and Newton never settled at any step size
/// until the convergence check allowed for that noise floor.
#[test]
fn half_bridge_with_bootstrap_capacitor_runs_through_its_edges() {
    let netlist: Netlist =
        serde_json::from_str(include_str!("data/half_bridge_bootstrap.json")).unwrap();
    let p = TranParams {
        tstop: 60e-6,
        tstep: 50e-9,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let r = transient::run(&netlist, &p).unwrap();
    // Input high from 10 µs to 35 µs: the midpoint at the bus, then at ground.
    assert!(r.voltage_at("mid", 30e-6).unwrap() > 46.0);
    assert!(r.voltage_at("mid", 45e-6).unwrap() < 1.0);
}

/// V(a) = 2, V(b) = 4 and a behavioural output `out` = `expr`.
fn behavioural_op(expr: &str) -> Result<f64, engine_core::EngineError> {
    let netlist: Netlist = serde_json::from_value(serde_json::json!({ "elements": [
        { "kind": "voltageSource", "id": "Va", "pos": "a", "neg": "gnd", "volts": 2 },
        { "kind": "voltageSource", "id": "Vb", "pos": "b", "neg": "gnd", "volts": 4 },
        { "kind": "behavioralVoltage", "id": "B1", "pos": "out", "neg": "gnd", "expr": expr },
        { "kind": "resistor", "id": "R1", "a": "out", "b": "gnd", "ohms": 1e3 },
    ]}))
    .unwrap();
    Ok(engine_core::operating_point(&netlist)?.node_voltages["out"])
}

/// Newton starts from all zeros, where these expressions are inf or NaN.
/// That first iterate must not end the solve.
#[test]
fn behavioural_sources_singular_at_zero_reach_the_operating_point() {
    for (expr, want) in [
        ("V(a)/V(b)", 0.5),
        ("1/V(b)", 0.25),
        ("ln(V(a))", 2f64.ln()),
    ] {
        let got = behavioural_op(expr).unwrap_or_else(|e| panic!("{expr}: {e:?}"));
        assert!((got - want).abs() < 1e-9, "{expr}: {got}");
    }
}

/// A loop of two ideal voltage sources is still a singular matrix, not a
/// convergence failure.
#[test]
fn voltage_source_loop_still_reports_singular() {
    let netlist: Netlist = serde_json::from_value(serde_json::json!({ "elements": [
        { "kind": "voltageSource", "id": "V1", "pos": "a", "neg": "gnd", "volts": 1 },
        { "kind": "voltageSource", "id": "V2", "pos": "a", "neg": "gnd", "volts": 2 },
        { "kind": "resistor", "id": "R1", "a": "a", "b": "gnd", "ohms": 1e3 },
    ]}))
    .unwrap();
    assert_eq!(
        engine_core::operating_point(&netlist),
        Err(engine_core::EngineError::SingularMatrix)
    );
}

/// One pulse-driven chain of `stages` Level-1 CMOS inverters with a diode
/// clamp (the `chain` circuit of `bench_transient.rs`).
fn inverter_chain(stages: usize) -> Netlist {
    let mos = |id: String, d: &str, g: &str, pmos: bool| {
        let (s, vto, kp, w) = if pmos {
            ("vdd", -0.9, 25e-6, 40e-6)
        } else {
            ("gnd", 0.8, 60e-6, 20e-6)
        };
        serde_json::json!({ "kind": "mosfet", "id": id, "d": d, "g": g, "s": s, "b": s,
            "pmos": pmos, "model": { "VTO": vto, "KP": kp, "LAMBDA": 0.03, "TOX": 20e-9,
            "CGSO": 2e-10, "CGDO": 2e-10, "CBD": 20e-15, "CBS": 20e-15, "W": w, "L": 2e-6 } })
    };
    let mut e = vec![
        serde_json::json!({ "kind": "voltageSource", "id": "VDD", "pos": "vdd", "neg": "gnd", "volts": 5 }),
        serde_json::json!({ "kind": "voltageSource", "id": "VIN", "pos": "n0", "neg": "gnd",
            "volts": { "shape": "pulse", "v1": 0, "v2": 5, "delay": 1e-9, "rise": 1e-9,
            "fall": 1e-9, "width": 10e-9, "period": 25e-9 } }),
    ];
    for k in 0..stages {
        let (i, o) = (format!("n{k}"), format!("n{}", k + 1));
        e.push(mos(format!("MN{k}"), &o, &i, false));
        e.push(mos(format!("MP{k}"), &o, &i, true));
        e.push(serde_json::json!({ "kind": "capacitor", "id": format!("C{k}"), "a": o, "b": "gnd", "farads": 50e-15 }));
        e.push(serde_json::json!({ "kind": "resistor", "id": format!("R{k}"), "a": o, "b": "gnd", "ohms": 1e6 }));
    }
    e.push(serde_json::json!({ "kind": "resistor", "id": "RO", "a": format!("n{stages}"), "b": "clamp", "ohms": 1e3 }));
    e.push(
        serde_json::json!({ "kind": "diode", "id": "D", "anode": "clamp", "cathode": "gnd",
        "model": { "IS": 1e-14, "N": 1, "CJO": 1e-12 } }),
    );
    serde_json::from_value(serde_json::json!({ "elements": e })).unwrap()
}

/// Long chains have a large cascaded gain; the operating point must still be
/// found (each stage inverts the last, starting from the pulse's 0 V).
#[test]
fn long_cmos_inverter_chains_reach_the_operating_point() {
    for stages in [9, 12] {
        let op = engine_core::operating_point(&inverter_chain(stages))
            .unwrap_or_else(|e| panic!("{stages} stages: {e:?}"));
        for k in 1..stages {
            let (v, high) = (op.node_voltages[&format!("n{k}")], k % 2 == 1);
            assert!(
                if high { v > 4.5 } else { v < 0.5 },
                "{stages} stages, n{k} = {v}"
            );
        }
    }
}

/// A capacitor (1 F) in parallel with a negative conductance of 10 S (a
/// VCCS fed back on its own node). The first step is backward Euler with
/// h = 0.1 s, where the companion conductance C/h cancels the -10 S exactly:
/// singular at that step size only. A shorter step must be tried, as for a
/// step that does not converge.
#[test]
fn step_singular_only_at_its_size_is_retried_shorter() {
    let netlist: Netlist = serde_json::from_value(serde_json::json!({ "elements": [
        { "kind": "capacitor", "id": "C1", "a": "n", "b": "gnd", "farads": 1 },
        { "kind": "vccs", "id": "G1", "pos": "gnd", "neg": "n", "cpos": "n", "cneg": "gnd", "gain": 10 },
    ]}))
    .unwrap();
    let p = TranParams {
        tstop: 50.0,
        tstep: 1.0,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let r = transient::run(&netlist, &p).unwrap();
    assert!(r.voltage_at("n", 50.0).unwrap().abs() < 1e-12);
}

/// A pulse-driven chain of `stages` Level-1 CMOS inverters with no device
/// capacitance (no TOX, overlap or junction capacitance) and, at every
/// stage output, a load capacitor of `load` farads if given.
fn bare_inverter_chain(stages: usize, load: Option<f64>) -> Netlist {
    let mos = |id: String, d: &str, g: &str, pmos: bool| {
        let (s, vto, kp, w) = if pmos {
            ("vdd", -0.9, 25e-6, 40e-6)
        } else {
            ("gnd", 0.8, 60e-6, 20e-6)
        };
        serde_json::json!({ "kind": "mosfet", "id": id, "d": d, "g": g, "s": s, "b": s,
            "pmos": pmos, "model": { "VTO": vto, "KP": kp, "LAMBDA": 0.03, "W": w, "L": 2e-6 } })
    };
    let mut e = vec![
        serde_json::json!({ "kind": "voltageSource", "id": "VDD", "pos": "vdd", "neg": "gnd", "volts": 5 }),
        serde_json::json!({ "kind": "voltageSource", "id": "VIN", "pos": "n0", "neg": "gnd",
            "volts": { "shape": "pulse", "v1": 0, "v2": 5, "delay": 1e-9, "rise": 1e-9,
            "fall": 1e-9, "width": 10e-9, "period": 25e-9 } }),
    ];
    for k in 0..stages {
        let (i, o) = (format!("n{k}"), format!("n{}", k + 1));
        e.push(mos(format!("MN{k}"), &o, &i, false));
        e.push(mos(format!("MP{k}"), &o, &i, true));
        if let Some(c) = load {
            e.push(serde_json::json!({ "kind": "capacitor", "id": format!("C{k}"), "a": o, "b": "gnd", "farads": c }));
        }
    }
    serde_json::from_value(serde_json::json!({ "elements": e })).unwrap()
}

/// Transient of a chain from 0 to 30 ns (one input pulse, high from 2 ns to
/// 12 ns): every stage output must sit at the rail its parity gives, at
/// 8 ns and at 20 ns.
fn assert_chain_follows_the_pulse(net: &Netlist, stages: usize, method: Method, what: &str) {
    let p = TranParams {
        tstop: 30e-9,
        tstep: 0.1e-9,
        max_step: None,
        method,
        tolerances: Default::default(),
        start: Default::default(),
    };
    let r = transient::run(net, &p)
        .unwrap_or_else(|e| panic!("{what}, {stages} stages, {method:?}: {e:?}"));
    for (t, input_high) in [(8e-9, true), (20e-9, false)] {
        for k in 1..=stages {
            let v = r.voltage_at(&format!("n{k}"), t).unwrap();
            let high = input_high == (k % 2 == 0);
            assert!(
                if high { v > 4.9 } else { v < 0.1 },
                "{what}, {stages} stages, {method:?}: n{k}({t}) = {v}"
            );
        }
    }
}

/// With no capacitance at all the chain is algebraic: at the switching
/// threshold its cascaded gain makes the output a jump in time narrower
/// than the smallest step. The node-voltage truncation check used to reject
/// it down to `hmin` (`TimestepTooSmall` from 7 stages up), and the step
/// after the jump, predicted across it, met a numerically singular Jacobian.
#[test]
fn capacitorless_cmos_inverter_chains_run_through_their_edges() {
    for method in [Method::Trapezoidal, Method::Gear2] {
        for stages in [2, 5, 11, 21] {
            let net = bare_inverter_chain(stages, None);
            assert_chain_follows_the_pulse(&net, stages, method, "no capacitance");
        }
    }
}

/// From about 61 stages the cascaded gain of a capacitor-free chain is past
/// what f64 resolves at any iterate that puts many stages in their linear
/// region at once (all nodes at mid-rail after the first Newton step, or a
/// predictor across an edge): the Jacobian is numerically singular, gmin
/// stepping meets the same at 1 mS, and source stepping stalls near the
/// threshold voltage. Pseudo-transient continuation settles the chain stage
/// by stage (operating point and the transient step at an edge).
#[test]
fn very_long_capacitorless_inverter_chains_reach_the_operating_point() {
    for stages in [61, 100, 200] {
        let op = engine_core::operating_point(&bare_inverter_chain(stages, None))
            .unwrap_or_else(|e| panic!("{stages} stages: {e:?}"));
        for k in 1..=stages {
            let (v, high) = (op.node_voltages[&format!("n{k}")], k % 2 == 1);
            assert!(
                if high { v > 4.9 } else { v < 0.1 },
                "{stages} stages, n{k} = {v}"
            );
        }
    }
}

#[test]
fn very_long_capacitorless_inverter_chains_run_through_their_edges() {
    for stages in [61, 100] {
        let net = bare_inverter_chain(stages, None);
        assert_chain_follows_the_pulse(&net, stages, Method::Trapezoidal, "no capacitance");
    }
}

/// Femtofarad loads keep the edges resolvable; they must stay so.
#[test]
fn cmos_inverter_chains_with_femtofarad_loads_run_through_their_edges() {
    for stages in [2, 5, 11, 21] {
        let net = bare_inverter_chain(stages, Some(1e-15));
        assert_chain_follows_the_pulse(&net, stages, Method::Trapezoidal, "1 fF loads");
    }
}

/// 1N4007 and 1N4148 as the web's model presets give them.
const D1N4007: &str = r#"{ "IS": 7.03e-9, "RS": 0.0341, "N": 1.81, "CJO": 10e-12, "VJ": 0.7,
    "M": 0.5, "TT": 100e-9, "BV": 1000, "IBV": 0.1 }"#;
const D1N4148: &str = r#"{ "IS": 2.52e-9, "RS": 0.568, "N": 1.752, "CJO": 4e-12, "M": 0.4,
    "TT": 20e-9, "BV": 100, "IBV": 100e-6 }"#;

/// A transformer as the web part builds it: two coupled inductors (the
/// secondary's `lp·ratio²`), each behind its winding resistance (the
/// secondary's scaled by ratio²), and 1 GΩ of isolation leakage.
fn transformer(
    id: &str,
    [p1, p2, s1, s2]: [&str; 4],
    lp: f64,
    ratio: f64,
    k: f64,
    rw: f64,
) -> Vec<serde_json::Value> {
    let (pm, sm) = (format!("{id}.p"), format!("{id}.s"));
    vec![
        serde_json::json!({ "kind": "resistor", "id": format!("{id}.RP"), "a": p1, "b": pm, "ohms": rw }),
        serde_json::json!({ "kind": "inductor", "id": format!("{id}.P"), "a": pm, "b": p2, "henries": lp }),
        serde_json::json!({ "kind": "resistor", "id": format!("{id}.RS"), "a": s1, "b": sm, "ohms": rw * ratio * ratio }),
        serde_json::json!({ "kind": "inductor", "id": format!("{id}.S"), "a": sm, "b": s2, "henries": lp * ratio * ratio }),
        serde_json::json!({ "kind": "mutualInductance", "id": format!("{id}.K"), "l1": format!("{id}.P"), "l2": format!("{id}.S"), "k": k }),
        serde_json::json!({ "kind": "resistor", "id": format!("{id}.ISO"), "a": p2, "b": s2, "ohms": 1e9 }),
    ]
}

/// Run to `tstop` with output step `tstep` (and the default maximum step).
fn tran(
    net: &Netlist,
    tstop: f64,
    tstep: f64,
) -> Result<transient::TranResult, engine_core::EngineError> {
    let p = TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    transient::run(net, &p)
}

/// Maximum, minimum and time average of `node` from `t0` to the end.
fn stats(r: &transient::TranResult, node: &str, t0: f64) -> (f64, f64, f64) {
    let (t, v) = (&r.time, &r.node_voltages[node]);
    let (mut max, mut min, mut area) = (f64::MIN, f64::MAX, 0.0);
    for k in 1..t.len() {
        if t[k - 1] >= t0 {
            (max, min) = (max.max(v[k]), min.min(v[k]));
            area += 0.5 * (v[k] + v[k - 1]) * (t[k] - t[k - 1]);
        }
    }
    (max, min, area / (t[t.len() - 1] - t0))
}

/// Two 1:1 transformers (1 H, k = 0.999), primaries in parallel on 12 V
/// 50 Hz, secondaries in series with the centre tap grounded, two diodes to
/// 1 kΩ. The truncation check took each part of a winding's flux (its own
/// L·i and the mutual M·i) apart, each against its own size; the idle
/// winding's own flux is about zero plus round-off from the near-singular
/// inductance matrix, which no step reduces (`TimestepTooSmall` at most
/// output steps). Reference: ngspice 0.2 s, peak 11.320 V (1N4007) and
/// 11.289 V (1N4148), average over the last 40 ms 7.00 V and 6.98 V.
#[test]
fn centre_tapped_full_wave_rectifier_runs_at_every_output_step() {
    for (diode, rw, tstep, peak, average) in [
        (D1N4007, 0.1, 10e-6, 11.320, 7.004),
        (D1N4007, 0.1, 25e-6, 11.320, 7.006),
        (D1N4148, 0.1, 25e-6, 11.289, 6.977),
        (D1N4148, 0.1, 70e-6, 11.289, 6.977),
        (D1N4007, 1.0, 30e-6, 11.328, 6.994),
    ] {
        let model: serde_json::Value = serde_json::from_str(diode).unwrap();
        let mut e = vec![
            serde_json::json!({ "kind": "voltageSource", "id": "V1", "pos": "ac", "neg": "gnd",
            "volts": { "shape": "sine", "offset": 0, "amplitude": 12, "freq": 50 } }),
        ];
        e.extend(transformer(
            "T1",
            ["ac", "gnd", "a", "gnd"],
            1.0,
            1.0,
            0.999,
            rw,
        ));
        e.extend(transformer(
            "T2",
            ["ac", "gnd", "gnd", "b"],
            1.0,
            1.0,
            0.999,
            rw,
        ));
        e.extend([
            serde_json::json!({ "kind": "diode", "id": "D1", "anode": "a", "cathode": "out", "model": model }),
            serde_json::json!({ "kind": "diode", "id": "D2", "anode": "b", "cathode": "out", "model": model }),
            serde_json::json!({ "kind": "resistor", "id": "RL", "a": "out", "b": "gnd", "ohms": 1e3 }),
        ]);
        let net: Netlist = serde_json::from_value(serde_json::json!({ "elements": e })).unwrap();
        let what = format!("rw {rw}, step {tstep}, {diode}");
        let r = tran(&net, 0.2, tstep).unwrap_or_else(|e| panic!("{what}: {e:?}"));
        let (max, min, avg) = stats(&r, "out", 0.16);
        assert!((max - peak).abs() < 0.01, "{what}: peak {max}");
        assert!((avg - average).abs() < 0.03, "{what}: average {avg}");
        assert!(min > -0.01, "{what}: min {min}");
        // About ngspice's count (0.2 s / tstep); not orders of magnitude more.
        assert!(
            r.time.len() < 3 * (0.2 / tstep) as usize,
            "{what}: {} points",
            r.time.len()
        );
    }
}

/// 325 V 50 Hz into a 20:1 transformer (10 H, k = 0.999), a 1N4007 bridge
/// and 1000 µF with 100 Ω. With the diodes off, the secondary's leakage
/// (50 µH, 0.25 mΩ) rings with their capacitance at a few MHz with nanoamps
/// (microvolts): real, but far below any tolerance of the winding's flux.
/// Checked on its own against ABSTOL, the inductor current held the step at
/// tens of nanoseconds (up to 296,000 points, or `TimestepTooSmall`).
/// Reference: ngspice, 30-50 ms: 14.677 V peak, 13.491 V trough, 520 points.
#[test]
fn transformer_bridge_rectifier_takes_few_steps() {
    let model: serde_json::Value = serde_json::from_str(D1N4007).unwrap();
    let mut e = vec![
        serde_json::json!({ "kind": "voltageSource", "id": "V1", "pos": "ac", "neg": "gnd",
        "volts": { "shape": "sine", "offset": 0, "amplitude": 325, "freq": 50 } }),
    ];
    e.extend(transformer(
        "T1",
        ["ac", "gnd", "s1", "s2"],
        10.0,
        0.05,
        0.999,
        0.1,
    ));
    for (id, a, c) in [
        ("D1", "s1", "raw"),
        ("D2", "gnd", "s1"),
        ("D3", "s2", "raw"),
        ("D4", "gnd", "s2"),
    ] {
        e.push(serde_json::json!({ "kind": "diode", "id": id, "anode": a, "cathode": c, "model": model }));
    }
    e.push(serde_json::json!({ "kind": "capacitor", "id": "C1", "a": "raw", "b": "gnd", "farads": 1e-3 }));
    e.push(
        serde_json::json!({ "kind": "resistor", "id": "RL", "a": "raw", "b": "gnd", "ohms": 100 }),
    );
    let net: Netlist = serde_json::from_value(serde_json::json!({ "elements": e })).unwrap();
    for tstep in [20e-6, 50e-6, 100e-6] {
        let r = tran(&net, 0.05, tstep).unwrap_or_else(|e| panic!("step {tstep}: {e:?}"));
        let (max, min, _) = stats(&r, "raw", 0.03);
        assert!((max - 14.677).abs() < 0.01, "step {tstep}: peak {max}");
        assert!((min - 13.491).abs() < 0.03, "step {tstep}: trough {min}");
        assert!(
            r.time.len() < 3 * (0.05 / tstep) as usize,
            "step {tstep}: {} points",
            r.time.len()
        );
    }
}

/// A 555 PWM (steering diodes around a 100 kΩ pot at 0.8, 1 kΩ, 2.2 nF)
/// driving an IRF540N and a DC motor with a Schottky flyback diode (the web
/// example `555-motor-speed`). At a 555 edge the discharge node, which has
/// no capacitance, jumps as the output stage snaps over; the node-voltage
/// check rejects that down to 1 fs, where Newton no longer converges
/// (`NoConvergence` at 1 µs output step). The jump is now taken at the
/// smallest step that converged. Duty ≈ (1k + 80k) / 101k = 0.80.
///
/// The fixture keeps the motor as the web part built it then, without the
/// winding loss resistor (`M1:Rp`) added on 2026-12-19: it is the regression
/// case for that solver fix, so it is not updated with the part.
#[test]
fn pwm_555_motor_drive_runs_through_its_edges() {
    let net: Netlist = serde_json::from_str(include_str!("data/pwm_555_motor.json")).unwrap();
    let r = tran(&net, 12e-3, 1e-6).unwrap();
    let out = &r.node_voltages["N2"];
    let edges = |rising: bool| -> Vec<f64> {
        (1..r.time.len())
            .filter(|&k| {
                r.time[k] > 4e-3 && (out[k - 1] < 6.0) == rising && (out[k] < 6.0) != rising
            })
            .map(|k| r.time[k])
            .collect()
    };
    let (ups, downs) = (edges(true), edges(false));
    let period = (ups[ups.len() - 1] - ups[0]) / (ups.len() - 1) as f64;
    let fall = downs.iter().find(|&&t| t > ups[0]).unwrap();
    let duty = (fall - ups[0]) / period;
    assert!(
        (5e3..7e3).contains(&(1.0 / period)),
        "frequency {}",
        1.0 / period
    );
    assert!((duty - 0.80).abs() < 0.02, "duty {duty}");
}

/// The classic two-inverter CMOS astable built from the engine's logic NOT
/// gate (as the web's gate part maps it): U1 `in` -> `mid`, U2 `mid` -> `out`,
/// R from `mid` to `in`, C from `out` to `in`. Period about 2.2·R·C.
fn two_inverter_astable(r: f64, c: f64) -> Netlist {
    let not = |id: &str, a: &str, y: &str| {
        serde_json::json!({ "kind": "logic", "id": id, "chip": "not", "pins": [a, y],
            "model": { "VCC": 5 } })
    };
    serde_json::from_value(serde_json::json!({ "elements": [
        not("U1", "in", "mid"),
        not("U2", "mid", "out"),
        { "kind": "resistor", "id": "R1", "a": "mid", "b": "in", "ohms": r },
        { "kind": "capacitor", "id": "C1", "a": "out", "b": "in", "farads": c },
    ]}))
    .unwrap()
}

#[test]
fn two_inverter_rc_oscillator_starts_in_both_start_modes() {
    use engine_core::digital::Mixed;
    let (r, c) = (10e3, 10e-9);
    let tstop = 5e-3; // 5000 output steps of 1 µs
    for start in [transient::Start::OperatingPoint, transient::Start::Zero] {
        let p = TranParams {
            tstop,
            tstep: 1e-6,
            max_step: None,
            method: Default::default(),
            tolerances: Default::default(),
            start,
        };
        let mut m = Mixed::new(&two_inverter_astable(r, c), &p)
            .unwrap_or_else(|e| panic!("{start:?}: {e:?}"));
        let out = m
            .circuit()
            .node_names
            .iter()
            .position(|n| n == "out")
            .unwrap();
        let (mut points, mut ups, mut prev) = (0usize, Vec::new(), None::<bool>);
        m.advance(tstop, usize::MAX, &[], |t, x, _| {
            points += 1;
            let high = x[out] > 2.5;
            if prev == Some(false) && high {
                ups.push(t);
            }
            prev = Some(high);
            true
        })
        .unwrap_or_else(|e| panic!("{start:?}: {e:?}"));
        assert!(ups.len() >= 5, "{start:?}: {} rising edges", ups.len());
        let period = (ups[ups.len() - 1] - ups[1]) / (ups.len() - 2) as f64;
        let ideal = 2.2 * r * c;
        eprintln!("{start:?}: period {period:e} s (2.2RC {ideal:e}), {points} points");
        assert!(
            (period / ideal - 1.0).abs() < 0.3,
            "{start:?}: period {period}"
        );
        // Bounded by the output step (it took 14 million points in lock-step).
        assert!(points < 3 * 5000, "{start:?}: {points} points");
    }
}

#[test]
fn very_long_capacitorless_inverter_chains_run_through_their_edges_with_gear2() {
    let net = bare_inverter_chain(61, None);
    assert_chain_follows_the_pulse(&net, 61, Method::Gear2, "no capacitance");
}

/// Chains of 61 and more stages with device capacitance (gate oxide,
/// overlap, junctions) and 50 fF loads reach the operating point.
#[test]
fn long_inverter_chains_with_device_capacitance_reach_the_operating_point() {
    for stages in [61, 100] {
        let op = engine_core::operating_point(&inverter_chain(stages))
            .unwrap_or_else(|e| panic!("{stages} stages: {e:?}"));
        for k in 1..stages {
            let (v, high) = (op.node_voltages[&format!("n{k}")], k % 2 == 1);
            assert!(
                if high { v > 4.9 } else { v < 0.1 },
                "{stages} stages, n{k} = {v}"
            );
        }
    }
}

/// A transient of `inverter_chain(stages)` through the first input edge.
/// The edge takes about 0.33 ns a stage, so by 22 ns it must have passed
/// the first 60 stages, in order.
fn assert_edge_runs_down_the_chain(stages: usize, method: Method) {
    let p = TranParams {
        tstop: 22e-9,
        tstep: 0.1e-9,
        max_step: None,
        method,
        tolerances: Default::default(),
        start: Default::default(),
    };
    let r = transient::run(&inverter_chain(stages), &p)
        .unwrap_or_else(|e| panic!("{stages} stages, {method:?}: {e:?}"));
    let mut last = 1e-9;
    for k in 1..=60 {
        // When stage k's output first crosses mid-rail (falling on odd k).
        let v = &r.node_voltages[&format!("n{k}")];
        let side = if k % 2 == 1 { -1.0 } else { 1.0 };
        let t = v
            .iter()
            .position(|x| (x - 2.5) * side > 0.0)
            .map(|i| r.time[i])
            .unwrap_or_else(|| panic!("{stages} stages, {method:?}: n{k} never switched"));
        assert!(
            t > last && t - last < 1e-9,
            "{stages} stages, {method:?}: n{k} at {t}, previous at {last}"
        );
        last = t;
    }
}

#[test]
fn long_inverter_chains_with_device_capacitance_run_through_their_edges() {
    for method in [Method::Trapezoidal, Method::Gear2] {
        assert_edge_runs_down_the_chain(61, method);
    }
}

/// The 100-stage transients take about 10 s each in a debug build, so CI
/// runs them in release (`.github/workflows/ci.yml`):
/// `cargo test --release -p engine-core --test convergence -- --ignored`.
#[test]
#[ignore = "slow in debug builds"]
fn hundred_stage_inverter_chains_run_through_their_edges_with_gear2() {
    let net = bare_inverter_chain(100, None);
    assert_chain_follows_the_pulse(&net, 100, Method::Gear2, "no capacitance");
    assert_edge_runs_down_the_chain(100, Method::Gear2);
}

/// A capacitor with both ends on one net carries nothing: its huge C/h must
/// not round the net's small conductances away.
#[test]
fn a_shorted_capacitor_changes_nothing() {
    let run = |shorted: bool| {
        let mut elements = serde_json::json!([
            { "kind": "functionGenerator", "id": "FG", "pos": "in", "neg": "0", "wave": "square",
              "freq": 41908.3, "amplitude": 1.835 },
            { "kind": "resistor", "id": "R1", "a": "in", "b": "e", "ohms": 369828.0 },
            { "kind": "bjt", "id": "Q1", "c": "open", "b": "b", "e": "e", "pnp": true },
            { "kind": "resistor", "id": "R2", "a": "b", "b": "0", "ohms": 1e6 },
        ]);
        if shorted {
            let c = serde_json::json!({ "kind": "capacitor", "id": "C1", "a": "e", "b": "e",
                "farads": 103.8e-6 });
            elements.as_array_mut().unwrap().push(c);
        }
        let net: Netlist =
            serde_json::from_value(serde_json::json!({ "elements": elements })).unwrap();
        let p = TranParams {
            tstop: 1e-4,
            tstep: 1e-6,
            max_step: None,
            method: Method::Trapezoidal,
            tolerances: Default::default(),
            start: Default::default(),
        };
        transient::run(&net, &p).unwrap()
    };
    let (with, without) = (run(true), run(false));
    for t in [2e-5, 5e-5, 9e-5] {
        let [a, b] = [&with, &without].map(|r| r.voltage_at("e", t).unwrap());
        assert!((a - b).abs() < 1e-3, "{t}: {a} {b}");
    }
}

/// An ideal junction straight across a source: the message names the part,
/// not a loop of sources.
#[test]
fn an_ideal_junction_across_a_source_is_named() {
    let solve = |elements: serde_json::Value| {
        let net: Netlist =
            serde_json::from_value(serde_json::json!({ "elements": elements })).unwrap();
        engine_core::operating_point(&net).unwrap_err()
    };
    let v = |volts: f64| serde_json::json!({ "kind": "voltageSource", "id": "V1", "pos": "a", "neg": "0", "volts": volts });
    let diode = serde_json::json!({ "kind": "diode", "id": "D1", "anode": "a", "cathode": "0" });
    let bjt = serde_json::json!({ "kind": "bjt", "id": "Q1", "c": "0", "b": "a", "e": "0" });
    for (volts, part, id) in [
        (24.0, &diode, "D1"),
        (12.0, &bjt, "Q1"),
        (325.0, &diode, "D1"),
    ] {
        let e = solve(serde_json::json!([v(volts), part]));
        assert_eq!(e, engine_core::EngineError::Overcurrent { id: id.into() });
        assert!(e.to_string().contains("resistor in series"), "{e}");
    }
    // While running too: the diode conducts on the sine's first half.
    let net: Netlist = serde_json::from_value(serde_json::json!({ "elements": [
        { "kind": "functionGenerator", "id": "FG", "pos": "a", "neg": "0", "wave": "sine",
          "freq": 7345.0, "amplitude": 13.3 }, diode ]}))
    .unwrap();
    let p = TranParams {
        tstop: 1e-3,
        tstep: 1e-5,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let e = transient::run(&net, &p).unwrap_err();
    assert_eq!(e, engine_core::EngineError::Overcurrent { id: "D1".into() });
}
