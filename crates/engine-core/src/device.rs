//! The device interface: how a part contributes to the MNA system.
//!
//! Unknowns are ordered `[node voltages (ground excluded) | per-device extras]`.
//! A device that needs its own current unknown (voltage sources, inductors)
//! asks for branches via [`Device::branch_count`]; one with internal nodes
//! (series resistances of semiconductors) asks via [`Device::internal_count`].
//! Both come from the device's extra block, branches first. A device that needs memory
//! between time points or Newton iterations (capacitor charge, diode junction
//! voltage) asks for state slots via [`Device::state_count`]. The circuit
//! assigns each device a contiguous block of both ([`Slots`]).
//!
//! Devices are immutable during a simulation: everything that changes lives in
//! [`States`], so a rejected time step is undone by discarding `States::now`.
//!
//! Inputs ([`Device::input_count`]) are values set from outside the solver
//! while a simulation runs: a switch's position, a potentiometer's wiper, a
//! logic output driving the circuit. They are not undone with a rejected step;
//! changing one is a discontinuity, like a source breakpoint.

use crate::linalg::Triplets;

/// A circuit node. `None` is ground.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Node(pub Option<usize>);

impl Node {
    /// The ground (reference) node.
    pub const GROUND: Self = Self(None);
}

/// Where a device's branch, internal-node and state blocks start.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Slots {
    /// First branch index (within the extra block of the unknown vector).
    pub branch: usize,
    /// First internal node (within the extra block, after the branches).
    pub internal: usize,
    /// First state index.
    pub state: usize,
    /// First input index.
    pub input: usize,
}

/// A part that can be stamped into the MNA system.
pub trait Device: std::fmt::Debug + Send {
    /// Element id, unique within the circuit.
    fn id(&self) -> &str;

    /// Terminal nodes in a fixed order (used to report terminal currents).
    fn terminals(&self) -> Vec<Node>;

    /// Terminal pairs joined by a DC path through this device, used to find
    /// nodes with no DC path to ground. The default joins every terminal to
    /// ground, so it never marks a node as floating; simple parts and
    /// transistors list exactly the terminals that conduct at DC.
    fn dc_links(&self) -> Vec<(Node, Node)> {
        self.terminals()
            .into_iter()
            .map(|n| (n, Node::GROUND))
            .collect()
    }

    /// Number of extra current unknowns this device needs.
    fn branch_count(&self) -> usize {
        0
    }

    /// True if this device's branch currents are integrated state (an
    /// inductor's current), so the transient's truncation-error check covers
    /// them. Algebraic branch currents (a voltage source's) are left out, as
    /// in SPICE: they may jump with the circuit and carry no history.
    fn branch_is_state(&self) -> bool {
        false
    }

    /// Number of internal nodes this device needs.
    fn internal_count(&self) -> usize {
        0
    }

    /// Number of state slots this device needs.
    fn state_count(&self) -> usize {
        0
    }

    /// Number of input slots (values set from outside while running).
    fn input_count(&self) -> usize {
        0
    }

    /// Input values at the start of a simulation (`input_count` of them).
    fn initial_inputs(&self) -> Vec<f64> {
        vec![0.0; self.input_count()]
    }

    /// Called after every accepted time point (and after the operating
    /// point) with the solution; may update the device's own inputs (a relay
    /// contact following its coil current). Returns true if any changed.
    fn after_step(&self, _x: &Solution<'_>, _at: Slots, _inputs: &mut [f64]) -> bool {
        false
    }

    /// True if the stamp depends on the solution (requires Newton iterations).
    fn is_nonlinear(&self) -> bool {
        false
    }

    /// What the device's currents depend on besides the present solution.
    fn memory(&self) -> Memory {
        Memory::Lasting
    }

    /// The nodes whose voltages the device senses or acts on.
    fn coupled_nodes(&self) -> Vec<Node> {
        self.terminals()
    }

    /// True if the device hardly loads what drives its nodes: a logic level
    /// stays one. (A pin driver counts: whose it is, is checked apart.)
    fn is_light_load(&self) -> bool {
        false
    }

    /// True for an ideal source that holds its two terminals a constant
    /// voltage apart.
    fn is_constant_voltage(&self) -> bool {
        false
    }

    /// True for a semiconductor, whose junctions conduct exponentially.
    fn has_junctions(&self) -> bool {
        false
    }

    /// Set input `k` (of this device's `inputs`) to `value` at time `t`.
    /// Devices whose inputs depend on each other (a function generator
    /// keeping its phase) override this.
    fn set_input(&self, inputs: &mut [f64], k: usize, value: f64, _t: f64) {
        inputs[k] = value;
    }

    /// The first time strictly after `t` where this device's stimulus has a
    /// corner (pulse edges, PWL points). The time-step control lands on it.
    /// `inputs` are the device's present inputs.
    fn next_breakpoint(&self, _t: f64, _inputs: &[f64]) -> Option<f64> {
        None
    }

    /// Look up what this device refers to by name (nodes in expressions,
    /// branch currents of other elements). Called once after every device
    /// has been placed.
    fn resolve(&mut self, _r: &Resolver<'_>) -> Result<(), String> {
        Ok(())
    }

    /// Write this device's linearised contribution at the current iterate.
    fn stamp(&self, s: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots);
}

/// How a device's past affects it (see [`Device::memory`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Memory {
    /// Not at all: linear or piecewise linear, without charge or flux, with
    /// inputs that change from outside only and a constant stimulus, if any.
    None,
    /// By charge or flux, but it is passive: between constant sources it
    /// comes to rest, always at the same point.
    Settles,
    /// In any other way, or its stimulus changes with time.
    Lasting,
}

/// An accepted solution, as [`Device::after_step`] sees it.
pub struct Solution<'a> {
    /// Unknown vector.
    pub unknowns: &'a [f64],
    /// Number of non-ground nodes (where the extra unknowns start).
    pub nodes: usize,
}

impl Solution<'_> {
    /// Voltage of `n`.
    pub fn voltage_at(&self, n: Node) -> f64 {
        n.0.map_or(0.0, |i| self.unknowns[i])
    }

    /// Current of the device's `k`-th branch.
    pub fn branch(&self, at: Slots, k: usize) -> f64 {
        self.unknowns[self.nodes + at.branch + k]
    }

    /// Voltage of the device's `k`-th internal node.
    pub fn internal(&self, at: Slots, k: usize) -> f64 {
        self.unknowns[self.nodes + at.internal + k]
    }
}

/// Name lookups available to [`Device::resolve`].
pub struct Resolver<'a> {
    /// Node numbers by name.
    pub nodes: &'a dyn Fn(&str) -> Option<Node>,
    /// First branch slot (for [`Stamper::branch`]) of an element with a
    /// branch current, by element id.
    pub branches: &'a dyn Fn(&str) -> Option<usize>,
    /// First state slot of an element with states (an inductor's flux), by
    /// element id.
    pub states: &'a dyn Fn(&str) -> Option<usize>,
}

impl Resolver<'_> {
    /// The branch slot of `id`, or an error naming it.
    pub fn branch(&self, id: &str) -> Result<usize, String> {
        (self.branches)(id).ok_or_else(|| {
            format!("'{id}' has no current to read (use a voltage source, inductor or controlled voltage source)")
        })
    }

    /// The first state slot of `id`, or an error naming it.
    pub fn state(&self, id: &str) -> Result<usize, String> {
        (self.states)(id).ok_or_else(|| format!("'{id}' has no state"))
    }

    /// The node called `name`, or an error naming it.
    pub fn node(&self, name: &str) -> Result<Node, String> {
        (self.nodes)(name).ok_or_else(|| format!("unknown node '{name}'"))
    }
}

/// Write access to the MNA matrix and right-hand side of `matrix · x = rhs`.
pub struct Stamper<'a> {
    matrix: &'a mut Triplets,
    rhs: &'a mut [f64],
    node_count: usize,
}

impl<'a> Stamper<'a> {
    /// Wrap a system with `node_count` non-ground node unknowns.
    pub fn new(matrix: &'a mut Triplets, rhs: &'a mut [f64], node_count: usize) -> Self {
        Self {
            matrix,
            rhs,
            node_count,
        }
    }

    /// Row/column index of branch `b`.
    pub fn branch(&self, b: usize) -> usize {
        self.node_count + b
    }

    /// Internal node `k` of a device whose blocks start at `at`.
    pub fn internal(&self, at: Slots, k: usize) -> Node {
        Node(Some(self.node_count + at.internal + k))
    }

    /// Add `v` to `A[r][c]` (ground rows/columns are dropped).
    pub fn add(&mut self, r: Option<usize>, c: Option<usize>, v: f64) {
        if let (Some(r), Some(c)) = (r, c) {
            self.matrix.add(r, c, v);
        }
    }

    /// Add `v` to `z[r]` (ground is dropped).
    pub fn add_rhs(&mut self, r: Option<usize>, v: f64) {
        if let Some(r) = r {
            self.rhs[r] += v;
        }
    }

    /// Conductance `g` (siemens) between `a` and `b`.
    pub fn conductance(&mut self, a: Node, b: Node, g: f64) {
        // Both ends on one node: the four entries cancel, but a huge one (a
        // capacitor's C/h) would round the node's other conductances away.
        if a == b {
            return;
        }
        self.add(a.0, a.0, g);
        self.add(b.0, b.0, g);
        self.add(a.0, b.0, -g);
        self.add(b.0, a.0, -g);
    }

    /// Constant current `i` flowing from `from` through the device into `to`.
    pub fn current(&mut self, from: Node, to: Node, i: f64) {
        if from == to {
            return;
        }
        self.add_rhs(from.0, -i);
        self.add_rhs(to.0, i);
    }

    /// Branch `branch` carries the current from `pos` through the device to
    /// `neg`: adds it to both nodes' KCL rows and returns the branch row.
    pub fn branch_kcl(&mut self, pos: Node, neg: Node, branch: usize) -> usize {
        let k = self.branch(branch);
        self.add(pos.0, Some(k), 1.0);
        self.add(neg.0, Some(k), -1.0);
        k
    }

    /// Current `i` entering the device at `node` (so leaving that node),
    /// linearised around the iterate: `i ≈ i0 + Σ g·(V(p) − V(n) − v0)` for
    /// each `(p, n, g, v0)` in `terms` (control voltage, its conductance, and
    /// the control voltage `i0` was evaluated at).
    pub fn linear_current(&mut self, node: Node, i0: f64, terms: &[(Node, Node, f64, f64)]) {
        let mut rhs = -i0;
        for &(p, n, conductance, v0) in terms {
            self.add(node.0, p.0, conductance);
            self.add(node.0, n.0, -conductance);
            rhs += conductance * v0;
        }
        self.add_rhs(node.0, rhs);
    }

    /// Current `i` flowing from `from` through the device to `to`,
    /// linearised as `i ≈ i0 + Σ g·(V(node) − v0)` for each `(node, g, v0)`
    /// in `partials` (node voltages relative to ground).
    pub fn flow(&mut self, from: Node, to: Node, i0: f64, partials: &[(Node, f64, f64)]) {
        // Runs for every nonlinear device in every iteration: no allocation.
        for (end, sign) in [(from, 1.0), (to, -1.0)] {
            let mut rhs = -sign * i0;
            for &(n, g, v0) in partials {
                let conductance = sign * g;
                self.add(end.0, n.0, conductance);
                rhs += conductance * v0;
            }
            self.add_rhs(end.0, rhs);
        }
    }

    /// Ideal voltage `V(pos) - V(neg) = v` using branch `branch` as its current.
    pub fn voltage(&mut self, pos: Node, neg: Node, branch: usize, v: f64) {
        let k = Some(self.branch_kcl(pos, neg, branch));
        self.add(k, pos.0, 1.0);
        self.add(k, neg.0, -1.0);
        self.add_rhs(k, v);
    }
}

/// Analysis mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// DC operating point: capacitors open, inductors shorted.
    Dc,
    /// Time step of a transient analysis.
    Transient,
}

/// Integration formula for one time step.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Integration {
    /// Backward Euler (first step and after breakpoints).
    BackwardEuler {
        /// Step size.
        step_size: f64,
    },
    /// Trapezoidal rule.
    Trapezoidal {
        /// Step size.
        step_size: f64,
    },
    /// Variable-step second-order Gear (BDF2).
    Gear2 {
        /// Step size.
        step_size: f64,
        /// Previous step size.
        prev_step: f64,
    },
}

/// Device state at the time point being solved and the two accepted before it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct States {
    /// Time point being solved (written by devices during stamping).
    pub now: Vec<f64>,
    /// `hist[0]` = last accepted point, `hist[1]` = the one before.
    pub history: [Vec<f64>; 2],
    /// For each slot holding an integrated charge or flux (marked by
    /// [`Ctx::derivative`]), the slot whose total it is part of in the transient's
    /// truncation-error check: itself, or for a mutual flux the coupled
    /// inductor's own flux (see [`Ctx::derivative_into`]).
    pub integrated: Vec<Option<usize>>,
    /// Device inputs (see [`Device::input_count`]); kept across steps.
    pub inputs: Vec<f64>,
}

impl States {
    /// `n` zeroed slots.
    pub fn new(slots: usize) -> Self {
        Self {
            now: vec![0.0; slots],
            history: [vec![0.0; slots], vec![0.0; slots]],
            integrated: vec![None; slots],
            inputs: Vec::new(),
        }
    }

    /// Promote `now` to accepted history.
    pub fn accept(&mut self) {
        self.history.swap(0, 1);
        self.history[0].clone_from(&self.now);
    }

    /// Restart `now` from the last accepted point (before a new step).
    pub fn restore(&mut self) {
        self.now.clone_from(&self.history[0]);
    }
}

/// Everything a device may read (and the state it may write) while stamping.
pub struct Ctx<'a> {
    /// Current Newton iterate (unknown vector).
    pub iterate: &'a [f64],
    /// Device state.
    pub states: &'a mut States,
    /// Analysis mode.
    pub mode: Mode,
    /// Time of the point being solved (0 for DC).
    pub time: f64,
    /// Integration formula (`None` in DC).
    pub integration: Option<Integration>,
    /// Independent sources are multiplied by this (source stepping).
    pub source_scale: f64,
    /// Minimum conductance across nonlinear junctions.
    pub gmin: f64,
    /// Set by a device that limited its update; the iteration is then not converged.
    pub limited: bool,
    /// Set by a piecewise-linear device stamped on another segment than at
    /// its previous stamp. Such devices are not [`Device::is_nonlinear`]: a
    /// circuit of linear and piecewise-linear devices is solved again only
    /// when a segment changes.
    pub switched: bool,
}

impl Ctx<'_> {
    /// Size of the time step being solved (`None` in DC).
    pub fn step(&self) -> Option<f64> {
        self.integration.map(|i| match i {
            Integration::BackwardEuler { step_size }
            | Integration::Trapezoidal { step_size }
            | Integration::Gear2 { step_size, .. } => step_size,
        })
    }

    /// Voltage of `n` in the current iterate.
    pub fn voltage_at(&self, n: Node) -> f64 {
        n.0.map_or(0.0, |i| self.iterate[i])
    }

    /// Input `k` of the device whose blocks start at `at`.
    pub fn input(&self, at: Slots, k: usize) -> f64 {
        self.states.inputs[at.input + k]
    }

    /// Record charge-like quantity `q` in `slot` (its time derivative goes in
    /// `slot + 1`) and return `(a0, dq/dt)`, where `dq/dt = a0 * q + hist`
    /// under the current integration formula. In DC both are zero.
    pub fn derivative(&mut self, slot: usize, q: f64) -> (f64, f64) {
        self.derivative_into(slot, q, slot)
    }

    /// Like [`Self::derivative`] for a share `q` of the charge or flux in slot
    /// `total`: the truncation-error check then sums the two, as SPICE does
    /// with an inductor's flux and the mutual fluxes coupled into it.
    pub fn derivative_into(&mut self, slot: usize, charge: f64, total: usize) -> (f64, f64) {
        let (charge_before, rate_before, charge_earlier) = {
            let [h1, h2] = &self.states.history;
            (h1[slot], h1[slot + 1], h2[slot])
        };
        let (per_charge, hist) = match self.integration {
            None => (0.0, 0.0),
            Some(Integration::BackwardEuler { step_size }) => {
                (1.0 / step_size, -charge_before / step_size)
            }
            Some(Integration::Trapezoidal { step_size }) => (
                2.0 / step_size,
                -2.0 / step_size * charge_before - rate_before,
            ),
            Some(Integration::Gear2 {
                step_size,
                prev_step,
            }) => {
                let per_charge =
                    (2.0 * step_size + prev_step) / (step_size * (step_size + prev_step));
                let a1 = -(step_size + prev_step) / (step_size * prev_step);
                let a2 = step_size / (prev_step * (step_size + prev_step));
                (per_charge, a1 * charge_before + a2 * charge_earlier)
            }
        };
        let rate = per_charge * charge + hist;
        self.states.now[slot] = charge;
        self.states.now[slot + 1] = rate;
        self.states.integrated[slot] = Some(total);
        (per_charge, rate)
    }
}
