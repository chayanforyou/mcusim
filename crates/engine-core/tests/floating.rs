//! Sub-circuits with no DC path to ground solve, as in SPICE with a tiny
//! shunt from each such node to ground.

use engine_core::analysis::transient::{self, Start, TranParams};
use engine_core::Netlist;

fn net(elements: serde_json::Value) -> Netlist {
    serde_json::from_value(serde_json::json!({ "elements": elements })).unwrap()
}

fn params(tstop: f64, tstep: f64, start: Start) -> TranParams {
    TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start,
    }
}

/// A 9 V battery, 470 Ω and a red LED in a loop with no ground symbol at all.
fn led_loop() -> Netlist {
    net(serde_json::json!([
        { "kind": "voltageSource", "id": "B1", "pos": "p", "neg": "n", "volts": 9 },
        { "kind": "resistor", "id": "R1", "a": "p", "b": "a", "ohms": 470 },
        { "kind": "diode", "id": "D1", "anode": "a", "cathode": "n",
          "model": { "IS": 1e-20, "N": 1.6, "RS": 2 } },
    ]))
}

#[test]
fn loop_without_ground_reaches_its_operating_point() {
    let op = engine_core::operating_point(&led_loop()).unwrap();
    let v = &op.node_voltages;
    let i = (v["p"] - v["a"]) / 470.0;
    assert!((v["p"] - v["n"] - 9.0).abs() < 1e-9);
    assert!(
        (1.5..2.2).contains(&(v["a"] - v["n"])),
        "LED {}",
        v["a"] - v["n"]
    );
    assert!((14e-3..16e-3).contains(&i), "current {i}");
    // The shunts pick the reference: the loop floats around ground.
    assert!(v["p"].abs() < 9.0 && v["n"].abs() < 9.0);
}

#[test]
fn loop_without_ground_runs_a_transient_in_both_start_modes() {
    for start in [Start::OperatingPoint, Start::Zero] {
        let r = transient::run(&led_loop(), &params(1e-3, 10e-6, start))
            .unwrap_or_else(|e| panic!("{start:?}: {e:?}"));
        let d = r.voltage_at("p", 1e-3).unwrap() - r.voltage_at("n", 1e-3).unwrap();
        assert!((d - 9.0).abs() < 1e-6, "{start:?}: {d}");
    }
}

/// A grounded 1 kHz source into a transformer whose secondary loads a
/// resistor and is tied to nothing else (no isolation resistor).
#[test]
fn isolated_transformer_secondary_solves() {
    let n = net(serde_json::json!([
        { "kind": "voltageSource", "id": "V1", "pos": "ac", "neg": "gnd",
          "volts": { "shape": "sine", "offset": 0, "amplitude": 10, "freq": 1000 } },
        { "kind": "resistor", "id": "RP", "a": "ac", "b": "pm", "ohms": 1 },
        { "kind": "inductor", "id": "LP", "a": "pm", "b": "gnd", "henries": 0.1 },
        { "kind": "inductor", "id": "LS", "a": "s1", "b": "s2", "henries": 0.1 },
        { "kind": "mutualInductance", "id": "K", "l1": "LP", "l2": "LS", "k": 0.999 },
        { "kind": "resistor", "id": "RL", "a": "s1", "b": "s2", "ohms": 1e3 },
    ]));
    engine_core::operating_point(&n).unwrap();
    let r = transient::run(&n, &params(5e-3, 10e-6, Start::OperatingPoint)).unwrap();
    let peak = (0..r.time.len())
        .filter(|&k| r.time[k] > 3e-3)
        .map(|k| (r.node_voltages["s1"][k] - r.node_voltages["s2"][k]).abs())
        .fold(0.0, f64::max);
    assert!((9.0..10.0).contains(&peak), "secondary peak {peak}");
}

/// The middle of two series capacitors has no DC path.
#[test]
fn capacitor_only_node_solves() {
    let n = net(serde_json::json!([
        { "kind": "voltageSource", "id": "V1", "pos": "a", "neg": "gnd", "volts": 5 },
        { "kind": "capacitor", "id": "C1", "a": "a", "b": "m", "farads": 1e-6 },
        { "kind": "capacitor", "id": "C2", "a": "m", "b": "gnd", "farads": 1e-6 },
    ]));
    let op = engine_core::operating_point(&n).unwrap();
    assert!(op.node_voltages["m"].abs() <= 5.0);
    for start in [Start::OperatingPoint, Start::Zero] {
        transient::run(&n, &params(1e-3, 10e-6, start))
            .unwrap_or_else(|e| panic!("{start:?}: {e:?}"));
    }
}

/// A floating node does not hide a loop of voltage sources: still singular.
#[test]
fn voltage_source_loop_in_floating_part_still_reports_singular() {
    let n = net(serde_json::json!([
        { "kind": "voltageSource", "id": "V1", "pos": "a", "neg": "b", "volts": 1 },
        { "kind": "voltageSource", "id": "V2", "pos": "a", "neg": "b", "volts": 2 },
    ]));
    assert_eq!(
        engine_core::operating_point(&n),
        Err(engine_core::EngineError::SingularMatrix)
    );
}
