//! Linear controlled sources (SPICE E, F, G, H) and mutual inductance (K).

use crate::device::{Ctx, Device, Memory, Node, Resolver, Slots, Stamper};

/// What a controlled source reads.
#[derive(Debug, Clone)]
pub enum Control {
    /// Voltage `V(pos) - V(neg)`.
    Voltage(Node, Node),
    /// Current through element `id` (resolved to its branch slot).
    Current {
        /// Element id.
        id: String,
        /// Branch slot, set by `resolve`.
        branch: Option<usize>,
    },
}

impl Control {
    /// Read the current through element `id`.
    pub fn current(id: String) -> Self {
        Self::Current { id, branch: None }
    }

    /// Add `gain × control` to `A[row]`.
    fn stamp(&self, stamper: &mut Stamper<'_>, row: Option<usize>, gain: f64) {
        match *self {
            Self::Voltage(p, n) => {
                stamper.add(row, p.0, gain);
                stamper.add(row, n.0, -gain);
            }
            Self::Current { branch, .. } => {
                let k = stamper.branch(branch.expect("resolved before stamping"));
                stamper.add(row, Some(k), gain);
            }
        }
    }

    fn resolve(&mut self, r: &Resolver<'_>) -> Result<(), String> {
        if let Self::Current { id, branch } = self {
            *branch = Some(r.branch(id)?);
        }
        Ok(())
    }
}

/// What a controlled source drives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Output {
    /// A voltage `V(pos) - V(neg)` (E, H); has a branch current.
    Voltage,
    /// A current from `pos` through the source to `neg` (G, F).
    Current,
}

/// Linear controlled source: `output = gain × control`.
#[derive(Debug, Clone)]
pub struct Controlled {
    /// Element id.
    pub id: String,
    /// Positive output terminal.
    pub pos: Node,
    /// Negative output terminal.
    pub neg: Node,
    /// Voltage or current output.
    pub output: Output,
    /// Controlling quantity.
    pub control: Control,
    /// Gain (V/V, A/V, A/A or V/A).
    pub gain: f64,
}

impl Device for Controlled {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.pos, self.neg]
    }

    fn branch_count(&self) -> usize {
        usize::from(self.output == Output::Voltage)
    }

    fn resolve(&mut self, r: &Resolver<'_>) -> Result<(), String> {
        self.control.resolve(r)
    }

    fn memory(&self) -> Memory {
        match self.control {
            Control::Voltage(..) => Memory::None,
            // Coupled to wherever that current flows (not traced).
            Control::Current { .. } => Memory::Lasting,
        }
    }

    fn coupled_nodes(&self) -> Vec<Node> {
        match self.control {
            Control::Voltage(p, n) => vec![self.pos, self.neg, p, n],
            Control::Current { .. } => self.terminals(),
        }
    }

    fn is_light_load(&self) -> bool {
        // Of what controls it. A load on what it drives is not one on that.
        matches!(self.control, Control::Voltage(..))
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, _ctx: &mut Ctx<'_>, at: Slots) {
        match self.output {
            Output::Voltage => {
                // V(pos) - V(neg) - gain × control = 0
                let k = Some(stamper.branch_kcl(self.pos, self.neg, at.branch));
                stamper.add(k, self.pos.0, 1.0);
                stamper.add(k, self.neg.0, -1.0);
                self.control.stamp(stamper, k, -self.gain);
            }
            Output::Current => {
                self.control.stamp(stamper, self.pos.0, self.gain);
                self.control.stamp(stamper, self.neg.0, -self.gain);
            }
        }
    }
}

/// Magnetic coupling `M = k·√(L1·L2)` between two inductors. Adds
/// `M·di₂/dt` to the first inductor's voltage and `M·di₁/dt` to the second's.
/// States: the two mutual fluxes with their derivatives. Each is checked for
/// truncation error as part of its inductor's total flux, as in SPICE: with
/// k near 1 the parts nearly cancel, and an idle winding's own flux (about
/// zero, plus round-off from the near-singular inductance matrix) would
/// otherwise set an unreachable tolerance.
#[derive(Debug, Clone)]
pub struct Mutual {
    /// Element id.
    pub id: String,
    /// The two inductors' ids.
    pub inductors: [String; 2],
    /// Mutual inductance in henries.
    pub mutual: f64,
    /// Branch slots of the two inductors, set by `resolve`.
    pub branches: Option<[usize; 2]>,
    /// Flux state slots of the two inductors, set by `resolve`.
    pub fluxes: Option<[usize; 2]>,
}

impl Device for Mutual {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        Vec::new()
    }

    fn state_count(&self) -> usize {
        4
    }

    fn resolve(&mut self, r: &Resolver<'_>) -> Result<(), String> {
        self.branches = Some([r.branch(&self.inductors[0])?, r.branch(&self.inductors[1])?]);
        self.fluxes = Some([r.state(&self.inductors[0])?, r.state(&self.inductors[1])?]);
        Ok(())
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let [b1, b2] = self.branches.expect("resolved before stamping");
        let [f1, f2] = self.fluxes.expect("resolved before stamping");
        let (k1, k2) = (stamper.branch(b1), stamper.branch(b2));
        // Row of inductor `row` (own flux in `flux`), flux driven by the current of `col`.
        for (row, col, slot, flux) in [(k1, k2, at.state, f1), (k2, k1, at.state + 2, f2)] {
            let i = ctx.iterate[col];
            let (a0, v) = ctx.derivative_into(slot, self.mutual * i, flux);
            stamper.add(Some(row), Some(col), -a0 * self.mutual);
            stamper.add_rhs(Some(row), v - a0 * self.mutual * i);
        }
    }
}
