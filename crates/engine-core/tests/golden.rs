//! Golden tests: the engine against ngspice.
//!
//! Each case is defined once, here, as an engine netlist. The ngspice deck is
//! generated from the same netlist (`engine_core::spice`), so the two
//! simulators always see the same circuit.
//!
//! - `cargo test --test golden` compares the engine with the stored ngspice
//!   results in `tests/golden/*.csv` (no ngspice needed).
//! - `cargo test --test golden -- --ignored regenerate` re-runs ngspice
//!   (binary from `$NGSPICE` or `ngspice` on `PATH`) and rewrites the CSVs.
//! - `DUMP=<case> cargo test --test golden -- --nocapture` also prints that
//!   case's first probe, engine next to ngspice, for debugging.
//!
//! The reference runs use tight ngspice tolerances; the engine runs with its
//! defaults, i.e. what a user gets. The comparison error budget per case is
//! `rel * (signal range) + abs`.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;

use engine_core::analysis::dc;
use engine_core::analysis::transient::{self, Method, TranParams};
use engine_core::spice::{import, node_name, to_spice};
use engine_core::{Circuit, ElementSpec, ModelParams, Netlist, Source, Tolerances, Waveform};

enum Analysis {
    Op,
    Tran {
        tstop: f64,
        tstep: f64,
        method: Method,
    },
}

struct Case {
    name: &'static str,
    /// SPICE text for cases that test the importer: ngspice runs it as
    /// written, the engine runs what `spice::import` makes of it.
    source: Option<&'static str>,
    netlist: Netlist,
    analysis: Analysis,
    probes: &'static [&'static str],
    /// Allowed error: `rel * range + abs` (volts).
    rel: f64,
    abs: f64,
}

// ---- netlist builders ------------------------------------------------------

/// Small-signal NPN with the full set of supported Gummel–Poon effects
/// (values typical of a 2N3904-class part).
const NPN: &[(&str, f64)] = &[
    ("IS", 6.734e-15),
    ("BF", 416.4),
    ("VAF", 74.03),
    ("NE", 1.259),
    ("ISE", 6.734e-15),
    ("IKF", 66.78e-3),
    ("BR", 0.7371),
    ("NC", 2.0),
    ("RC", 1.0),
    ("RB", 10.0),
    ("CJC", 3.638e-12),
    ("MJC", 0.3085),
    ("VJC", 0.75),
    ("CJE", 4.493e-12),
    ("MJE", 0.2593),
    ("VJE", 0.75),
    ("TR", 239.5e-9),
    ("TF", 301.2e-12),
    ("ITF", 0.4),
    ("VTF", 4.0),
    ("XTF", 2.0),
];

/// Small-signal PNP (2N3906-class values) with reverse Early voltage and XCJC < 1.
const PNP: &[(&str, f64)] = &[
    ("IS", 1.41e-15),
    ("BF", 180.7),
    ("VAF", 18.7),
    ("VAR", 30.0),
    ("IKF", 80e-3),
    ("BR", 4.977),
    ("RC", 2.5),
    ("RB", 10.0),
    ("RE", 0.5),
    ("CJC", 9.728e-12),
    ("MJC", 0.5776),
    ("XCJC", 0.6),
    ("CJE", 8.063e-12),
    ("MJE", 0.3677),
    ("TR", 33.42e-9),
    ("TF", 179.3e-12),
];

/// Level-1 NMOS with body effect and every capacitance (Meyer gate charge
/// from TOX, overlaps, bulk junctions).
const NMOS: &[(&str, f64)] = &[
    ("VTO", 0.8),
    ("KP", 60e-6),
    ("GAMMA", 0.5),
    ("PHI", 0.7),
    ("LAMBDA", 0.03),
    ("TOX", 20e-9),
    ("CGSO", 2e-10),
    ("CGDO", 2e-10),
    ("CGBO", 1e-10),
    ("CBD", 20e-15),
    ("CBS", 20e-15),
    ("RD", 10.0),
    ("RS", 10.0),
    ("W", 20e-6),
    ("L", 2e-6),
];

/// Level-1 PMOS matching [`NMOS`].
const PMOS: &[(&str, f64)] = &[
    ("VTO", -0.9),
    ("KP", 25e-6),
    ("GAMMA", 0.6),
    ("PHI", 0.7),
    ("LAMBDA", 0.05),
    ("TOX", 20e-9),
    ("CGSO", 2e-10),
    ("CGDO", 2e-10),
    ("CBD", 40e-15),
    ("CBS", 40e-15),
    ("W", 40e-6),
    ("L", 2e-6),
];

/// N-channel JFET (2N5457-class) with a non-default doping tail B.
const NJF: &[(&str, f64)] = &[
    ("VTO", -1.8),
    ("BETA", 1.3e-3),
    ("LAMBDA", 2.3e-3),
    ("B", 0.8),
    ("RD", 1.0),
    ("RS", 1.0),
    ("CGS", 4.4e-12),
    ("CGD", 4.4e-12),
    ("IS", 1e-14),
];

/// A 5.1 V zener (5 mA test current) with a little series resistance.
const ZENER: &[(&str, f64)] = &[
    ("IS", 1e-14),
    ("N", 1.2),
    ("RS", 1.0),
    ("BV", 5.1),
    ("IBV", 5e-3),
];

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
fn l(id: &str, a: &str, b: &str, henries: f64) -> ElementSpec {
    ElementSpec::Inductor {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        henries,
    }
}
fn d(id: &str, anode: &str, cathode: &str, is: f64, n: f64) -> ElementSpec {
    ElementSpec::Diode {
        id: id.into(),
        anode: anode.into(),
        cathode: cathode.into(),
        model: ModelParams::from([("IS".into(), is), ("N".into(), n)]),
    }
}
/// Diode with arbitrary SPICE model parameters.
fn dm(id: &str, anode: &str, cathode: &str, model: &[(&str, f64)]) -> ElementSpec {
    ElementSpec::Diode {
        id: id.into(),
        anode: anode.into(),
        cathode: cathode.into(),
        model: model.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect(),
    }
}
fn q(id: &str, [c, b, e]: [&str; 3], pnp: bool, model: &[(&str, f64)]) -> ElementSpec {
    ElementSpec::Bjt {
        id: id.into(),
        c: c.into(),
        b: b.into(),
        e: e.into(),
        pnp,
        model: model.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect(),
    }
}
fn model(given: &[(&str, f64)]) -> ModelParams {
    given.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect()
}
fn m(id: &str, [d, g, s, b]: [&str; 4], pmos: bool, given: &[(&str, f64)]) -> ElementSpec {
    ElementSpec::Mosfet {
        id: id.into(),
        d: d.into(),
        g: g.into(),
        s: s.into(),
        b: b.into(),
        pmos,
        model: model(given),
    }
}
fn j(id: &str, [d, g, s]: [&str; 3], given: &[(&str, f64)]) -> ElementSpec {
    ElementSpec::Jfet {
        id: id.into(),
        d: d.into(),
        g: g.into(),
        s: s.into(),
        pjf: false,
        model: model(given),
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
fn i(id: &str, from: &str, to: &str, amps: Source) -> ElementSpec {
    ElementSpec::CurrentSource {
        id: id.into(),
        from: from.into(),
        to: to.into(),
        amps,
    }
}
fn pulse(v1: f64, v2: f64, delay: f64, edge: f64, width: f64, period: f64) -> Source {
    Source::Wave(Waveform::Pulse {
        v1,
        v2,
        delay,
        rise: edge,
        fall: edge,
        width,
        period,
    })
}
fn sine(offset: f64, amplitude: f64, freq: f64) -> Source {
    Source::Wave(Waveform::Sine {
        offset,
        amplitude,
        freq,
        delay: 0.0,
        damping: 0.0,
        phase: 0.0,
    })
}
fn behavioral(id: &str, pos: &str, neg: &str, voltage: bool, expr: &str) -> ElementSpec {
    let (id, pos, neg, expr) = (id.into(), pos.into(), neg.into(), expr.into());
    if voltage {
        ElementSpec::BehavioralVoltage { id, pos, neg, expr }
    } else {
        ElementSpec::BehavioralCurrent { id, pos, neg, expr }
    }
}
fn net(elements: Vec<ElementSpec>) -> Netlist {
    Netlist { elements }
}

/// A case whose netlist is the import of `source`.
fn imported(
    name: &'static str,
    source: &'static str,
    analysis: Analysis,
    probes: &'static [&'static str],
) -> Case {
    let lib = import(source);
    assert!(
        lib.warnings.iter().all(|w| w.contains("ignored")),
        "{name}: {:?}",
        lib.warnings
    );
    Case {
        name,
        source: Some(source),
        netlist: net(lib.elements),
        analysis,
        probes,
        rel: 1e-3,
        abs: 1e-4,
    }
}

const IMPORT_LIBRARY: &str = "\
.param vcc=9 rb=100k
.model QN NPN(IS=1e-14 BF=150 VAF=80 CJE=2p CJC=1p Iave=200m Vpk=40)
.model DZ D(IS=1e-14 N=1.1 BV=4.7 IBV=5m RS=2)
.subckt darl c b e
Q1 c b m QN
Q2 c m e QN 2
R1 m e 20k
.ends darl
.subckt bias top out PARAMS: ratio=0.5 rtot=100k
R1 top out {rtot*(1-ratio)}
R2 out 0 {rtot*ratio}
.ends bias
V1 vcc 0 {vcc}
X1 vcc b bias ratio=0.2 rtot={rb}
X2 vcc b e darl
RE e 0 1k
D1 0 z DZ
RZ vcc z 1k
";

const IMPORT_BEHAVIORAL: &str = "\
.param f0=1k amp=2
V1 in 0 SIN(0 {amp} {f0})
R0 in 0 1k
E1 sq 0 VALUE={tanh(3*V(in))}
B1 out 0 V={V(sq)*amp + 0.1*sin(2*pi*3*f0*time)}
G1 0 y in 0 1m
RY y 0 2k
R1 out x 1k
C1 x 0 1u
";

fn cases() -> Vec<Case> {
    let rc = |method| Case {
        source: None,
        name: if method == Method::Trapezoidal {
            "tran_rc_pulse_trap"
        } else {
            "tran_rc_pulse_gear2"
        },
        netlist: net(vec![
            v("V1", "in", "0", pulse(0.0, 5.0, 1e-4, 1e-6, 2e-3, 4e-3)),
            r("R1", "in", "out", 1e3),
            c("C1", "out", "0", 1e-6),
        ]),
        analysis: Analysis::Tran {
            tstop: 8e-3,
            tstep: 1e-5,
            method,
        },
        probes: &["out"],
        rel: 1e-3,
        abs: 1e-4,
    };
    let rlc = |method| Case {
        source: None,
        name: if method == Method::Trapezoidal {
            "tran_rlc_ring_trap"
        } else {
            "tran_rlc_ring_gear2"
        },
        netlist: net(vec![
            v("V1", "in", "0", pulse(0.0, 1.0, 1e-5, 1e-7, 1.0, 0.0)),
            r("R1", "in", "a", 10.0),
            l("L1", "a", "out", 1e-3),
            c("C1", "out", "0", 1e-6),
        ]),
        analysis: Analysis::Tran {
            tstop: 2e-3,
            tstep: 2e-6,
            method,
        },
        probes: &["out", "a"],
        rel: 3e-3,
        abs: 1e-4,
    };
    vec![
        Case {
            name: "op_divider",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", Source::Dc(12.0)),
                r("R1", "in", "out", 10e3),
                r("R2", "out", "0", 5e3),
            ]),
            analysis: Analysis::Op,
            probes: &["in", "out"],
            rel: 0.0,
            abs: 1e-9,
        },
        Case {
            name: "op_diode",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", Source::Dc(5.0)),
                r("R1", "in", "d", 1e3),
                d("D1", "d", "0", 1e-14, 1.0),
            ]),
            analysis: Analysis::Op,
            probes: &["d"],
            rel: 0.0,
            abs: 1e-4,
        },
        Case {
            name: "op_diode_chain",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", Source::Dc(3.0)),
                r("R1", "in", "a", 100.0),
                d("D1", "a", "b", 1e-12, 1.8),
                d("D2", "b", "0", 1e-14, 1.0),
                r("R2", "b", "0", 2e3),
            ]),
            analysis: Analysis::Op,
            probes: &["a", "b"],
            rel: 0.0,
            abs: 1e-4,
        },
        Case {
            name: "op_zener",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", Source::Dc(12.0)),
                r("R1", "in", "z", 1e3),
                dm("DZ", "0", "z", ZENER),
            ]),
            analysis: Analysis::Op,
            probes: &["z"],
            rel: 0.0,
            abs: 1e-4,
        },
        Case {
            name: "op_npn_bias",
            source: None,
            netlist: net(vec![
                v("VCC", "vcc", "0", Source::Dc(12.0)),
                r("R1", "vcc", "b", 47e3),
                r("R2", "b", "0", 10e3),
                r("RC", "vcc", "c", 4.7e3),
                r("RE", "e", "0", 1e3),
                q("Q1", ["c", "b", "e"], false, NPN),
            ]),
            analysis: Analysis::Op,
            probes: &["b", "c", "e"],
            rel: 0.0,
            abs: 1e-4,
        },
        Case {
            name: "op_pnp_bias",
            source: None,
            netlist: net(vec![
                v("VCC", "vcc", "0", Source::Dc(10.0)),
                r("RE", "vcc", "e", 2e3),
                r("R1", "vcc", "b", 22e3),
                r("R2", "b", "0", 47e3),
                r("RC", "c", "0", 3e3),
                q("Q1", ["c", "b", "e"], true, PNP),
            ]),
            analysis: Analysis::Op,
            probes: &["b", "c", "e"],
            rel: 0.0,
            abs: 1e-4,
        },
        Case {
            name: "op_nmos_bias",
            source: None,
            netlist: net(vec![
                v("VDD", "vdd", "0", Source::Dc(10.0)),
                r("R1", "vdd", "g", 200e3),
                r("R2", "g", "0", 100e3),
                r("RD", "vdd", "d", 4.7e3),
                r("RS", "s", "0", 1e3),
                m("M1", ["d", "g", "s", "0"], false, NMOS),
            ]),
            analysis: Analysis::Op,
            probes: &["d", "s"],
            rel: 0.0,
            abs: 1e-4,
        },
        Case {
            name: "op_jfet_self_bias",
            source: None,
            netlist: net(vec![
                v("VDD", "vdd", "0", Source::Dc(12.0)),
                r("RG", "g", "0", 1e6),
                r("RD", "vdd", "d", 3.3e3),
                r("RS", "s", "0", 680.0),
                j("J1", ["d", "g", "s"], NJF),
            ]),
            analysis: Analysis::Op,
            probes: &["d", "s"],
            rel: 0.0,
            abs: 1e-4,
        },
        Case {
            name: "op_controlled_sources",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", Source::Dc(2.0)),
                r("R1", "in", "0", 1e3),
                ElementSpec::Vcvs {
                    id: "E1".into(),
                    pos: "e".into(),
                    neg: "0".into(),
                    cpos: "in".into(),
                    cneg: "0".into(),
                    gain: 3.0,
                },
                r("RE", "e", "0", 2e3),
                ElementSpec::Vccs {
                    id: "G1".into(),
                    pos: "0".into(),
                    neg: "g".into(),
                    cpos: "in".into(),
                    cneg: "0".into(),
                    gain: 2e-3,
                },
                r("RG", "g", "0", 1e3),
                // Zero-volt sense source: its current controls F1 and H1.
                v("VS", "e", "s", Source::Dc(0.0)),
                r("RS", "s", "0", 3e3),
                ElementSpec::Cccs {
                    id: "F1".into(),
                    pos: "0".into(),
                    neg: "f".into(),
                    control: "VS".into(),
                    gain: 2.0,
                },
                r("RF", "f", "0", 500.0),
                ElementSpec::Ccvs {
                    id: "H1".into(),
                    pos: "h".into(),
                    neg: "0".into(),
                    control: "VS".into(),
                    gain: 1e3,
                },
                r("RH", "h", "0", 1e3),
            ]),
            analysis: Analysis::Op,
            probes: &["e", "g", "f", "h"],
            rel: 0.0,
            abs: 1e-9,
        },
        imported(
            "op_import_library",
            IMPORT_LIBRARY,
            Analysis::Op,
            &["b", "e", "z"],
        ),
        imported(
            "tran_import_behavioral",
            IMPORT_BEHAVIORAL,
            Analysis::Tran {
                tstop: 3e-3,
                tstep: 1e-6,
                method: Method::Trapezoidal,
            },
            &["x", "out", "y"],
        ),
        rc(Method::Trapezoidal),
        rc(Method::Gear2),
        Case {
            name: "tran_rl_step",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", pulse(0.0, 10.0, 0.0, 1e-6, 5e-4, 1e-3)),
                r("R1", "in", "a", 100.0),
                l("L1", "a", "0", 10e-3),
            ]),
            analysis: Analysis::Tran {
                tstop: 2e-3,
                tstep: 2e-6,
                method: Method::Trapezoidal,
            },
            probes: &["a"],
            rel: 5e-4,
            abs: 1e-4,
        },
        rlc(Method::Trapezoidal),
        rlc(Method::Gear2),
        Case {
            name: "tran_halfwave_rectifier",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", sine(0.0, 10.0, 50.0)),
                d("D1", "in", "out", 1e-14, 1.0),
                r("R1", "out", "0", 1e3),
                c("C1", "out", "0", 100e-6),
            ]),
            analysis: Analysis::Tran {
                tstop: 60e-3,
                tstep: 2e-5,
                method: Method::Trapezoidal,
            },
            probes: &["out"],
            rel: 5e-4,
            abs: 1e-4,
        },
        Case {
            name: "tran_zener_clip",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", sine(0.0, 10.0, 1e3)),
                r("R1", "in", "out", 1e3),
                dm("DZ", "0", "out", ZENER),
            ]),
            analysis: Analysis::Tran {
                tstop: 2e-3,
                tstep: 1e-6,
                method: Method::Trapezoidal,
            },
            probes: &["out"],
            rel: 5e-4,
            abs: 1e-4,
        },
        Case {
            name: "tran_diode_recovery",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", pulse(5.0, -5.0, 1e-6, 1e-9, 2e-6, 4e-6)),
                r("R1", "in", "out", 1e3),
                dm(
                    "D1",
                    "out",
                    "0",
                    &[
                        ("IS", 1e-12),
                        ("N", 1.8),
                        ("RS", 2.0),
                        ("CJO", 5e-12),
                        ("VJ", 0.7),
                        ("M", 0.4),
                        ("TT", 100e-9),
                    ],
                ),
            ]),
            analysis: Analysis::Tran {
                tstop: 8e-6,
                tstep: 2e-9,
                method: Method::Trapezoidal,
            },
            probes: &["out"],
            // The snap-off at the end of recovery lasts ~10 ns; at default step
            // control the engine resolves it slightly later (max error ~19 mV,
            // falling to ~6 mV with maxStep = 0.2 ns), so the model itself agrees.
            rel: 4e-3,
            abs: 1e-3,
        },
        Case {
            name: "tran_npn_amplifier",
            source: None,
            netlist: net(vec![
                v("VCC", "vcc", "0", Source::Dc(12.0)),
                v("VIN", "in", "0", sine(0.0, 20e-3, 1e3)),
                c("CIN", "in", "b", 10e-6),
                r("R1", "vcc", "b", 47e3),
                r("R2", "b", "0", 10e3),
                r("RC", "vcc", "c", 4.7e3),
                r("RE", "e", "0", 1e3),
                c("CE", "e", "0", 100e-6),
                c("COUT", "c", "out", 10e-6),
                r("RL", "out", "0", 10e3),
                q("Q1", ["c", "b", "e"], false, NPN),
            ]),
            analysis: Analysis::Tran {
                tstop: 3e-3,
                tstep: 1e-6,
                method: Method::Trapezoidal,
            },
            probes: &["c", "out"],
            rel: 1e-3,
            abs: 1e-3,
        },
        Case {
            name: "tran_npn_switch",
            source: None,
            netlist: net(vec![
                v("VCC", "vcc", "0", Source::Dc(5.0)),
                v("VIN", "in", "0", pulse(0.0, 5.0, 1e-6, 10e-9, 3e-6, 8e-6)),
                r("RB", "in", "b", 2.2e3),
                r("RC", "vcc", "c", 1e3),
                q("Q1", ["c", "b", "0"], false, NPN),
            ]),
            analysis: Analysis::Tran {
                tstop: 10e-6,
                tstep: 5e-9,
                method: Method::Trapezoidal,
            },
            probes: &["b", "c"],
            // The error peaks on the collector's ~100 V/µs turn-off edge,
            // where a 0.3 ns shift in the 3.4 µs storage time (1e-4 relative,
            // what reltol 1e-3 allows) reads as ~30 mV. With reltol 1e-5 it
            // falls to 4 mV, so this is step accuracy, not the model.
            rel: 8e-3,
            abs: 2e-3,
        },
        Case {
            name: "tran_cmos_inverter",
            source: None,
            netlist: net(vec![
                v("VDD", "vdd", "0", Source::Dc(5.0)),
                v("VIN", "in", "0", pulse(0.0, 5.0, 2e-9, 1e-9, 10e-9, 24e-9)),
                m("MN", ["out", "in", "0", "0"], false, NMOS),
                m("MP", ["out", "in", "vdd", "vdd"], true, PMOS),
                c("CL", "out", "0", 100e-15),
            ]),
            analysis: Analysis::Tran {
                tstop: 50e-9,
                tstep: 20e-12,
                method: Method::Trapezoidal,
            },
            probes: &["out"],
            rel: 2e-3,
            abs: 1e-3,
        },
        Case {
            name: "tran_jfet_amplifier",
            source: None,
            netlist: net(vec![
                v("VDD", "vdd", "0", Source::Dc(12.0)),
                v("VIN", "in", "0", sine(0.0, 50e-3, 10e3)),
                c("CIN", "in", "g", 1e-6),
                r("RG", "g", "0", 1e6),
                r("RD", "vdd", "d", 3.3e3),
                r("RS", "s", "0", 680.0),
                c("CS", "s", "0", 47e-6),
                j("J1", ["d", "g", "s"], NJF),
            ]),
            analysis: Analysis::Tran {
                tstop: 300e-6,
                tstep: 100e-9,
                method: Method::Trapezoidal,
            },
            probes: &["d"],
            rel: 1e-3,
            abs: 1e-3,
        },
        Case {
            name: "tran_transformer",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", sine(0.0, 10.0, 1e3)),
                r("R1", "in", "p", 1.0),
                l("L1", "p", "0", 10e-3),
                l("L2", "s", "0", 2.5e-3),
                ElementSpec::MutualInductance {
                    id: "K1".into(),
                    l1: "L1".into(),
                    l2: "L2".into(),
                    k: 0.98,
                },
                r("RL", "s", "0", 100.0),
            ]),
            analysis: Analysis::Tran {
                tstop: 3e-3,
                tstep: 1e-6,
                method: Method::Trapezoidal,
            },
            probes: &["p", "s"],
            rel: 1e-3,
            abs: 1e-3,
        },
        Case {
            name: "tran_crystal",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", sine(0.0, 1.0, 1e6)),
                r("R1", "in", "x", 1e3),
                ElementSpec::Crystal {
                    id: "Y1".into(),
                    a: "x".into(),
                    b: "0".into(),
                    rm: 50.0,
                    lm: 25.33e-3,
                    cm: 1e-12,
                    c0: 5e-12,
                },
            ]),
            analysis: Analysis::Tran {
                tstop: 20e-6,
                tstep: 2e-9,
                method: Method::Trapezoidal,
            },
            probes: &["x"],
            rel: 2e-3,
            abs: 1e-3,
        },
        Case {
            name: "tran_behavioral",
            source: None,
            netlist: net(vec![
                v("V1", "in", "0", sine(0.0, 2.0, 1e3)),
                r("R0", "in", "0", 1e3),
                behavioral(
                    "B1",
                    "out",
                    "0",
                    true,
                    "2*tanh(V(in)) + 0.5*sin(2*pi*3k*time)",
                ),
                r("R1", "out", "x", 1e3),
                behavioral("B2", "x", "0", false, "1m*V(x)^2 + 0.5*I(V1)"),
                c("C1", "x", "0", 1e-6),
            ]),
            analysis: Analysis::Tran {
                tstop: 3e-3,
                tstep: 1e-6,
                method: Method::Trapezoidal,
            },
            probes: &["out", "x"],
            rel: 1e-3,
            abs: 1e-3,
        },
        Case {
            name: "tran_pwl_rc",
            source: None,
            netlist: net(vec![
                v(
                    "V1",
                    "in",
                    "0",
                    Source::Wave(Waveform::Pwl {
                        points: vec![(0.0, 0.0), (1e-3, 3.0), (1.5e-3, 3.0), (2e-3, -1.0)],
                    }),
                ),
                r("R1", "in", "out", 2.2e3),
                c("C1", "out", "0", 220e-9),
            ]),
            analysis: Analysis::Tran {
                tstop: 3e-3,
                tstep: 5e-6,
                method: Method::Trapezoidal,
            },
            probes: &["out"],
            rel: 5e-4,
            abs: 1e-4,
        },
        Case {
            name: "tran_isrc_sine_rc",
            source: None,
            netlist: net(vec![
                i("I1", "0", "out", sine(0.0, 1e-3, 1e3)),
                r("R1", "out", "0", 1e3),
                c("C1", "out", "0", 0.1e-6),
            ]),
            analysis: Analysis::Tran {
                tstop: 3e-3,
                tstep: 2e-6,
                method: Method::Trapezoidal,
            },
            probes: &["out"],
            rel: 5e-4,
            abs: 1e-4,
        },
    ]
}

// ---- golden files ------------------------------------------------------------

fn golden_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden")
}

/// Rows of `[time, probe values...]` from a golden CSV.
fn read_golden(name: &str) -> Vec<Vec<f64>> {
    let path = golden_dir().join(format!("{name}.csv"));
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("{}: {e} (run the `regenerate` test)", path.display()));
    text.lines()
        .skip(1)
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.split(',').map(|v| v.trim().parse().unwrap()).collect())
        .collect()
}

// ---- engine side ---------------------------------------------------------------

/// Engine values at the golden time points: one row per time, one column per probe.
fn engine_rows(case: &Case, times: &[f64]) -> Vec<Vec<f64>> {
    match case.analysis {
        Analysis::Op => {
            let circuit = Circuit::compile(&case.netlist).unwrap();
            let s = dc::solve(&circuit, Tolerances::default()).unwrap();
            vec![case.probes.iter().map(|p| s.node_voltages[*p]).collect()]
        }
        Analysis::Tran {
            tstop,
            tstep,
            method,
        } => {
            let p = TranParams {
                tstop,
                tstep,
                max_step: None,
                method,
                tolerances: Tolerances::default(),
                start: Default::default(),
            };
            let res = transient::run(&case.netlist, &p).unwrap();
            times
                .iter()
                .map(|&t| {
                    case.probes
                        .iter()
                        .map(|n| res.voltage_at(n, t).unwrap())
                        .collect()
                })
                .collect()
        }
    }
}

/// Every case runs on the engine alone (no golden data needed); reports cost.
#[test]
fn engine_runs_every_case() {
    for case in cases() {
        let start = std::time::Instant::now();
        let points = match case.analysis {
            Analysis::Op => engine_rows(&case, &[0.0]).len(),
            Analysis::Tran {
                tstop,
                tstep,
                method,
            } => {
                let p = TranParams {
                    tstop,
                    tstep,
                    max_step: None,
                    method,
                    tolerances: Tolerances::default(),
                    start: Default::default(),
                };
                transient::run(&case.netlist, &p).unwrap().time.len()
            }
        };
        println!("{:<28} {points:>6} points {:?}", case.name, start.elapsed());
    }
}

#[test]
fn engine_matches_ngspice() {
    let mut report =
        String::from("\ncase                         probe  max error  budget     at t\n");
    let mut failures = Vec::new();
    for case in cases() {
        let golden = read_golden(case.name);
        let times: Vec<f64> = golden.iter().map(|row| row[0]).collect();
        let ours = engine_rows(&case, &times);
        for (k, probe) in case.probes.iter().enumerate() {
            let col: Vec<f64> = golden.iter().map(|row| row[k + 1]).collect();
            let (lo, hi) = col
                .iter()
                .fold((f64::MAX, f64::MIN), |(a, b), &v| (a.min(v), b.max(v)));
            let budget = case.rel * (hi - lo) + case.abs;
            let (at, err) = ours
                .iter()
                .zip(&col)
                .zip(&times)
                .map(|((row, g), &t)| (t, (row[k] - g).abs()))
                .fold((0.0, 0.0), |a, b| if b.1 > a.1 { b } else { a });
            if std::env::var("DUMP").is_ok_and(|d| d == case.name) {
                for ((row, g), t) in ours.iter().zip(&col).zip(&times).step_by(20) {
                    println!("{t:.4e} ours {:.5} ngspice {g:.5}", row[k]);
                }
            }
            let _ = writeln!(
                report,
                "{:<28} {:<6} {err:<10.3e} {budget:<10.3e} {at:.4e}",
                case.name, probe
            );
            if err > budget {
                failures.push(format!("{} {probe}: {err:.3e} > {budget:.3e}", case.name));
            }
        }
    }
    println!("{report}");
    assert!(failures.is_empty(), "outside budget: {failures:#?}");
}

// ---- ngspice side ------------------------------------------------------------

fn deck(case: &Case, data_file: &str) -> String {
    let vecs: Vec<String> = case
        .probes
        .iter()
        .map(|p| format!("v({})", node_name(p)))
        .collect();
    let vecs = vecs.join(" ");
    let body = case
        .source
        .map_or_else(|| to_spice(&case.netlist), str::to_owned);
    let mut s = format!("* {}\n{body}", case.name);
    // Reference run: tight tolerances (and, for transients, a small maximum step).
    s.push_str(".options reltol=1e-6 vntol=1e-9 abstol=1e-15\n");
    let control = match case.analysis {
        Analysis::Op => "op".to_string(),
        Analysis::Tran {
            tstop,
            tstep,
            method,
        } => {
            if method == Method::Gear2 {
                s.push_str(".options method=gear maxord=2\n");
            }
            s.push_str(".options trtol=1\n");
            format!(
                "tran {tstep:e} {tstop:e} 0 {:e}\nlinearize {vecs}",
                tstep / 10.0
            )
        }
    };
    let _ = write!(
        s,
        ".control\nset wr_singlescale\nset wr_vecnames\noption numdgt=15\n{control}\n\
         wrdata {data_file} {vecs}\nquit\n.endc\n.end\n"
    );
    s
}

#[test]
#[ignore = "needs ngspice; rewrites tests/golden"]
fn regenerate() {
    let ngspice = std::env::var("NGSPICE").unwrap_or_else(|_| "ngspice".into());
    let tmp = std::env::temp_dir().join("mcusim-golden");
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::create_dir_all(golden_dir()).unwrap();
    for case in cases() {
        let data_name = format!("{}.data", case.name);
        let data = tmp.join(&data_name);
        let _ = std::fs::remove_file(&data);
        let cir = tmp.join(format!("{}.cir", case.name));
        std::fs::write(&cir, deck(&case, &data_name)).unwrap();
        let out = Command::new(&ngspice)
            .current_dir(&tmp)
            .arg("-b")
            .arg(&cir)
            .output()
            .expect("failed to start ngspice");
        let text = std::fs::read_to_string(&data).unwrap_or_else(|_| {
            panic!(
                "{}: ngspice wrote no data\n{}",
                case.name,
                String::from_utf8_lossy(&out.stdout)
            )
        });
        let mut csv = format!("time,{}\n", case.probes.join(","));
        for line in text.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.is_empty() {
                continue;
            }
            // OP output has no scale column worth keeping: write time 0.
            let row = match case.analysis {
                Analysis::Op => std::iter::once("0")
                    .chain(cols[1..].iter().copied())
                    .collect::<Vec<_>>(),
                Analysis::Tran { .. } => cols,
            };
            csv.push_str(&row.join(","));
            csv.push('\n');
        }
        std::fs::write(golden_dir().join(format!("{}.csv", case.name)), csv).unwrap();
        std::fs::copy(&cir, golden_dir().join(format!("{}.cir", case.name))).unwrap();
    }
}
