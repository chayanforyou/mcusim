//! DC operating point by Modified Nodal Analysis and Newton–Raphson.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::newton::Newton;
use super::Tolerances;
use crate::circuit::Circuit;
use crate::device::States;
use crate::error::EngineError;
use crate::netlist::Netlist;

/// Result of a DC analysis.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DcSolution {
    /// Voltage of every non-ground node, in volts.
    pub node_voltages: BTreeMap<String, f64>,
    /// Current through every element that owns a branch unknown, in amperes
    /// (positive = from the first/`pos` terminal through the element).
    pub branch_currents: BTreeMap<String, f64>,
}

impl DcSolution {
    pub(crate) fn from_unknowns(circuit: &Circuit, x: &[f64]) -> Self {
        Self {
            node_voltages: circuit
                .node_names
                .iter()
                .cloned()
                .zip(x.iter().copied())
                .collect(),
            branch_currents: circuit
                .branch_unknowns()
                .map(|(id, k)| (id.to_owned(), x[k]))
                .collect(),
        }
    }
}

/// Solve the DC operating point of a netlist with default tolerances.
/// Digital parts settle with the analog circuit (see [`crate::digital`]).
pub fn operating_point(netlist: &Netlist) -> Result<DcSolution, EngineError> {
    if netlist.has_logic() {
        let p = super::transient::TranParams {
            tstop: 1.0,
            tstep: 1.0,
            max_step: None,
            method: Default::default(),
            tolerances: Tolerances::default(),
            start: super::transient::Start::OperatingPoint,
        };
        let m = crate::digital::Mixed::new(netlist, &p)?;
        return Ok(DcSolution::from_unknowns(
            m.circuit(),
            m.transient().solution(),
        ));
    }
    let circuit = Circuit::compile(netlist)?;
    solve(&circuit, Tolerances::default())
}

/// Solve the DC operating point of a compiled circuit.
pub fn solve(circuit: &Circuit, tol: Tolerances) -> Result<DcSolution, EngineError> {
    let mut states = circuit.new_states();
    let x = settled_operating_point(circuit, &mut Newton::new(circuit, tol), &mut states)?;
    Ok(DcSolution::from_unknowns(circuit, &x))
}

/// Most times a relay contact may flip while the operating point settles.
const MAX_SETTLE: usize = 8;

/// Operating point, re-solved while devices change their inputs in response
/// (a relay pulling in). A circuit that keeps flipping (a relay that cuts its
/// own coil) is left at its last solution.
pub(crate) fn settled_operating_point(
    circuit: &Circuit,
    newton: &mut Newton<'_>,
    states: &mut States,
) -> Result<Vec<f64>, EngineError> {
    let mut x = newton.operating_point(states)?;
    for _ in 0..MAX_SETTLE {
        if !circuit.after_step(&x, states) {
            break;
        }
        x = newton.operating_point(states)?;
    }
    Ok(x)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::netlist::{ElementSpec, ModelParams};
    use crate::waveform::Source;

    fn r(id: &str, a: &str, b: &str, ohms: f64) -> ElementSpec {
        ElementSpec::Resistor {
            id: id.into(),
            a: a.into(),
            b: b.into(),
            ohms,
        }
    }

    fn v(id: &str, pos: &str, neg: &str, volts: f64) -> ElementSpec {
        ElementSpec::VoltageSource {
            id: id.into(),
            pos: pos.into(),
            neg: neg.into(),
            volts: Source::Dc(volts),
        }
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9 * (1.0 + b.abs())
    }

    #[test]
    fn resistor_divider() {
        let net = Netlist {
            elements: vec![
                v("V1", "in", "gnd", 12.0),
                r("R1", "in", "out", 10_000.0),
                r("R2", "out", "0", 5_000.0),
            ],
        };
        let s = operating_point(&net).unwrap();
        assert!(close(s.node_voltages["in"], 12.0));
        assert!(close(s.node_voltages["out"], 4.0));
        // 0.8 mA flows out of V1's + terminal, i.e. -0.8 mA through it pos->neg.
        assert!(close(s.branch_currents["V1"], -0.8e-3));
    }

    #[test]
    fn current_source_into_resistor() {
        let net = Netlist {
            elements: vec![
                ElementSpec::CurrentSource {
                    id: "I1".into(),
                    from: "0".into(),
                    to: "n".into(),
                    amps: Source::Dc(2e-3),
                },
                r("R1", "n", "0", 1_000.0),
            ],
        };
        assert!(close(
            operating_point(&net).unwrap().node_voltages["n"],
            2.0
        ));
    }

    #[test]
    fn capacitor_open_inductor_short() {
        let net = Netlist {
            elements: vec![
                v("V1", "a", "0", 10.0),
                ElementSpec::Inductor {
                    id: "L1".into(),
                    a: "a".into(),
                    b: "b".into(),
                    henries: 1e-3,
                },
                r("R1", "b", "c", 1_000.0),
                ElementSpec::Capacitor {
                    id: "C1".into(),
                    a: "c".into(),
                    b: "0".into(),
                    farads: 1e-6,
                },
                r("R2", "c", "0", 1_000.0),
            ],
        };
        let s = operating_point(&net).unwrap();
        assert!(close(s.node_voltages["b"], 10.0));
        assert!(close(s.node_voltages["c"], 5.0));
        assert!(close(s.branch_currents["L1"], 5e-3));
    }

    #[test]
    fn diode_forward_bias_satisfies_kcl() {
        let net = Netlist {
            elements: vec![
                v("V1", "in", "0", 5.0),
                r("R1", "in", "d", 1_000.0),
                ElementSpec::Diode {
                    id: "D1".into(),
                    anode: "d".into(),
                    cathode: "0".into(),
                    model: ModelParams::new(),
                },
            ],
        };
        let vd = operating_point(&net).unwrap().node_voltages["d"];
        assert!((0.6..0.75).contains(&vd), "vd = {vd}");
        // Resistor current equals diode current within the Newton tolerance.
        let ir = (5.0 - vd) / 1_000.0;
        let id = 1e-14 * ((vd / crate::devices::VT_300K).exp() - 1.0);
        assert!((ir - id).abs() < 1e-3 * ir, "ir = {ir}, id = {id}");
    }

    #[test]
    fn floating_nodes_are_shunted_to_ground() {
        let net = Netlist {
            elements: vec![v("V1", "a", "0", 1.0), r("R1", "b", "c", 1.0)],
        };
        let op = operating_point(&net).unwrap();
        assert_eq!(op.node_voltages["b"], 0.0);
        assert_eq!(op.node_voltages["c"], 0.0);
    }

    #[test]
    fn rejects_bad_input() {
        let bad_r = Netlist {
            elements: vec![r("R1", "a", "0", 0.0)],
        };
        assert!(matches!(
            operating_point(&bad_r),
            Err(EngineError::InvalidParameter { .. })
        ));
        let dup = Netlist {
            elements: vec![r("R1", "a", "0", 1.0), r("R1", "a", "0", 1.0)],
        };
        assert_eq!(
            operating_point(&dup),
            Err(EngineError::DuplicateId("R1".into()))
        );
        assert_eq!(
            operating_point(&Netlist::default()),
            Err(EngineError::EmptyCircuit)
        );
    }

    #[test]
    fn rejects_unresolved_references() {
        let reason = |elements: Vec<ElementSpec>| match operating_point(&Netlist { elements }) {
            Err(EngineError::InvalidParameter { reason, .. }) => reason,
            other => panic!("expected an invalid parameter, got {other:?}"),
        };
        let cccs = ElementSpec::Cccs {
            id: "F1".into(),
            pos: "a".into(),
            neg: "0".into(),
            control: "R1".into(),
            gain: 1.0,
        };
        assert!(reason(vec![r("R1", "a", "0", 1.0), cccs]).contains("'R1' has no current"));
        let k = ElementSpec::MutualInductance {
            id: "K1".into(),
            l1: "R1".into(),
            l2: "L2".into(),
            k: 0.5,
        };
        assert!(reason(vec![r("R1", "a", "0", 1.0), k]).contains("'R1' is not an inductor"));
        let b = ElementSpec::BehavioralVoltage {
            id: "B1".into(),
            pos: "a".into(),
            neg: "0".into(),
            expr: "2 * V(nowhere)".into(),
        };
        assert!(reason(vec![r("R1", "a", "0", 1.0), b]).contains("unknown node 'nowhere'"));
        let bad = ElementSpec::BehavioralCurrent {
            id: "B2".into(),
            pos: "a".into(),
            neg: "0".into(),
            expr: "2 *".into(),
        };
        assert!(reason(vec![r("R1", "a", "0", 1.0), bad]).contains("ends early"));
    }

    #[test]
    fn netlist_json_format() {
        let json = r#"{"elements":[
            {"kind":"voltageSource","id":"V1","pos":"in","neg":"gnd","volts":5},
            {"kind":"resistor","id":"R1","a":"in","b":"out","ohms":1000},
            {"kind":"resistor","id":"R2","a":"out","b":"gnd","ohms":1000}]}"#;
        let net: Netlist = serde_json::from_str(json).unwrap();
        let s = operating_point(&net).unwrap();
        assert!(close(s.node_voltages["out"], 2.5));
        let out = serde_json::to_value(&s).unwrap();
        assert!(out.get("nodeVoltages").is_some() && out.get("branchCurrents").is_some());
    }
}
