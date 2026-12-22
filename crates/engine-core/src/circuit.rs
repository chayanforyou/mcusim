//! Compile a [`Netlist`] into numbered nodes and device instances.

use std::collections::{BTreeMap, HashMap, HashSet};

use crate::device::{Device, Node, Resolver, Slots, Solution, States};
use crate::devices::funcgen::Settings;
use crate::devices::serial::Line;
use crate::devices::{
    Behavioral, Bjt, BjtParams, Capacitor, Changeover, Comparator, ComparatorParams, Control,
    Controlled, Crystal, CurrentSource, Diode, DiodeParams, Driver, FunctionGenerator, Inductor,
    Jfet, JfetParams, LogicInput, MosParams, Mosfet, Mutual, OpAmp, OpAmpParams, Output,
    Potentiometer, Regulator, RegulatorParams, Relay, RelayParams, Resistor, SerialTx, Switch,
    Thyristor, ThyristorKind, ThyristorParams, Timer555, TimerParams, Variable, VariableKind,
    VoltageSource,
};
use crate::error::EngineError;
use crate::expr::Expr;
use crate::netlist::{flatten, is_ground, ElementSpec, Netlist};

/// Role of an unknown in the transient's truncation-error check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnknownKind {
    /// A node or internal-node voltage (checked against `vntol`).
    Voltage,
    /// An integrated branch current, e.g. an inductor's (its truncation
    /// error is checked through the inductor's flux).
    StateCurrent,
    /// An algebraic branch current, e.g. a voltage source's (not checked).
    Algebraic,
}

/// A device together with its branch and state blocks.
#[derive(Debug)]
pub struct Placed {
    /// The device.
    pub device: Box<dyn Device>,
    /// Where its branches and states start.
    pub at: Slots,
}

/// A netlist ready for analysis.
#[derive(Debug)]
pub struct Circuit {
    /// Non-ground node names, indexed by node number.
    pub node_names: Vec<String>,
    /// Devices in netlist order.
    pub devices: Vec<Placed>,
    /// Total number of extra unknowns (branch currents and internal nodes).
    pub branch_count: usize,
    /// Total number of state slots.
    pub state_count: usize,
    /// Total number of input slots.
    pub input_count: usize,
    /// True if any device is nonlinear.
    pub nonlinear: bool,
    /// Nodes with no DC path to ground (see [`floating_nodes`]).
    pub floating: Vec<usize>,
}

impl Circuit {
    /// Validate and compile a netlist.
    pub fn compile(netlist: &Netlist) -> Result<Self, EngineError> {
        if netlist.elements.is_empty() {
            return Err(EngineError::EmptyCircuit);
        }
        let flat = Netlist {
            elements: flatten(&netlist.elements)?,
        };
        let netlist = &flat;
        let mut nodes = NodeTable::default();
        let mut seen = HashSet::new();
        let mut devices = Vec::with_capacity(netlist.elements.len());
        let mut next = Slots::default();

        for spec in &netlist.elements {
            if !seen.insert(spec.id()) {
                return Err(EngineError::DuplicateId(spec.id().to_owned()));
            }
            let device = build(spec, netlist, &mut nodes)?;
            let at = Slots {
                internal: next.branch + device.branch_count(),
                ..next
            };
            next.branch = at.internal + device.internal_count();
            next.state += device.state_count();
            next.input += device.input_count();
            devices.push(Placed { device, at });
        }

        // Second pass: names that refer to other elements or to nodes.
        let branches: HashMap<String, usize> = devices
            .iter()
            .filter(|p| p.device.branch_count() > 0)
            .map(|p| (p.device.id().to_owned(), p.at.branch))
            .collect();
        let node_of = |name: &str| {
            if is_ground(name) {
                Some(Node::GROUND)
            } else {
                nodes.index.get(name).map(|&i| Node(Some(i)))
            }
        };
        let states: HashMap<String, usize> = devices
            .iter()
            .filter(|p| p.device.state_count() > 0)
            .map(|p| (p.device.id().to_owned(), p.at.state))
            .collect();
        let branch_of = |id: &str| branches.get(id).copied();
        let state_of = |id: &str| states.get(id).copied();
        let resolver = Resolver {
            nodes: &node_of,
            branches: &branch_of,
            states: &state_of,
        };
        for p in &mut devices {
            let id = p.device.id().to_owned();
            check(&id, p.device.resolve(&resolver))?;
        }

        Ok(Self {
            nonlinear: devices.iter().any(|p| p.device.is_nonlinear()),
            floating: floating_nodes(nodes.names.len(), &devices),
            node_names: nodes.names,
            devices,
            branch_count: next.branch,
            state_count: next.state,
            input_count: next.input,
        })
    }

    /// Fresh device state, with every input at its initial value.
    pub fn new_states(&self) -> States {
        let mut states = States::new(self.state_count);
        states.inputs = self
            .devices
            .iter()
            .flat_map(|p| p.device.initial_inputs())
            .collect();
        states
    }

    /// First input slot of element `id` and how many it has.
    pub fn inputs_of(&self, id: &str) -> Option<(usize, usize)> {
        self.devices
            .iter()
            .find(|p| p.device.id() == id && p.device.input_count() > 0)
            .map(|p| (p.at.input, p.device.input_count()))
    }

    /// Let every device update its inputs from the accepted solution `x`.
    /// Returns true if any input changed.
    pub fn after_step(&self, x: &[f64], states: &mut States) -> bool {
        let sol = Solution {
            unknowns: x,
            nodes: self.node_count(),
        };
        let mut changed = false;
        for p in &self.devices {
            let n = p.device.input_count();
            if n > 0 {
                let block = &mut states.inputs[p.at.input..p.at.input + n];
                changed |= p.device.after_step(&sol, p.at, block);
            }
        }
        changed
    }

    /// Number of non-ground nodes.
    pub fn node_count(&self) -> usize {
        self.node_names.len()
    }

    /// Number of unknowns in the MNA system.
    pub fn unknown_count(&self) -> usize {
        self.node_names.len() + self.branch_count
    }

    /// Ids of devices owning a branch, with the branch's index in the unknown vector.
    pub fn branch_unknowns(&self) -> impl Iterator<Item = (&str, usize)> + '_ {
        self.devices
            .iter()
            .filter(|p| p.device.branch_count() > 0)
            .map(|p| (p.device.id(), self.node_count() + p.at.branch))
    }

    /// What each unknown is, for the truncation-error check.
    pub fn unknown_kinds(&self) -> Vec<UnknownKind> {
        let mut kinds = vec![UnknownKind::Voltage; self.unknown_count()];
        let nodes = self.node_count();
        for p in &self.devices {
            let d = &p.device;
            let kind = if d.branch_is_state() {
                UnknownKind::StateCurrent
            } else {
                UnknownKind::Algebraic
            };
            let first = nodes + p.at.branch;
            kinds[first..first + d.branch_count()].fill(kind);
        }
        kinds
    }

    /// Earliest device breakpoint strictly after `t`.
    pub fn next_breakpoint(&self, t: f64, states: &States) -> Option<f64> {
        self.devices
            .iter()
            .filter_map(|p| {
                let n = p.device.input_count();
                p.device
                    .next_breakpoint(t, &states.inputs[p.at.input..p.at.input + n])
            })
            .min_by(f64::total_cmp)
    }

    /// Set input `slot` to `value` at time `t` (through its device, which
    /// may update its other inputs too). Returns true if any input changed.
    pub fn set_input(&self, states: &mut States, slot: usize, value: f64, t: f64) -> bool {
        let Some(p) = self
            .devices
            .iter()
            .find(|p| (p.at.input..p.at.input + p.device.input_count()).contains(&slot))
        else {
            return false;
        };
        let block = &mut states.inputs[p.at.input..p.at.input + p.device.input_count()];
        let before = block.to_vec();
        p.device.set_input(block, slot - p.at.input, value, t);
        block != before.as_slice()
    }
}

/// Nodes with no DC path to ground through any device's [`Device::dc_links`]
/// (a capacitor-only node, an isolated winding, a loop with no ground
/// symbol). The solver ties each to ground with `gmin`, as SPICE does with
/// its shunts, so it has a defined DC level and the matrix is not singular.
/// Grounded nodes get no shunt, so their results are unchanged.
fn floating_nodes(nodes: usize, devices: &[Placed]) -> Vec<usize> {
    // Union-find over the nodes, with ground as index `nodes`.
    let mut parent: Vec<usize> = (0..=nodes).collect();
    fn root(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    for p in devices {
        for (a, b) in p.device.dc_links() {
            let (a, b) = (a.0.unwrap_or(nodes), b.0.unwrap_or(nodes));
            let (ra, rb) = (root(&mut parent, a), root(&mut parent, b));
            parent[ra] = rb;
        }
    }
    let ground = root(&mut parent, nodes);
    (0..nodes)
        .filter(|&i| root(&mut parent, i) != ground)
        .collect()
}

#[derive(Default)]
struct NodeTable {
    names: Vec<String>,
    index: BTreeMap<String, usize>,
}

impl NodeTable {
    fn get(&mut self, name: &str) -> Node {
        if is_ground(name) {
            return Node::GROUND;
        }
        let next = self.names.len();
        let i = *self.index.entry(name.to_owned()).or_insert(next);
        if i == next {
            self.names.push(name.to_owned());
        }
        Node(Some(i))
    }
}

fn check(id: &str, result: Result<(), String>) -> Result<(), EngineError> {
    result.map_err(|reason| EngineError::InvalidParameter {
        id: id.to_owned(),
        reason,
    })
}

/// Attach the element id to a model's parameter error.
fn invalid<T>(id: &str, r: Result<T, String>) -> Result<T, EngineError> {
    r.map_err(|reason| EngineError::InvalidParameter {
        id: id.to_owned(),
        reason,
    })
}

fn finite(id: &str, v: f64, what: &str) -> Result<(), EngineError> {
    check(
        id,
        if v.is_finite() {
            Ok(())
        } else {
            Err(format!("{what} must be a finite number"))
        },
    )
}

fn positive(id: &str, v: f64, what: &str) -> Result<(), EngineError> {
    check(
        id,
        if v.is_finite() && v > 0.0 {
            Ok(())
        } else {
            Err(format!("{what} must be > 0"))
        },
    )
}

/// Inductance of the inductor `id` in `netlist`.
fn inductance(netlist: &Netlist, id: &str) -> Result<f64, String> {
    netlist
        .elements
        .iter()
        .find_map(|e| match e {
            ElementSpec::Inductor { id: i, henries, .. } if i == id => Some(*henries),
            _ => None,
        })
        .ok_or_else(|| format!("'{id}' is not an inductor"))
}

fn build(
    spec: &ElementSpec,
    netlist: &Netlist,
    nodes: &mut NodeTable,
) -> Result<Box<dyn Device>, EngineError> {
    let id = spec.id().to_owned();
    Ok(match spec {
        ElementSpec::Resistor { a, b, ohms, .. } => {
            positive(&id, *ohms, "resistance")?;
            Box::new(Resistor {
                a: nodes.get(a),
                b: nodes.get(b),
                ohms: *ohms,
                id,
            })
        }
        ElementSpec::Capacitor { a, b, farads, .. } => {
            positive(&id, *farads, "capacitance")?;
            Box::new(Capacitor {
                a: nodes.get(a),
                b: nodes.get(b),
                farads: *farads,
                id,
            })
        }
        ElementSpec::Inductor { a, b, henries, .. } => {
            positive(&id, *henries, "inductance")?;
            Box::new(Inductor {
                a: nodes.get(a),
                b: nodes.get(b),
                henries: *henries,
                id,
            })
        }
        ElementSpec::Diode {
            anode,
            cathode,
            model,
            ..
        } => {
            let params = invalid(&id, DiodeParams::from_spice(model))?;
            Box::new(Diode::new(id, nodes.get(anode), nodes.get(cathode), params))
        }
        ElementSpec::Bjt {
            c,
            b,
            e,
            pnp,
            model,
            ..
        } => {
            let params = invalid(&id, BjtParams::from_spice(model))?;
            let pins = [nodes.get(c), nodes.get(b), nodes.get(e)];
            Box::new(Bjt::new(id, pins, *pnp, params))
        }
        ElementSpec::Mosfet {
            d,
            g,
            s,
            b,
            pmos,
            model,
            ..
        } => {
            let params = invalid(&id, MosParams::from_spice(model))?;
            let pins = [nodes.get(d), nodes.get(g), nodes.get(s), nodes.get(b)];
            Box::new(Mosfet::new(id, pins, *pmos, params))
        }
        ElementSpec::Jfet {
            d,
            g,
            s,
            pjf,
            model,
            ..
        } => {
            let params = invalid(&id, JfetParams::from_spice(model))?;
            let pins = [nodes.get(d), nodes.get(g), nodes.get(s)];
            Box::new(Jfet::new(id, pins, *pjf, params))
        }
        ElementSpec::Vcvs {
            pos,
            neg,
            cpos,
            cneg,
            gain,
            ..
        }
        | ElementSpec::Vccs {
            pos,
            neg,
            cpos,
            cneg,
            gain,
            ..
        } => {
            finite(&id, *gain, "gain")?;
            let output = if matches!(spec, ElementSpec::Vcvs { .. }) {
                Output::Voltage
            } else {
                Output::Current
            };
            Box::new(Controlled {
                pos: nodes.get(pos),
                neg: nodes.get(neg),
                output,
                control: Control::Voltage(nodes.get(cpos), nodes.get(cneg)),
                gain: *gain,
                id,
            })
        }
        ElementSpec::Ccvs {
            pos,
            neg,
            control,
            gain,
            ..
        }
        | ElementSpec::Cccs {
            pos,
            neg,
            control,
            gain,
            ..
        } => {
            finite(&id, *gain, "gain")?;
            let output = if matches!(spec, ElementSpec::Ccvs { .. }) {
                Output::Voltage
            } else {
                Output::Current
            };
            Box::new(Controlled {
                pos: nodes.get(pos),
                neg: nodes.get(neg),
                output,
                control: Control::current(control.clone()),
                gain: *gain,
                id,
            })
        }
        ElementSpec::MutualInductance { l1, l2, k, .. } => {
            check(
                &id,
                if *k > 0.0 && *k <= 1.0 && l1 != l2 {
                    Ok(())
                } else {
                    Err("k must be in (0, 1] and the two inductors must differ".into())
                },
            )?;
            let (h1, h2) = (
                invalid(&id, inductance(netlist, l1))?,
                invalid(&id, inductance(netlist, l2))?,
            );
            Box::new(Mutual {
                inductors: [l1.clone(), l2.clone()],
                mutual: k * (h1 * h2).sqrt(),
                branches: None,
                fluxes: None,
                id,
            })
        }
        ElementSpec::Crystal {
            a,
            b,
            rm,
            lm,
            cm,
            c0,
            ..
        } => {
            for (v, what) in [(rm, "rm"), (lm, "lm"), (cm, "cm"), (c0, "c0")] {
                positive(&id, *v, what)?;
            }
            Box::new(Crystal {
                a: nodes.get(a),
                b: nodes.get(b),
                rm: *rm,
                lm: *lm,
                cm: *cm,
                c0: *c0,
                id,
            })
        }
        ElementSpec::BehavioralVoltage { pos, neg, expr, .. }
        | ElementSpec::BehavioralCurrent { pos, neg, expr, .. } => {
            let parsed = invalid(&id, Expr::parse(expr))?;
            let output = if matches!(spec, ElementSpec::BehavioralVoltage { .. }) {
                Output::Voltage
            } else {
                Output::Current
            };
            Box::new(Behavioral::new(
                id,
                nodes.get(pos),
                nodes.get(neg),
                output,
                parsed,
            ))
        }
        ElementSpec::OpAmp {
            inp,
            inn,
            out,
            vcc,
            vee,
            model,
            ..
        } => {
            let params = invalid(&id, OpAmpParams::from_model(model))?;
            let pins = [inp, inn, out, vcc, vee].map(|n| nodes.get(n));
            Box::new(OpAmp::new(id, pins, params))
        }
        ElementSpec::Comparator {
            inp,
            inn,
            out,
            vcc,
            vee,
            model,
            ..
        } => {
            let params = invalid(&id, ComparatorParams::from_model(model))?;
            let pins = [inp, inn, out, vcc, vee].map(|n| nodes.get(n));
            Box::new(Comparator::new(id, pins, params))
        }
        ElementSpec::Regulator {
            input,
            out,
            gnd,
            model,
            ..
        } => {
            let params = invalid(&id, RegulatorParams::from_model(model))?;
            let pins = [input, out, gnd].map(|n| nodes.get(n));
            Box::new(Regulator::new(id, pins, params))
        }
        ElementSpec::Timer555 {
            gnd,
            trig,
            out,
            reset,
            ctrl,
            thr,
            dis,
            vcc,
            model,
            ..
        } => {
            let params = invalid(&id, TimerParams::from_model(model))?;
            let pins = [gnd, trig, out, reset, ctrl, thr, dis, vcc].map(|n| nodes.get(n));
            Box::new(Timer555::new(id, pins, params))
        }
        ElementSpec::Subcircuit { .. } => unreachable!("flattened before building"),
        ElementSpec::Switch {
            a,
            b,
            closed,
            ron,
            roff,
            ..
        } => {
            positive(&id, *ron, "ron")?;
            positive(&id, *roff, "roff")?;
            Box::new(Switch {
                id,
                a: nodes.get(a),
                b: nodes.get(b),
                closed: *closed,
                ron: *ron,
                roff: *roff,
            })
        }
        ElementSpec::Changeover {
            com,
            nc,
            no,
            on,
            ron,
            roff,
            ..
        } => {
            positive(&id, *ron, "ron")?;
            positive(&id, *roff, "roff")?;
            Box::new(Changeover {
                id,
                pins: [com, nc, no].map(|n| nodes.get(n)),
                to_no: *on,
                ron: *ron,
                roff: *roff,
            })
        }
        ElementSpec::Potentiometer {
            a,
            wiper,
            b,
            ohms,
            position,
            ..
        } => {
            positive(&id, *ohms, "resistance")?;
            check(
                &id,
                if (0.0..=1.0).contains(position) {
                    Ok(())
                } else {
                    Err("wiper position must be between 0 and 1".into())
                },
            )?;
            Box::new(Potentiometer {
                id,
                pins: [a, wiper, b].map(|n| nodes.get(n)),
                ohms: *ohms,
                position: *position,
            })
        }
        ElementSpec::Variable {
            a,
            b,
            what,
            value,
            rout,
            ..
        } => {
            if *what == VariableKind::Resistor {
                positive(&id, *value, "resistance")?;
            }
            check(
                &id,
                if value.is_finite() {
                    Ok(())
                } else {
                    Err("value must be a number".into())
                },
            )?;
            positive(&id, *rout, "output resistance")?;
            Box::new(Variable {
                id,
                a: nodes.get(a),
                b: nodes.get(b),
                what: *what,
                value: *value,
                rout: *rout,
            })
        }
        ElementSpec::Thyristor {
            what,
            a,
            k,
            g,
            model,
            ..
        } => {
            let p = invalid(&id, ThyristorParams::from_model(model))?;
            Box::new(Thyristor {
                id,
                kind: *what,
                a: nodes.get(a),
                k: nodes.get(k),
                g: if *what == ThyristorKind::Diac || g.is_empty() {
                    Node(None)
                } else {
                    nodes.get(g)
                },
                params: p,
            })
        }
        ElementSpec::Relay {
            coil1,
            coil2,
            com,
            nc,
            no,
            model,
            ..
        } => {
            let p = invalid(&id, RelayParams::from_model(model))?;
            Box::new(Relay {
                id,
                coil: [coil1, coil2].map(|n| nodes.get(n)),
                contact: [com, nc, no].map(|n| nodes.get(n)),
                params: p,
            })
        }
        ElementSpec::Driver {
            node,
            rout,
            volts,
            on,
            rails,
            ..
        } => {
            positive(&id, *rout, "rout")?;
            finite(&id, *volts, "volts")?;
            Box::new(Driver {
                id,
                node: nodes.get(node),
                rout: *rout,
                volts: *volts,
                on: *on,
                rails: rails
                    .as_ref()
                    .map(|[hi, lo]| (nodes.get(hi), nodes.get(lo))),
            })
        }
        ElementSpec::LogicInput {
            node,
            rin,
            vcc,
            rails,
            tolerant,
            ..
        } => {
            positive(&id, *rin, "rin")?;
            finite(&id, *vcc, "vcc")?;
            Box::new(LogicInput {
                id,
                node: nodes.get(node),
                rin: *rin,
                vcc: *vcc,
                rails: rails
                    .as_ref()
                    .map(|[hi, lo]| (nodes.get(hi), nodes.get(lo))),
                tolerant: *tolerant,
            })
        }
        ElementSpec::Logic { chip, .. } => {
            return Err(EngineError::InvalidParameter {
                id,
                reason: format!("digital part '{chip}' needs a mixed-signal session"),
            })
        }
        ElementSpec::VoltageSource {
            pos, neg, volts, ..
        } => {
            check(&id, volts.validate())?;
            Box::new(VoltageSource {
                pos: nodes.get(pos),
                neg: nodes.get(neg),
                volts: volts.clone(),
                id,
            })
        }
        ElementSpec::FunctionGenerator {
            pos,
            neg,
            wave,
            freq,
            amplitude,
            offset,
            duty,
            phase,
            ..
        } => {
            positive(&id, *freq, "frequency")?;
            for (v, what) in [
                (amplitude, "amplitude"),
                (offset, "offset"),
                (phase, "phase"),
            ] {
                finite(&id, *v, what)?;
            }
            check(
                &id,
                if *duty > 0.0 && *duty < 1.0 {
                    Ok(())
                } else {
                    Err("duty must be between 0 and 1".into())
                },
            )?;
            Box::new(FunctionGenerator {
                pos: nodes.get(pos),
                neg: nodes.get(neg),
                start: Settings {
                    wave: *wave,
                    freq: *freq,
                    amplitude: *amplitude,
                    offset: *offset,
                    duty: *duty,
                    phase: *phase,
                },
                id,
            })
        }
        ElementSpec::SerialTx {
            pos,
            neg,
            baud,
            bits,
            parity,
            stop,
            invert,
            high,
            ..
        } => {
            positive(&id, *baud, "baud rate")?;
            finite(&id, *high, "high level")?;
            check(
                &id,
                if (5..=9).contains(bits) && (1..=2).contains(stop) {
                    Ok(())
                } else {
                    Err("data bits must be 5 to 9 and stop bits 1 or 2".into())
                },
            )?;
            Box::new(SerialTx {
                pos: nodes.get(pos),
                neg: nodes.get(neg),
                line: Line {
                    baud: *baud,
                    bits: *bits,
                    parity: *parity,
                    stop: *stop,
                    invert: *invert,
                    high: *high,
                },
                id,
            })
        }
        ElementSpec::CurrentSource { from, to, amps, .. } => {
            check(&id, amps.validate())?;
            Box::new(CurrentSource {
                from: nodes.get(from),
                to: nodes.get(to),
                amps: amps.clone(),
                id,
            })
        }
    })
}
