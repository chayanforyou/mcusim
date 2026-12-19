//! Macro-models (op-amp, comparator, regulator, 555) checked against the
//! textbook behaviour their parameters promise. ngspice has no equivalent
//! primitives, so these are the reference.

use engine_core::analysis::transient::{self, Method, Start, TranParams};
use engine_core::{
    operating_point, ElementSpec, ModelParams, Netlist, Source, Tolerances, Waveform,
};

fn r(id: &str, a: &str, b: &str, ohms: f64) -> ElementSpec {
    ElementSpec::Resistor {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        ohms,
    }
}
fn c(id: &str, a: &str, b: &str, farads: f64) -> ElementSpec {
    ElementSpec::Capacitor {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        farads,
    }
}
fn v(id: &str, pos: &str, neg: &str, volts: Source) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: pos.into(),
        neg: neg.into(),
        volts,
    }
}
fn dc(id: &str, pos: &str, volts: f64) -> ElementSpec {
    v(id, pos, "0", Source::Dc(volts))
}
fn model(given: &[(&str, f64)]) -> ModelParams {
    given.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect()
}
fn opamp(id: &str, [inp, inn, out]: [&str; 3], given: &[(&str, f64)]) -> ElementSpec {
    ElementSpec::OpAmp {
        id: id.into(),
        inp: inp.into(),
        inn: inn.into(),
        out: out.into(),
        vcc: "vcc".into(),
        vee: "vee".into(),
        model: model(given),
    }
}
fn rails(volts: f64) -> [ElementSpec; 2] {
    [dc("VCC", "vcc", volts), dc("VEE", "vee", -volts)]
}
fn step(v1: f64, v2: f64, at: f64) -> Source {
    Source::Wave(Waveform::Pulse {
        v1,
        v2,
        delay: at,
        rise: 1e-9,
        fall: 1e-9,
        width: 1.0,
        period: 0.0,
    })
}
fn op(elements: Vec<ElementSpec>, node: &str) -> f64 {
    operating_point(&Netlist { elements })
        .unwrap()
        .node_voltages[node]
}
fn tran(elements: Vec<ElementSpec>, tstop: f64, max_step: f64) -> transient::TranResult {
    let p = TranParams {
        tstop,
        tstep: max_step,
        max_step: Some(max_step),
        method: Method::Trapezoidal,
        tolerances: Tolerances::default(),
        start: Default::default(),
    };
    transient::run(&Netlist { elements }, &p).unwrap()
}
/// First time `node` crosses `level` upwards after `after`.
fn crossing(res: &transient::TranResult, node: &str, level: f64, after: f64) -> Option<f64> {
    let (t, v) = (&res.time, &res.node_voltages[node]);
    (1..t.len()).find_map(|k| {
        (t[k] > after && v[k - 1] < level && v[k] >= level)
            .then(|| t[k - 1] + (level - v[k - 1]) / (v[k] - v[k - 1]) * (t[k] - t[k - 1]))
    })
}

#[test]
fn opamp_inverting_gain_and_saturation() {
    // Gain −10 with AOL = 1e5: ideal −5 V, loop-gain error 11/1e5.
    let amp = |vin: f64| {
        let mut e = vec![
            dc("VIN", "in", vin),
            r("R1", "in", "n", 1e3),
            r("R2", "n", "out", 10e3),
            opamp("U1", ["0", "n", "out"], &[]),
        ];
        e.extend(rails(15.0));
        op(e, "out")
    };
    let out = amp(0.5);
    let ideal = -5.0 / (1.0 + 11.0 / 1e5);
    assert!((out - ideal).abs() < 2e-3, "{out}");
    // Driven past the rails the internal swing stops VDROP (1.5 V) inside
    // them; ROUT (75 Ω) then divides with the 11 kΩ feedback path to the input.
    let sat = amp(3.0);
    let expected = 3.0 + (-13.5 - 3.0) * 11e3 / (11e3 + 75.0);
    assert!((sat - expected).abs() < 0.02, "{sat} vs {expected}");
}

#[test]
fn opamp_slew_rate_and_bandwidth() {
    // Follower, 0 → 5 V step: the output ramps at SR = 0.5 V/µs.
    let follower = |amplitude: f64| {
        let mut e = vec![
            v("VIN", "in", "0", step(0.0, amplitude, 1e-6)),
            opamp("U1", ["in", "out", "out"], &[]),
            r("RL", "out", "0", 10e3),
        ];
        e.extend(rails(15.0));
        tran(e, 20e-6, 20e-9)
    };
    let big = follower(5.0);
    let t10 = crossing(&big, "out", 0.5, 0.0).unwrap();
    let t90 = crossing(&big, "out", 4.5, 0.0).unwrap();
    let slew = 4.0 / (t90 - t10);
    assert!((slew / 0.5e6 - 1.0).abs() < 0.03, "slew {slew:.4e} V/s");
    // Small step: single pole at GBW = 1 MHz, so 63 % after 1/(2π·GBW).
    let small = follower(10e-3);
    let t63 = crossing(&small, "out", 6.32e-3, 0.0).unwrap() - 1e-6;
    let tau = 1.0 / (2.0 * std::f64::consts::PI * 1e6);
    assert!((t63 / tau - 1.0).abs() < 0.03, "tau {t63:.4e} vs {tau:.4e}");
}

#[test]
fn opamp_recovers_from_saturation_quickly() {
    // Comparator-style use: input swings ±1 V around 0, open loop.
    let mut e = vec![
        v(
            "VIN",
            "in",
            "0",
            Source::Wave(Waveform::Sine {
                offset: 0.0,
                amplitude: 1.0,
                freq: 1e3,
                delay: 0.0,
                damping: 0.0,
                phase: 0.0,
            }),
        ),
        opamp("U1", ["in", "0", "out"], &[]),
    ];
    e.extend(rails(12.0));
    let res = tran(e, 2e-3, 1e-6);
    // Falls through 0 about 21 µs (10.5 V at SR) plus ~10 µs after the input:
    // the input stage gives its full slew current only once |vd| exceeds
    // SR / (2π·GBW) ≈ 80 mV. Wind-up would add milliseconds.
    let falls = res
        .time
        .iter()
        .zip(&res.node_voltages["out"])
        .find(|(t, v)| **t > 0.5e-3 && **v < 0.0)
        .map(|(t, _)| *t)
        .unwrap();
    assert!(falls - 0.5e-3 < 35e-6, "fell at {falls:.4e}");
}

#[test]
fn opamp_output_current_comes_from_the_rails() {
    // Follower driving 1 kΩ to ground at ±5 V: the load current comes from
    // V+ when sourcing and goes into V− when sinking, on top of IQ.
    let iq = 1e-3;
    for vin in [5.0, -5.0] {
        let mut el = vec![
            dc("VIN", "in", vin),
            opamp("U1", ["in", "out", "out"], &[("IQ", iq)]),
            r("RL", "out", "0", 1e3),
        ];
        el.extend(rails(15.0));
        let sol = operating_point(&Netlist { elements: el }).unwrap();
        let load = sol.node_voltages["out"] / 1e3;
        assert!((load - vin / 1e3).abs() < 1e-5, "{load}");
        // Source currents run from `pos` through the source: negative = supplying.
        let (vcc, vee) = (sol.branch_currents["VCC"], sol.branch_currents["VEE"]);
        let (source, sink) = (load.max(0.0), (-load).max(0.0));
        assert!((-vcc - (iq + source)).abs() < 1e-6, "V+ {vcc}");
        assert!((vee - (iq + sink)).abs() < 1e-6, "V− {vee}");
    }
}

#[test]
fn comparator_push_pull_and_open_collector() {
    let comparator = |oc: f64| ElementSpec::Comparator {
        id: "U1".into(),
        inp: "in".into(),
        inn: "ref".into(),
        out: "out".into(),
        vcc: "vcc".into(),
        vee: "0".into(),
        model: model(&[("OC", oc)]),
    };
    let circuit = |vin: f64, oc: f64| {
        vec![
            dc("VCC", "vcc", 5.0),
            dc("VREF", "ref", 2.5),
            dc("VIN", "in", vin),
            comparator(oc),
            r("RP", "vcc", "out", 10e3),
        ]
    };
    // Push-pull: rails through 50 Ω against the 10 kΩ pull-up.
    assert!((op(circuit(3.0, 0.0), "out") - 5.0).abs() < 1e-3);
    assert!(op(circuit(2.0, 0.0), "out") < 0.03);
    // Open collector: high via the pull-up, low through RON (20 Ω).
    assert!((op(circuit(3.0, 1.0), "out") - 5.0).abs() < 1e-6);
    let low = op(circuit(2.0, 1.0), "out");
    assert!((low - 5.0 * 20.0 / 10_020.0).abs() < 1e-4, "{low}");
}

#[test]
fn regulator_regulates_drops_out_and_limits() {
    let reg = |vin: f64, load: f64| {
        op(
            vec![
                dc("VIN", "in", vin),
                ElementSpec::Regulator {
                    id: "U1".into(),
                    input: "in".into(),
                    out: "out".into(),
                    gnd: "0".into(),
                    model: ModelParams::new(),
                },
                r("RL", "out", "0", load),
            ],
            "out",
        )
    };
    // 12 V in, 100 mA load: 5 V less 0.1 A × 10 mΩ.
    assert!((reg(12.0, 50.0) - (5.0 - 0.1 * 0.01)).abs() < 1e-4);
    // 6 V in: dropout, out = 6 − 2 V.
    assert!((reg(6.0, 50.0) - 4.0).abs() < 0.01);
    // 1 Ω load: current limited to IMAX = 1 A.
    let limited = reg(12.0, 1.0);
    assert!((limited - 1.0).abs() < 0.02, "{limited}");
}

/// Astable 555 (trigger tied to threshold) on `vcc`.
fn astable(vcc: f64, ra: f64, rb: f64, cap: f64, given: &[(&str, f64)]) -> Vec<ElementSpec> {
    vec![
        dc("VCC", "vcc", vcc),
        r("RA", "vcc", "dis", ra),
        r("RB", "dis", "thr", rb),
        c("C1", "thr", "0", cap),
        ElementSpec::Timer555 {
            id: "U1".into(),
            gnd: "0".into(),
            trig: "thr".into(),
            out: "out".into(),
            reset: "vcc".into(),
            ctrl: "ctrl".into(),
            thr: "thr".into(),
            dis: "dis".into(),
            vcc: "vcc".into(),
            model: model(given),
        },
        c("CC", "ctrl", "0", 10e-9),
    ]
}

#[test]
fn timer555_astable_has_an_operating_point_and_oscillates_at_any_supply() {
    // There is no stable DC state; the operating point must still converge.
    let cmos = [
        ("RDIV", 100e3),
        ("VOH_DROP", 0.1),
        ("ROUT", 30.0),
        ("RDIS", 20.0),
    ];
    for vcc in [5.0, 9.0, 12.0, 15.0] {
        for given in [&[][..], &cmos[..]] {
            let thr = op(astable(vcc, 1e3, 10e3, 10e-9, given), "thr");
            assert!(thr > 0.0 && thr < vcc, "vcc {vcc}: thr {thr}");
            let res = tran(astable(vcc, 1e3, 10e3, 10e-9, given), 0.5e-3, 0.5e-6);
            let t1 = crossing(&res, "out", vcc / 2.0, 0.1e-3).expect("oscillates");
            assert!(
                crossing(&res, "out", vcc / 2.0, t1 + 1e-6).is_some(),
                "vcc {vcc}"
            );
        }
    }
}

#[test]
fn timer555_astable_frequency_matches_datasheet_formula() {
    let (ra, rb, cap) = (1e3, 10e3, 10e-9);
    let e = vec![
        dc("VCC", "vcc", 5.0),
        r("RA", "vcc", "dis", ra),
        r("RB", "dis", "thr", rb),
        c("C1", "thr", "0", cap),
        ElementSpec::Timer555 {
            id: "U1".into(),
            gnd: "0".into(),
            trig: "thr".into(),
            out: "out".into(),
            reset: "vcc".into(),
            ctrl: "ctrl".into(),
            thr: "thr".into(),
            dis: "dis".into(),
            vcc: "vcc".into(),
            model: ModelParams::new(),
        },
        c("CC", "ctrl", "0", 10e-9),
    ];
    let res = tran(e, 1e-3, 0.2e-6);
    // Period between rising edges after the first (longer) cycle.
    let t1 = crossing(&res, "out", 1.65, 0.2e-3).unwrap();
    let t2 = crossing(&res, "out", 1.65, t1 + 1e-6).unwrap();
    let t3 = crossing(&res, "out", 1.65, t2 + 1e-6).unwrap();
    let period = (t3 - t1) / 2.0;
    // Datasheet formula (ideal discharge transistor).
    let datasheet = std::f64::consts::LN_2 * (ra + 2.0 * rb) * cap;
    assert!(
        (period / datasheet - 1.0).abs() < 0.03,
        "period {period:.4e} vs {datasheet:.4e}"
    );
    // Exact for this model: the low phase discharges towards the saturated
    // discharge pin, RDIS·(VCC/RA + cap current) ≈ 78 mV, not 0 V.
    let (v1, v2, vd): (f64, f64, f64) = (5.0 / 3.0, 10.0 / 3.0, 0.078);
    let high = (ra + rb) * cap * ((5.0 - v1) / (5.0 - v2)).ln();
    let low = rb * cap * ((v2 - vd) / (v1 - vd)).ln();
    let exact = high + low;
    assert!(
        (period / exact - 1.0).abs() < 0.005,
        "period {period:.4e} vs {exact:.4e}"
    );
    // High level: VCC − 1.7 V; low near ground.
    let out = &res.node_voltages["out"];
    let max = out.iter().copied().fold(f64::MIN, f64::max);
    assert!((max - 3.3).abs() < 0.05, "high {max}");
    assert!(out.iter().copied().fold(f64::MAX, f64::min) < 0.05);
}

#[test]
fn timer555_first_period_is_longer_when_powered_on_from_zero() {
    let (ra, rb, cap) = (1e3, 10e3, 10e-9);
    let p = TranParams {
        tstop: 0.5e-3,
        tstep: 0.2e-6,
        max_step: Some(0.2e-6),
        method: Method::Trapezoidal,
        tolerances: Tolerances::default(),
        start: Start::Zero,
    };
    let net = Netlist {
        elements: astable(5.0, ra, rb, cap, &[]),
    };
    let res = transient::run(&net, &p).unwrap();
    assert!(res.node_voltages["thr"][0].abs() < 1e-6);
    // The output goes high at power-on and falls when the timing capacitor,
    // charging from 0 V instead of 1/3 VCC, reaches the control voltage:
    // ln 3·(RA+RB)·C ≈ 1.1·(RA+RB)·C with a settled control pin, against
    // ln 2·(RA+RB)·C for every later high phase. Here the control pin also
    // starts at 0 V: CC charges towards 2/3 VCC through RDIV ∥ 2·RDIV.
    let (t, out) = (&res.time, &res.node_voltages["out"]);
    let fall = (1..t.len())
        .find(|&k| out[k - 1] >= 2.5 && out[k] < 2.5)
        .map(|k| t[k])
        .expect("output falls");
    let ideal = 3f64.ln() * (ra + rb) * cap;
    let (tau_thr, tau_ctrl) = ((ra + rb) * cap, 5e3 * 10e3 / 15e3 * 10e-9);
    let gap =
        |t: f64| 5.0 * (1.0 - (-t / tau_thr).exp()) - 10.0 / 3.0 * (1.0 - (-t / tau_ctrl).exp());
    let (mut lo, mut hi) = (0.5 * ideal, ideal);
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        if gap(mid) < 0.0 {
            lo = mid
        } else {
            hi = mid
        }
    }
    assert!(
        (fall / lo - 1.0).abs() < 0.01,
        "first high {fall:.4e} vs {lo:.4e}"
    );
    assert!(
        fall > 0.9 * ideal,
        "first high {fall:.4e} vs ln 3 formula {ideal:.4e}"
    );
    let rise = crossing(&res, "out", 2.5, fall).expect("oscillates");
    let fall2 = (1..t.len())
        .find(|&k| t[k] > rise && out[k - 1] >= 2.5 && out[k] < 2.5)
        .map(|k| t[k])
        .unwrap();
    let later = std::f64::consts::LN_2 * (ra + rb) * cap;
    assert!(
        ((fall2 - rise) / later - 1.0).abs() < 0.05,
        "later high {:.4e}",
        fall2 - rise
    );
}

/// Mean period and duty of `out` over the rising edges after `after`.
fn period_and_duty(res: &transient::TranResult, level: f64, after: f64) -> (f64, f64) {
    let rising: Vec<f64> = std::iter::successors(crossing(res, "out", level, after), |&t| {
        crossing(res, "out", level, t + 1e-9)
    })
    .collect();
    assert!(rising.len() >= 3, "no oscillation: rising edges {rising:?}");
    let n = rising.len() - 1;
    let period = (rising[n] - rising[0]) / n as f64;
    // Falling edge: `out` crosses `level` downwards inside the first period.
    let (t, v) = (&res.time, &res.node_voltages["out"]);
    let fall = (1..t.len())
        .find(|&k| t[k] > rising[0] && v[k - 1] >= level && v[k] < level)
        .map(|k| t[k])
        .unwrap();
    (period, (fall - rising[0]) / period)
}

#[test]
fn timer555_astable_with_large_timing_resistors() {
    // Large RA/RB give a small timing current: the threshold must still trip.
    for (ra, rb) in [(10e3, 47e3), (4.7e3, 22e3)] {
        for cap in [1e-9, 10e-9, 100e-9] {
            let datasheet = 1.44 / ((ra + 2.0 * rb) * cap);
            let period = 1.0 / datasheet;
            let res = tran(astable(9.0, ra, rb, cap, &[]), 6.0 * period, period / 400.0);
            let (t, duty) = period_and_duty(&res, 4.5, 1.5 * period);
            let case = format!("RA {ra} RB {rb} C {cap}: period {t:.4e} vs {period:.4e}");
            assert!((t / period - 1.0).abs() < 0.03, "{case}");
            let want = (ra + rb) / (ra + 2.0 * rb);
            assert!((duty - want).abs() < 0.02, "{case}: duty {duty} vs {want}");
        }
    }
}

#[test]
fn timer555_monostable_pulse_width_with_large_resistor() {
    // Monostable: R from vcc to thr/dis, C to ground, trigger pulsed low.
    for (res_t, cap) in [(100e3, 10e-9), (1e6, 1e-9), (1e6, 10e-9)] {
        let width = 1.1 * res_t * cap;
        let trig = Source::Wave(Waveform::Pulse {
            v1: 9.0,
            v2: 0.0,
            delay: 0.1 * width,
            rise: 1e-9,
            fall: 1e-9,
            width: 0.01 * width,
            period: 0.0,
        });
        let e = vec![
            dc("VCC", "vcc", 9.0),
            v("VT", "trig", "0", trig),
            r("R1", "vcc", "thr", res_t),
            c("C1", "thr", "0", cap),
            ElementSpec::Timer555 {
                id: "U1".into(),
                gnd: "0".into(),
                trig: "trig".into(),
                out: "out".into(),
                reset: "vcc".into(),
                ctrl: "ctrl".into(),
                thr: "thr".into(),
                dis: "thr".into(),
                vcc: "vcc".into(),
                model: ModelParams::new(),
            },
            c("CC", "ctrl", "0", 10e-9),
        ];
        let res = tran(e, 2.0 * width, width / 400.0);
        let rise = crossing(&res, "out", 4.5, 0.0).expect("triggered");
        let (t, v) = (&res.time, &res.node_voltages["out"]);
        let fall = (1..t.len())
            .find(|&k| t[k] > rise && v[k - 1] >= 4.5 && v[k] < 4.5)
            .map(|k| t[k])
            .unwrap_or_else(|| panic!("R {res_t} C {cap}: pulse never ends"));
        let got = fall - rise;
        assert!(
            (got / width - 1.0).abs() < 0.03,
            "R {res_t} C {cap}: width {got:.4e} vs {width:.4e}"
        );
    }
}
