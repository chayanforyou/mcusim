//! Quartz crystal, Butterworth–Van Dyke model: a motional branch
//! `Rm – Lm – Cm` in parallel with the electrode capacitance `C0`.

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::basic::{capacitor, inductor};

/// Crystal between `a` and `b`. Internal nodes: after Rm, after Lm; branch:
/// the motional current; states: Lm, Cm, C0 (two slots each).
#[derive(Debug, Clone)]
pub struct Crystal {
    /// Element id.
    pub id: String,
    /// First terminal.
    pub a: Node,
    /// Second terminal.
    pub b: Node,
    /// Motional resistance (Ω), inductance (H), capacitance (F).
    pub rm: f64,
    /// See `rm`.
    pub lm: f64,
    /// See `rm`.
    pub cm: f64,
    /// Shunt (electrode) capacitance (F).
    pub c0: f64,
}

impl Crystal {
    /// Series resonance `1 / (2π √(Lm Cm))` in hertz.
    pub fn series_resonance(&self) -> f64 {
        1.0 / (2.0 * std::f64::consts::PI * (self.lm * self.cm).sqrt())
    }
}

impl Device for Crystal {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.a, self.b]
    }

    fn branch_count(&self) -> usize {
        1
    }

    fn branch_is_state(&self) -> bool {
        true
    }

    fn internal_count(&self) -> usize {
        2
    }

    fn state_count(&self) -> usize {
        6
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let (n1, n2) = (stamper.internal(at, 0), stamper.internal(at, 1));
        stamper.conductance(self.a, n1, 1.0 / self.rm);
        inductor(stamper, ctx, n1, n2, self.lm, at.branch, at.state);
        capacitor(stamper, ctx, n2, self.b, self.cm, at.state + 2);
        capacitor(stamper, ctx, self.a, self.b, self.c0, at.state + 4);
    }
}
