//! Thyristors: SCR, TRIAC and DIAC as latching switches.
//!
//! - Main path: `a` → RT → internal node → `k`. Off, the internal node is a
//!   leakage resistance ROFF to `k`. On, it is a junction that passes 1 A at
//!   VT0 (both ways for a TRIAC); a DIAC's junction sits behind its holding
//!   voltage VBO − DV.
//! - Gate: a junction from `g` to `k` (SCR), two opposite ones (TRIAC), or
//!   from `a` to `g` (PUT), passing IGT at VGT.
//! - The state (input 0, 1 = on) changes after each accepted time point:
//!   on when the gate current reaches IGT (SCR: with `a` above `k`; TRIAC:
//!   either polarity, all four quadrants) or the voltage reaches the
//!   breakover VDRM (DIAC: VBO); off when the main current falls below IH.
//!
//! Verified against datasheet figures (BT151, C106, BT136, DB3) by tests.
//! Assumed: no turn-on time, dv/dt triggering, latching current (taken as
//! IH) or quadrant-dependent IGT; leakage is a resistor.

use crate::device::{Ctx, Device, Node, Slots, Solution, Stamper};

use super::junction::{limit, pn, vcrit};
use super::params::{param, read, ModelParams, Param};

/// SCR, TRIAC or DIAC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ThyristorKind {
    /// Silicon controlled rectifier: conducts `a` → `k` once triggered.
    Scr,
    /// Bidirectional, gate triggered.
    Triac,
    /// Bidirectional, triggered by its breakover voltage; no gate.
    Diac,
    /// Programmable unijunction (anode gate): fires when `a` rises a diode
    /// drop above `g` (IGT is its peak current), off below IH (its valley).
    Put,
}

const PARAMS: [Param; 9] = [
    param(&["VDRM"], 600.0),
    param(&["IGT"], 5e-3),
    param(&["VGT"], 0.7),
    param(&["IH"], 5e-3),
    param(&["VT0"], 1.0),
    param(&["RT"], 0.03),
    param(&["ROFF"], 100e6),
    param(&["VBO"], 32.0),
    param(&["DV"], 6.0),
];

const VT: f64 = 0.025_852;
/// Emission coefficient of the on-state junction (a soft knee).
const N_ON: f64 = 2.0;

/// Thyristor parameters (see the module docs).
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct ThyristorParams {
    pub vdrm: f64,
    pub igt: f64,
    pub vgt: f64,
    pub ih: f64,
    pub vt0: f64,
    pub rt: f64,
    pub roff: f64,
    pub vbo: f64,
    pub dv: f64,
}

impl ThyristorParams {
    /// Parameters from a model card (defaults: a 600 V, 5 mA part).
    pub fn from_model(given: &ModelParams) -> Result<Self, String> {
        let [vdrm, igt, vgt, ih, vt0, rt, roff, vbo, dv] = read("thyristor", &PARAMS, given)?;
        if [vdrm, igt, vgt, ih, vt0, rt, roff, vbo]
            .iter()
            .any(|&v| v <= 0.0)
            || !(0.0..vbo).contains(&dv)
        {
            return Err("thyristor parameters must be positive (DV below VBO)".into());
        }
        Ok(Self {
            vdrm,
            igt,
            vgt,
            ih,
            vt0,
            rt,
            roff,
            vbo,
            dv,
        })
    }
}

/// A thyristor (see the module docs).
#[derive(Debug, Clone)]
pub struct Thyristor {
    /// Element id.
    pub id: String,
    /// SCR, TRIAC or DIAC.
    pub kind: ThyristorKind,
    /// Anode / MT2.
    pub a: Node,
    /// Cathode / MT1.
    pub k: Node,
    /// Gate (unused for a DIAC).
    pub g: Node,
    /// Parameters.
    pub params: ThyristorParams,
}

/// State slots: main junction forward, main reverse, gate forward, gate reverse.
const SLOTS: usize = 4;

impl Thyristor {
    /// Saturation current of the on-state junction: 1 A at VT0.
    fn is_on(&self) -> f64 {
        1.0 / (self.params.vt0 / (N_ON * VT)).exp()
    }

    fn is_gate(&self) -> f64 {
        self.params.igt / (self.params.vgt / VT).exp()
    }

    /// Holding voltage a DIAC's junction sits behind.
    fn shift(&self) -> f64 {
        if self.kind == ThyristorKind::Diac {
            self.params.vbo - self.params.dv
        } else {
            0.0
        }
    }

    fn gate_current(&self, v: f64) -> f64 {
        let is = self.is_gate();
        match self.kind {
            ThyristorKind::Scr => pn(v, is, VT).0,
            ThyristorKind::Triac => pn(v, is, VT).0 - pn(-v, is, VT).0,
            ThyristorKind::Diac => 0.0,
            ThyristorKind::Put => pn(v, is, VT).0,
        }
    }
}

/// Stamp a junction of `is`, `vte` from `a` to `c` at `sign`·v − `shift`
/// (sign −1: the mirrored junction from `c` to `a`), limiting with `slot`.
#[allow(clippy::too_many_arguments)]
fn junction(
    s: &mut Stamper<'_>,
    ctx: &mut Ctx<'_>,
    a: Node,
    c: Node,
    is: f64,
    vte: f64,
    sign: f64,
    shift: f64,
    slot: usize,
) {
    let v_iter = sign * (ctx.voltage_at(a) - ctx.voltage_at(c)) - shift;
    let v_old = ctx.states.now[slot];
    let (v, limited) = limit(v_iter, v_old, vte, vcrit(is, vte));
    ctx.limited |= limited;
    ctx.states.now[slot] = v;
    let (i, g) = pn(v, is, vte);
    let g = g + ctx.gmin;
    // Linearised around the junction voltage v (= sign·v_ac − shift).
    let i = sign * (i + ctx.gmin * v);
    let v_ac = sign * (v + shift);
    s.conductance(a, c, g);
    s.current(a, c, i - g * v_ac);
}

impl Device for Thyristor {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        if self.kind == ThyristorKind::Diac {
            vec![self.a, self.k]
        } else {
            vec![self.a, self.k, self.g]
        }
    }

    fn internal_count(&self) -> usize {
        1
    }

    fn state_count(&self) -> usize {
        SLOTS
    }

    fn input_count(&self) -> usize {
        1
    }

    fn initial_inputs(&self) -> Vec<f64> {
        vec![0.0]
    }

    fn is_nonlinear(&self) -> bool {
        true
    }

    fn after_step(&self, x: &Solution<'_>, at: Slots, inputs: &mut [f64]) -> bool {
        let on = inputs[0] >= 0.5;
        let i_main = (x.voltage_at(self.a) - x.internal(at, 0)) / self.params.rt;
        let v = x.voltage_at(self.a) - x.voltage_at(self.k);
        let next = if on {
            match self.kind {
                ThyristorKind::Scr | ThyristorKind::Put => i_main >= self.params.ih,
                _ => i_main.abs() >= self.params.ih,
            }
        } else {
            let ig = if self.kind == ThyristorKind::Put {
                self.gate_current(x.voltage_at(self.a) - x.voltage_at(self.g))
            } else {
                self.gate_current(x.voltage_at(self.g) - x.voltage_at(self.k))
            };
            match self.kind {
                ThyristorKind::Scr | ThyristorKind::Put => {
                    v > 0.0 && (ig >= self.params.igt || v >= self.params.vdrm)
                }
                ThyristorKind::Triac => ig.abs() >= self.params.igt || v.abs() >= self.params.vdrm,
                ThyristorKind::Diac => v.abs() >= self.params.vbo,
            }
        };
        inputs[0] = f64::from(u8::from(next));
        next != on
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, slots: Slots) {
        let j = stamper.internal(slots, 0);
        stamper.conductance(self.a, j, 1.0 / self.params.rt);
        let st = slots.state;
        if ctx.input(slots, 0) >= 0.5 {
            let (is, vte, shift) = (self.is_on(), N_ON * VT, self.shift());
            junction(stamper, ctx, j, self.k, is, vte, 1.0, shift, st);
            if matches!(self.kind, ThyristorKind::Triac | ThyristorKind::Diac) {
                junction(stamper, ctx, j, self.k, is, vte, -1.0, shift, st + 1);
            }
        } else {
            stamper.conductance(j, self.k, 1.0 / self.params.roff);
        }
        if self.kind == ThyristorKind::Put {
            junction(
                stamper,
                ctx,
                self.a,
                self.g,
                self.is_gate(),
                VT,
                1.0,
                0.0,
                st + 2,
            );
        } else if self.kind != ThyristorKind::Diac {
            let is = self.is_gate();
            junction(stamper, ctx, self.g, self.k, is, VT, 1.0, 0.0, st + 2);
            if self.kind == ThyristorKind::Triac {
                junction(stamper, ctx, self.g, self.k, is, VT, -1.0, 0.0, st + 3);
            }
        }
    }
}
