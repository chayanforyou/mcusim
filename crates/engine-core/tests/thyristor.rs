//! SCR, TRIAC and DIAC in circuits. Expected values from the device
//! parameters (BT151: VT0 1.06 V, RT 30 mΩ, IGT 2 mA, IH 7 mA; DB3: VBO 32 V,
//! DV 6 V) and Ohm's law.

use engine_core::analysis::transient::{self, TranParams, TranResult};
use engine_core::Netlist;

fn run(json: &str, tstop: f64, tstep: f64) -> TranResult {
    let netlist: Netlist = serde_json::from_str(json).unwrap();
    let params = TranParams {
        tstop,
        tstep,
        max_step: Some(tstep),
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    transient::run(&netlist, &params).unwrap()
}

const BT151: &str =
    r#"{"VDRM": 500, "IGT": 2e-3, "VGT": 0.6, "IH": 7e-3, "VT0": 1.06, "RT": 0.03}"#;

#[test]
fn scr_latches_after_a_gate_pulse_and_drops_out_below_holding_current() {
    // 12 V into 100 Ω; a 5 V, 0.5 ms gate pulse through 1 kΩ at 1 ms; the
    // supply drops to 0 from 6 ms to 8 ms, so the SCR turns off and stays off.
    let json = format!(
        r#"{{"elements": [
        {{"kind": "voltageSource", "id": "V1", "pos": "vs", "neg": "0", "volts":
          {{"shape": "pwl", "points": [[0, 12], [6e-3, 12], [6.01e-3, 0], [8e-3, 0], [8.01e-3, 12]]}}}},
        {{"kind": "resistor", "id": "RL", "a": "vs", "b": "a", "ohms": 100}},
        {{"kind": "voltageSource", "id": "VG", "pos": "gs", "neg": "0", "volts":
          {{"shape": "pulse", "v1": 0, "v2": 5, "delay": 1e-3, "rise": 1e-6, "fall": 1e-6, "width": 0.5e-3, "period": 1}}}},
        {{"kind": "resistor", "id": "RG", "a": "gs", "b": "g", "ohms": 1000}},
        {{"kind": "thyristor", "id": "Q1", "what": "scr", "a": "a", "k": "0", "g": "g", "model": {BT151}}}
    ]}}"#
    );
    let r = run(&json, 10e-3, 10e-6);
    let v = |t: f64| r.voltage_at("a", t).unwrap();
    assert!(
        (v(0.5e-3) - 12.0).abs() < 0.01,
        "off before the gate: {}",
        v(0.5e-3)
    );
    // On: about 0.11 A; the junction gives VT0 at 1 A, a little less here.
    let on = v(4e-3);
    assert!((0.7..1.1).contains(&on), "on-state voltage {on}");
    assert!(
        (v(9.5e-3) - 12.0).abs() < 0.01,
        "off after the supply gap: {}",
        v(9.5e-3)
    );
}

#[test]
fn triac_conducts_both_half_cycles_with_gate_current() {
    // 24 V peak, 50 Hz into 100 Ω; gate held at 5 V through 470 Ω.
    let json = format!(
        r#"{{"elements": [
        {{"kind": "voltageSource", "id": "V1", "pos": "ac", "neg": "0", "volts":
          {{"shape": "sine", "offset": 0, "amplitude": 24, "freq": 50}}}},
        {{"kind": "resistor", "id": "RL", "a": "ac", "b": "mt2", "ohms": 100}},
        {{"kind": "voltageSource", "id": "VG", "pos": "gs", "neg": "0", "volts": 5}},
        {{"kind": "resistor", "id": "RG", "a": "gs", "b": "g", "ohms": 470}},
        {{"kind": "thyristor", "id": "Q1", "what": "triac", "a": "mt2", "k": "0", "g": "g", "model": {BT151}}}
    ]}}"#
    );
    let r = run(&json, 40e-3, 20e-6);
    let v = |t: f64| r.voltage_at("mt2", t).unwrap();
    // Peaks at 5 ms (positive) and 15 ms (negative): about ±0.9 V across.
    assert!((0.6..1.2).contains(&v(25e-3)), "positive: {}", v(25e-3));
    assert!((-1.2..-0.6).contains(&v(35e-3)), "negative: {}", v(35e-3));
}

#[test]
fn diac_breaks_over_and_holds_at_its_breakback_voltage() {
    // A 0 → 50 V ramp over 10 ms through 1 kΩ: off up to 32 V, then on at
    // about VBO − DV = 26 V plus the junction.
    let json = r#"{"elements": [
        {"kind": "voltageSource", "id": "V1", "pos": "in", "neg": "0", "volts":
          {"shape": "pwl", "points": [[0, 0], [10e-3, 50]]}},
        {"kind": "resistor", "id": "R1", "a": "in", "b": "d", "ohms": 1000},
        {"kind": "thyristor", "id": "D1", "what": "diac", "a": "d", "k": "0",
         "model": {"VBO": 32, "DV": 6, "IH": 50e-6, "VT0": 1, "RT": 1}}
    ]}"#;
    let r = run(json, 10e-3, 10e-6);
    let v = |t: f64| r.voltage_at("d", t).unwrap();
    assert!((v(6e-3) - 30.0).abs() < 0.05, "off below VBO: {}", v(6e-3));
    let held = v(9e-3);
    assert!((26.0..28.0).contains(&held), "after breakover: {held}");
    let peak = r.node_voltages["d"].iter().copied().fold(0.0, f64::max);
    assert!((32.0..32.6).contains(&peak), "breakover peak {peak}");
}

#[test]
fn put_fires_a_diode_drop_above_its_gate() {
    // Gate held at 5 V; the anode ramps 0 → 10 V over 10 ms through 1 kΩ
    // into a 100 Ω cathode load: it fires near 5.6 V, then the anode sits
    // about a volt above the cathode.
    let json = r#"{"elements": [
        {"kind": "voltageSource", "id": "V1", "pos": "in", "neg": "0", "volts":
          {"shape": "pwl", "points": [[0, 0], [10e-3, 10]]}},
        {"kind": "resistor", "id": "R1", "a": "in", "b": "a", "ohms": 1000},
        {"kind": "voltageSource", "id": "VG", "pos": "g", "neg": "0", "volts": 5},
        {"kind": "resistor", "id": "RK", "a": "k", "b": "0", "ohms": 100},
        {"kind": "thyristor", "id": "Q1", "what": "put", "a": "a", "k": "k", "g": "g",
         "model": {"VDRM": 40, "IGT": 4e-6, "VGT": 0.6, "IH": 70e-6, "VT0": 1.0, "RT": 10}}
    ]}"#;
    let r = run(json, 10e-3, 10e-6);
    let fired = r
        .time
        .iter()
        .zip(&r.node_voltages["k"])
        .find(|(_, &v)| v > 0.1)
        .map(|(&t, _)| r.voltage_at("in", t).unwrap())
        .unwrap();
    assert!((5.4..5.8).contains(&fired), "fired at {fired} V");
    let on = r.voltage_at("a", 9e-3).unwrap() - r.voltage_at("k", 9e-3).unwrap();
    assert!((0.6..1.2).contains(&on), "on-state {on}");
}
