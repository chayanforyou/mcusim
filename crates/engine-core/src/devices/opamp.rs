//! Op-amp and comparator macro-models.
//!
//! The op-amp is a single-pole voltage amplifier: a transconductance stage
//! (gain `AOL`, slew limited to `SR` by saturating its current) charges an
//! internal integrator node whose pole sits at `GBW / AOL`; the output follows
//! that node through `ROUT`. The node is clamped smoothly to `VDROP` inside
//! the supply pins, so the output swing follows the rails and the amplifier
//! recovers from saturation without wind-up. The output stage sources from
//! V+ and sinks into V− (a smooth split of the output current, see
//! `rail_split`), and the supply pins draw the quiescent current `IQ`, so the
//! five pin currents sum to zero. The output voltage does not depend on the
//! split: it only moves supply current, which ideal supplies absorb.
//!
//! The comparator compares its inputs with a smooth step of width `VW`,
//! answers through a first-order delay `TD`, and drives its output either
//! push-pull between the rails or as an open collector to the negative rail.

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::basic::capacitor;
use super::params::{param, read, ModelParams, Param};
use super::smooth::{saturate, sigmoid, softplus};

/// Integrator node capacitance; the other internal values scale from it.
const C_INT: f64 = 1e-9;
/// Clamp conductance and softness at the rail limits.
const G_CLAMP: f64 = 1.0;
const V_CLAMP: f64 = 5e-3;
/// Width (A) of the smooth source/sink split of the output current.
const I_SPLIT: f64 = 1e-6;

/// Output current `i` (into the output pin) as (sunk into V−, sourced from
/// V+, d sunk / d i): sunk − sourced = i exactly, each part smooth and ≥ 0.
fn rail_split(i: f64) -> (f64, f64, f64) {
    let r = i.hypot(I_SPLIT);
    let sink = 0.5 * (i + r);
    (sink, sink - i, 0.5 * (1.0 + i / r))
}

/// Return output current `i` (into `out`, linearised by `partials`) through
/// the rails instead of ground: `sink` leaves at `vee`, `i − sink` at `vcc`.
fn rail_return<const N: usize>(
    s: &mut Stamper<'_>,
    i: f64,
    partials: [(Node, f64, f64); N],
    vcc: Node,
    vee: Node,
) {
    let (sink, source, d) = rail_split(i);
    let scaled = |k: f64| partials.map(|(n, g, v)| (n, k * g, v));
    s.flow(Node::GROUND, vee, sink, &scaled(d));
    s.flow(vcc, Node::GROUND, source, &scaled(d - 1.0));
}

/// Op-amp parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct OpAmpParams {
    /// Open-loop DC gain (V/V).
    pub aol: f64,
    /// Gain-bandwidth product (Hz).
    pub gbw: f64,
    /// Slew rate (V/s).
    pub sr: f64,
    pub rout: f64,
    /// Differential input resistance.
    pub rin: f64,
    /// Input offset voltage.
    pub vos: f64,
    /// Output swing limit inside each rail.
    pub vdrop: f64,
    /// Quiescent supply current.
    pub iq: f64,
}

const OPAMP: [Param; 8] = [
    param(&["AOL"], 1e5),
    param(&["GBW"], 1e6),
    param(&["SR"], 0.5e6),
    param(&["ROUT"], 75.0),
    param(&["RIN"], 2e6),
    param(&["VOS"], 0.0),
    param(&["VDROP"], 1.5),
    param(&["IQ"], 1.7e-3),
];

impl OpAmpParams {
    /// Read parameters (unknown names are an error).
    pub fn from_model(given: &ModelParams) -> Result<Self, String> {
        let [aol, gbw, sr, rout, rin, vos, vdrop, iq] = read("op-amp", &OPAMP, given)?;
        if aol <= 1.0 || gbw <= 0.0 || sr <= 0.0 || rout <= 0.0 || rin <= 0.0 {
            return Err("op-amp AOL must be > 1 and GBW, SR, ROUT, RIN > 0".into());
        }
        if vdrop < 0.0 || iq < 0.0 {
            return Err("op-amp VDROP and IQ must be >= 0".into());
        }
        Ok(Self {
            aol,
            gbw,
            sr,
            rout,
            rin,
            vos,
            vdrop,
            iq,
        })
    }
}

/// Smooth clamp of `v` into `[lo, hi]`: current leaving the clamped node and
/// its partials with respect to `v`, `hi`, `lo`.
fn clamp_current(v: f64, hi: f64, lo: f64) -> (f64, [f64; 3]) {
    let (up, s_up) = softplus((v - hi) / V_CLAMP);
    let (down, s_down) = softplus((lo - v) / V_CLAMP);
    let i = G_CLAMP * V_CLAMP * (up - down);
    (
        i,
        [
            G_CLAMP * (s_up + s_down),
            -G_CLAMP * s_up,
            -G_CLAMP * s_down,
        ],
    )
}

/// Op-amp with pins `[in+, in-, out, v+, v-]`. Internal node: the integrator.
#[derive(Debug, Clone)]
pub struct OpAmp {
    id: String,
    pins: [Node; 5],
    params: OpAmpParams,
}

impl OpAmp {
    /// An op-amp on pins `[in+, in-, out, v+, v-]`.
    pub fn new(id: String, pins: [Node; 5], params: OpAmpParams) -> Self {
        Self { id, pins, params }
    }
}

impl Device for OpAmp {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        self.pins.to_vec()
    }

    fn internal_count(&self) -> usize {
        1
    }

    fn state_count(&self) -> usize {
        2
    }

    fn is_nonlinear(&self) -> bool {
        true
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, slots: Slots) {
        let params = &self.params;
        let [inp, inn, out, vcc, vee] = self.pins;
        let stage_node = stamper.internal(slots, 0);
        stamper.conductance(inp, inn, 1.0 / params.rin);
        stamper.current(vcc, vee, params.iq);

        // Integrator: gm·vd (saturating at SR·C) into R ∥ C with the pole at GBW/AOL.
        let r = params.aol / (2.0 * std::f64::consts::PI * params.gbw * C_INT);
        let gm = params.aol / r;
        let imax = params.sr * C_INT;
        let vd = ctx.voltage_at(inp) - ctx.voltage_at(inn);
        let (i_in, slope) = saturate(gm * (vd + params.vos), imax);
        stamper.conductance(stage_node, Node::GROUND, 1.0 / r);
        capacitor(stamper, ctx, stage_node, Node::GROUND, C_INT, slots.state);
        stamper.flow(
            Node::GROUND,
            stage_node,
            i_in,
            &[
                (inp, gm * slope, ctx.voltage_at(inp)),
                (inn, -gm * slope, ctx.voltage_at(inn)),
            ],
        );

        // Keep the integrator within the output swing.
        let (v1, vp, vn) = (
            ctx.voltage_at(stage_node),
            ctx.voltage_at(vcc),
            ctx.voltage_at(vee),
        );
        let (hi, lo) = (vp - params.vdrop, vn + params.vdrop);
        let (i, [d_v, d_hi, d_lo]) = clamp_current(v1, hi.max(lo), lo.min(hi));
        stamper.flow(
            stage_node,
            Node::GROUND,
            i,
            &[(stage_node, d_v, v1), (vcc, d_hi, vp), (vee, d_lo, vn)],
        );

        // Output: Thevenin source V(n1) behind ROUT, returning through the rails.
        let g = 1.0 / params.rout;
        stamper.add(out.0, out.0, g);
        stamper.add(out.0, stage_node.0, -g);
        let i_out = g * (ctx.voltage_at(out) - ctx.voltage_at(stage_node));
        rail_return(
            stamper,
            i_out,
            [
                (out, g, ctx.voltage_at(out)),
                (stage_node, -g, ctx.voltage_at(stage_node)),
            ],
            vcc,
            vee,
        );
    }
}

/// Comparator parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct ComparatorParams {
    /// Response time constant (s).
    pub td: f64,
    /// Input width of the switching step (V).
    pub vw: f64,
    pub vos: f64,
    /// Push-pull output resistance.
    pub rout: f64,
    /// Open collector (to the negative rail) instead of push-pull.
    pub open_collector: bool,
    /// On-resistance of the open-collector transistor.
    pub ron: f64,
    pub iq: f64,
}

const COMPARATOR: [Param; 7] = [
    param(&["TD"], 100e-9),
    param(&["VW"], 1e-3),
    param(&["VOS"], 0.0),
    param(&["ROUT"], 50.0),
    param(&["OC"], 0.0),
    param(&["RON"], 20.0),
    param(&["IQ"], 0.4e-3),
];

impl ComparatorParams {
    /// Read parameters (unknown names are an error).
    pub fn from_model(given: &ModelParams) -> Result<Self, String> {
        let [td, vw, vos, rout, oc, ron, iq] = read("comparator", &COMPARATOR, given)?;
        if td <= 0.0 || vw <= 0.0 || rout <= 0.0 || ron <= 0.0 || iq < 0.0 {
            return Err("comparator TD, VW, ROUT, RON must be > 0 and IQ >= 0".into());
        }
        Ok(Self {
            td,
            vw,
            vos,
            rout,
            open_collector: oc != 0.0,
            ron,
            iq,
        })
    }
}

/// Comparator with pins `[in+, in-, out, v+, v-]`. Internal node: the
/// response state, 0 (output low) to 1 (output high).
#[derive(Debug, Clone)]
pub struct Comparator {
    id: String,
    pins: [Node; 5],
    params: ComparatorParams,
}

impl Comparator {
    /// A comparator on pins `[in+, in-, out, v+, v-]`.
    pub fn new(id: String, pins: [Node; 5], params: ComparatorParams) -> Self {
        Self { id, pins, params }
    }
}

impl Device for Comparator {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        self.pins.to_vec()
    }

    fn internal_count(&self) -> usize {
        1
    }

    fn state_count(&self) -> usize {
        2
    }

    fn is_nonlinear(&self) -> bool {
        true
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, slots: Slots) {
        let params = &self.params;
        let [inp, inn, out, vcc, vee] = self.pins;
        let x = stamper.internal(slots, 0);
        stamper.current(vcc, vee, params.iq);

        // State x relaxes towards step(vd) with time constant TD (1 S, TD farads).
        let (target, slope) =
            sigmoid((ctx.voltage_at(inp) - ctx.voltage_at(inn) + params.vos) / params.vw);
        let k = slope / params.vw;
        stamper.conductance(x, Node::GROUND, 1.0);
        capacitor(stamper, ctx, x, Node::GROUND, params.td, slots.state);
        stamper.flow(
            Node::GROUND,
            x,
            target,
            &[
                (inp, k, ctx.voltage_at(inp)),
                (inn, -k, ctx.voltage_at(inn)),
            ],
        );

        let (q, vo, vp, vn) = (
            ctx.voltage_at(x),
            ctx.voltage_at(out),
            ctx.voltage_at(vcc),
            ctx.voltage_at(vee),
        );
        if params.open_collector {
            // Transistor from out to v- conducts while the output is low.
            let g = (1.0 - q) / params.ron;
            let i = g * (vo - vn);
            let partials = [(out, g, vo), (vee, -g, vn), (x, -(vo - vn) / params.ron, q)];
            stamper.flow(out, vee, i, &partials);
        } else {
            // Output pulled to v- + q·(v+ − v-) through ROUT.
            let g = 1.0 / params.rout;
            let i = g * (vo - vn - q * (vp - vn));
            let partials = [
                (out, g, vo),
                (vcc, -g * q, vp),
                (vee, -g * (1.0 - q), vn),
                (x, -g * (vp - vn), q),
            ];
            stamper.flow(out, Node::GROUND, i, &partials);
            rail_return(stamper, i, partials, vcc, vee);
        }
    }
}
