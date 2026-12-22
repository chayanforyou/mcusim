//! Parts changed while a simulation runs: switches, potentiometers, pin
//! drivers (set from outside) and relays (following their coil). Expected
//! values are hand-calculated from Ohm's law and the RC/RL time constants.

use engine_core::analysis::transient::{self, TranParams, Transient};
use engine_core::{operating_point, Circuit, ElementSpec, ModelParams, Netlist, Source, Waveform};

fn r(id: &str, a: &str, b: &str, ohms: f64) -> ElementSpec {
    ElementSpec::Resistor {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        ohms,
    }
}
fn dc(id: &str, pos: &str, volts: f64) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: pos.into(),
        neg: "0".into(),
        volts: Source::Dc(volts),
    }
}
fn switch(id: &str, a: &str, b: &str, closed: bool) -> ElementSpec {
    ElementSpec::Switch {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        closed,
        ron: 0.01,
        roff: 1e9,
    }
}
fn pot(position: f64) -> ElementSpec {
    ElementSpec::Potentiometer {
        id: "P1".into(),
        a: "vcc".into(),
        wiper: "w".into(),
        b: "0".into(),
        ohms: 10e3,
        position,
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
fn net(elements: Vec<ElementSpec>) -> Netlist {
    Netlist { elements }
}
fn node(c: &Circuit, x: &[f64], name: &str) -> f64 {
    x[c.node_names.iter().position(|n| n == name).unwrap()]
}

#[test]
fn switch_and_potentiometer_set_the_operating_point() {
    let closed = net(vec![
        dc("V1", "vcc", 5.0),
        switch("S1", "vcc", "out", true),
        r("R1", "out", "0", 1e3),
    ]);
    let open = net(vec![
        dc("V1", "vcc", 5.0),
        switch("S1", "vcc", "out", false),
        r("R1", "out", "0", 1e3),
    ]);
    assert!((operating_point(&closed).unwrap().node_voltages["out"] - 5.0).abs() < 1e-3);
    assert!(operating_point(&open).unwrap().node_voltages["out"].abs() < 1e-5);

    // Wiper at 30 % from vcc: 70 % of the track below it.
    let w = operating_point(&net(vec![dc("V1", "vcc", 10.0), pot(0.3)]))
        .unwrap()
        .node_voltages["w"];
    assert!((w - 7.0).abs() < 1e-6, "{w}");
    // At an end the wiper sits on that end, without a singular matrix.
    let w = operating_point(&net(vec![dc("V1", "vcc", 10.0), pot(0.0)]))
        .unwrap()
        .node_voltages["w"];
    assert!((w - 10.0).abs() < 1e-3, "{w}");
}

#[test]
fn a_switch_flipped_mid_run_is_seen_at_once() {
    // A logic input on a switch: a long step after the flip would let a
    // crossing be placed (by interpolation) well after the switch moved,
    // and a microcontroller reacting from there would set its outputs in
    // the past (a serial frame read wrong).
    let c = Circuit::compile(&net(vec![
        dc("V1", "vcc", 3.3),
        r("R1", "vcc", "in", 40e3),
        switch("S1", "in", "0", false),
    ]))
    .unwrap();
    let (slot, _) = c.inputs_of("S1").unwrap();
    let mut tr = Transient::new(&c, &params(f64::INFINITY, 2.5e-3)).unwrap();
    tr.advance(&c, 0.5, usize::MAX, &[], |_, _, _| true)
        .unwrap();
    let t0 = tr.time();
    tr.set_device_input(&c, slot, 1.0);
    tr.advance(&c, 1.0, 1, &[], |_, _, _| true).unwrap();
    assert!(tr.time() - t0 < 1e-8, "first step {}", tr.time() - t0);
    assert!(node(&c, tr.solution(), "in") < 0.01);
}

#[test]
fn a_switch_flipped_late_in_a_run_does_not_stall_it() {
    // The jump at the flip must not enter the voltage prediction: no step
    // would then be short enough, down to one too short to move the time,
    // which is coarser the later it is.
    let c = Circuit::compile(&net(vec![
        dc("V1", "vcc", 5.0),
        r("R1", "vcc", "in", 4.2e3),
        switch("S1", "in", "0", false),
    ]))
    .unwrap();
    let (slot, _) = c.inputs_of("S1").unwrap();
    let mut tr = Transient::new(&c, &params(f64::INFINITY, 1e-5)).unwrap();
    tr.advance(&c, 5.0, usize::MAX, &[], |_, _, _| true)
        .unwrap();
    for closed in [1.0, 0.0, 1.0] {
        let t0 = tr.time();
        tr.set_device_input(&c, slot, closed);
        tr.advance(&c, t0 + 1e-3, 2000, &[], |_, _, _| true)
            .unwrap();
        assert!(tr.time() >= t0 + 1e-3, "stuck {:e} s on", tr.time() - t0);
    }
}

#[test]
fn closing_a_switch_mid_run_charges_the_capacitor() {
    // 1 kΩ · 1 µF = 1 ms. Switch closes at 2 ms.
    let c = Circuit::compile(&net(vec![
        dc("V1", "vcc", 5.0),
        switch("S1", "vcc", "a", false),
        r("R1", "a", "out", 1e3),
        // Bleeder: without it the open switch's leakage charges C1 at DC.
        r("RB", "out", "0", 1e6),
        ElementSpec::Capacitor {
            id: "C1".into(),
            a: "out".into(),
            b: "0".into(),
            farads: 1e-6,
        },
    ]))
    .unwrap();
    let (slot, n) = c.inputs_of("S1").unwrap();
    assert_eq!(n, 1);
    let mut tr = Transient::new(&c, &params(f64::INFINITY, 1e-4)).unwrap();
    tr.advance(&c, 2e-3, usize::MAX, &[], |_, _, _| true)
        .unwrap();
    assert!(node(&c, tr.solution(), "out").abs() < 0.01);

    tr.set_input(slot, 1.0);
    let t0 = tr.time();
    tr.advance(&c, t0 + 1e-3, usize::MAX, &[], |_, _, _| true)
        .unwrap();
    let expected = 5.0 * (1.0 - (-(tr.time() - t0) / 1e-3_f64).exp());
    let got = node(&c, tr.solution(), "out");
    assert!((got - expected).abs() < 0.01, "{got} vs {expected}");
}

#[test]
fn driver_ramps_and_lands_on_external_breakpoints() {
    let c = Circuit::compile(&net(vec![
        ElementSpec::Driver {
            id: "D1".into(),
            node: "pin".into(),
            rout: 50.0,
            volts: 0.0,
            on: true,
            rails: None,
        },
        r("RL", "pin", "0", 950.0),
    ]))
    .unwrap();
    let (slot, _) = c.inputs_of("D1").unwrap();
    let mut tr = Transient::new(&c, &params(f64::INFINITY, 1e-6)).unwrap();
    tr.advance(&c, 1e-6, usize::MAX, &[], |_, _, _| true)
        .unwrap();
    let t0 = tr.time() + 0.5e-6;
    // Ramp 0 → 5 V over 100 ns starting at t0.
    for (k, v) in [(0, 0.0), (1, 5.0), (2, t0), (3, 100e-9)] {
        tr.set_input(slot + k, v);
    }
    tr.add_breakpoint(t0);
    tr.add_breakpoint(t0 + 50e-9);
    let mut seen = Vec::new();
    tr.advance(&c, t0 + 2e-6, usize::MAX, &[], |t, x, _| {
        seen.push((t, node(&c, x, "pin")));
        true
    })
    .unwrap();
    let at = |t: f64| seen.iter().find(|p| (p.0 - t).abs() < 1e-15).map(|p| p.1);
    assert_eq!(at(t0), Some(0.0), "step must land on the ramp start");
    // Halfway: 2.5 V behind 50 Ω into 950 Ω.
    let mid = at(t0 + 50e-9).expect("step must land mid-ramp");
    assert!((mid - 2.5 * 0.95).abs() < 1e-9, "{mid}");
    assert!((node(&c, tr.solution(), "pin") - 4.75).abs() < 1e-9);

    // High impedance: the load pulls the pin to 0.
    tr.set_input(slot + 4, 0.0);
    let t = tr.time();
    tr.advance(&c, t + 1e-6, usize::MAX, &[], |_, _, _| true)
        .unwrap();
    assert!(node(&c, tr.solution(), "pin").abs() < 1e-5);
}

fn relay(supply: Source) -> Netlist {
    net(vec![
        ElementSpec::VoltageSource {
            id: "V1".into(),
            pos: "coil".into(),
            neg: "0".into(),
            volts: supply,
        },
        ElementSpec::Relay {
            id: "K1".into(),
            coil1: "coil".into(),
            coil2: "0".into(),
            com: "vcc".into(),
            nc: "nc".into(),
            no: "no".into(),
            model: ModelParams::new(),
        },
        dc("V2", "vcc", 12.0),
        r("RNC", "nc", "0", 1e3),
        r("RNO", "no", "0", 1e3),
    ])
}

#[test]
fn relay_pulls_in_at_its_operate_current() {
    // 5 V into 70 Ω = 71 mA > 53 mA: energised at the operating point.
    let op = operating_point(&relay(Source::Dc(5.0))).unwrap();
    assert!((op.node_voltages["no"] - 12.0).abs() < 0.01);
    assert!(op.node_voltages["nc"].abs() < 0.01);
    // 3 V gives 43 mA: stays released.
    let op = operating_point(&relay(Source::Dc(3.0))).unwrap();
    assert!((op.node_voltages["nc"] - 12.0).abs() < 0.01);
}

#[test]
fn relay_switches_after_the_coil_current_rises() {
    // Coil 70 Ω + 0.2 H: τ = 2.86 ms. Final 71.4 mA; ION 53 mA is reached
    // at t = -τ ln(1 - 53/71.4) = 3.88 ms after the 1 ms step.
    let tau = 0.2 / 70.0;
    let pull_in = 1e-3 - tau * (1.0_f64 - 53e-3 / (5.0 / 70.0)).ln();
    let supply = Source::Wave(Waveform::Pulse {
        v1: 0.0,
        v2: 5.0,
        delay: 1e-3,
        rise: 1e-6,
        fall: 1e-6,
        width: 1.0,
        period: 2.0,
    });
    let res = transient::run(&relay(supply), &params(10e-3, 20e-6)).unwrap();
    let no = &res.node_voltages["no"];
    let first = res.time[no.iter().position(|&v| v > 6.0).unwrap()];
    // Contact moves at the first accepted point past the threshold.
    assert!(
        first >= pull_in && first < pull_in + 50e-6,
        "{first} vs {pull_in}"
    );
    assert!(res.voltage_at("nc", 9e-3).unwrap().abs() < 0.01);
}
