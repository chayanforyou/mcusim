//! Linear devices: R, C, L, independent sources.

use crate::device::{Ctx, Device, Memory, Node, Slots, Stamper};
use crate::waveform::Source;

/// Stamp a linear capacitor `farads` between `a` and `b`, using two state
/// slots from `state` (charge, current).
pub(crate) fn capacitor(
    s: &mut Stamper<'_>,
    ctx: &mut Ctx<'_>,
    a: Node,
    b: Node,
    farads: f64,
    state: usize,
) {
    let v = ctx.voltage_at(a) - ctx.voltage_at(b);
    let (a0, i) = ctx.derivative(state, farads * v);
    // Companion model: i = geq * v + ieq (open circuit in DC, where a0 = 0).
    let geq = a0 * farads;
    s.conductance(a, b, geq);
    s.current(a, b, i - geq * v);
}

/// Stamp a linear inductor `henries` between `a` and `b` whose current
/// (a -> b) is branch `branch`, using two state slots from `state` (flux,
/// voltage). A short in DC.
pub(crate) fn inductor(
    s: &mut Stamper<'_>,
    ctx: &mut Ctx<'_>,
    a: Node,
    b: Node,
    henries: f64,
    branch: usize,
    state: usize,
) {
    let k = s.branch(branch);
    let i = ctx.iterate[k];
    let (a0, v) = ctx.derivative(state, henries * i);
    // Branch equation: V(a) - V(b) - a0 L i = v - a0 L i.
    let k = Some(s.branch_kcl(a, b, branch));
    s.add(k, a.0, 1.0);
    s.add(k, b.0, -1.0);
    s.add(k, k, -a0 * henries);
    s.add_rhs(k, v - a0 * henries * i);
}

/// Linear resistor.
#[derive(Debug, Clone)]
pub struct Resistor {
    /// Element id.
    pub id: String,
    /// First terminal.
    pub a: Node,
    /// Second terminal.
    pub b: Node,
    /// Resistance in ohms (> 0).
    pub ohms: f64,
}

impl Device for Resistor {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.a, self.b]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        vec![(self.a, self.b)]
    }

    fn memory(&self) -> Memory {
        Memory::None
    }

    fn is_light_load(&self) -> bool {
        /// Beside a pin's few tens of ohms (assumed enough).
        const LIGHT: f64 = 1e3;
        self.ohms >= LIGHT
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, _ctx: &mut Ctx<'_>, _at: Slots) {
        stamper.conductance(self.a, self.b, 1.0 / self.ohms);
    }
}

/// Linear capacitor. States: charge, current.
#[derive(Debug, Clone)]
pub struct Capacitor {
    /// Element id.
    pub id: String,
    /// First terminal.
    pub a: Node,
    /// Second terminal.
    pub b: Node,
    /// Capacitance in farads (> 0).
    pub farads: f64,
}

impl Device for Capacitor {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.a, self.b]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        Vec::new()
    }

    fn state_count(&self) -> usize {
        2
    }

    fn memory(&self) -> Memory {
        Memory::Settles
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        capacitor(stamper, ctx, self.a, self.b, self.farads, at.state);
    }
}

/// Linear inductor with its current as branch unknown. States: flux, voltage.
#[derive(Debug, Clone)]
pub struct Inductor {
    /// Element id.
    pub id: String,
    /// First terminal.
    pub a: Node,
    /// Second terminal.
    pub b: Node,
    /// Inductance in henries (> 0).
    pub henries: f64,
}

impl Device for Inductor {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.a, self.b]
    }

    fn branch_count(&self) -> usize {
        1
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        vec![(self.a, self.b)]
    }

    fn branch_is_state(&self) -> bool {
        true
    }

    fn state_count(&self) -> usize {
        2
    }

    fn memory(&self) -> Memory {
        Memory::Settles
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        inductor(
            stamper,
            ctx,
            self.a,
            self.b,
            self.henries,
            at.branch,
            at.state,
        );
    }
}

/// Independent voltage source; its current (pos -> neg through the source) is a branch unknown.
#[derive(Debug, Clone)]
pub struct VoltageSource {
    /// Element id.
    pub id: String,
    /// Positive terminal.
    pub pos: Node,
    /// Negative terminal.
    pub neg: Node,
    /// Stimulus.
    pub volts: Source,
}

impl Device for VoltageSource {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.pos, self.neg]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        vec![(self.pos, self.neg)]
    }

    fn branch_count(&self) -> usize {
        1
    }

    fn memory(&self) -> Memory {
        match self.volts {
            Source::Dc(_) => Memory::None,
            Source::Wave(_) => Memory::Lasting,
        }
    }

    fn is_constant_voltage(&self) -> bool {
        matches!(self.volts, Source::Dc(_))
    }

    fn next_breakpoint(&self, t: f64, _inputs: &[f64]) -> Option<f64> {
        self.volts.next_breakpoint(t)
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let v = self.volts.at(ctx.time) * ctx.source_scale;
        stamper.voltage(self.pos, self.neg, at.branch, v);
    }
}

/// Independent current source.
#[derive(Debug, Clone)]
pub struct CurrentSource {
    /// Element id.
    pub id: String,
    /// Current leaves the circuit here.
    pub from: Node,
    /// Current enters the circuit here.
    pub to: Node,
    /// Stimulus.
    pub amps: Source,
}

impl Device for CurrentSource {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.from, self.to]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        Vec::new()
    }

    fn memory(&self) -> Memory {
        match self.amps {
            Source::Dc(_) => Memory::None,
            Source::Wave(_) => Memory::Lasting,
        }
    }

    fn next_breakpoint(&self, t: f64, _inputs: &[f64]) -> Option<f64> {
        self.amps.next_breakpoint(t)
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, _at: Slots) {
        stamper.current(
            self.from,
            self.to,
            self.amps.at(ctx.time) * ctx.source_scale,
        );
    }
}
