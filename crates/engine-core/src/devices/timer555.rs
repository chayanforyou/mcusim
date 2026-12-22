//! 555 timer macro-model, pins in datasheet order
//! `[gnd, trig, out, reset, ctrl, thr, dis, vcc]`.
//!
//! - A `RDIV` ×3 divider from vcc sets `ctrl` (2/3 vcc) and an internal node
//!   at 1/3 vcc.
//! - Trigger below 1/3 sets the latch, threshold above `ctrl` resets it, the
//!   reset pin below 0.7 V forces it low; trigger wins over threshold, reset
//!   over both (datasheet function table). Comparators are smooth steps of
//!   width `VW`.
//! - The latch output `q` is a state: each time step it relaxes, with time
//!   constant `TL`, towards the latch function of the inputs and of the
//!   previous accepted `q` pushed to 0 or 1 (regeneration). Edges are thus
//!   fast but continuous in time, which the step control can resolve.
//! - Output: high side to `vcc − VOH_DROP` and low side to gnd, each through
//!   `ROUT`, switched by `q` (snapped to 0 or 1); the discharge transistor (`RDIS` to gnd)
//!   conducts while the output is low. `RQ` from vcc to gnd stands for the
//!   rest of the supply current.

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::params::{param, read, ModelParams, Param};
use super::smooth::sigmoid;

/// Pins the latch's state depends on.
const LATCH_PINS: usize = 6;

/// Reset pin threshold above the ground pin (V).
const RESET_LEVEL: f64 = 0.7;
/// Width of the latch regeneration (how hard the previous `q` is pushed
/// towards 0 or 1).
const HOLD: f64 = 0.05;
/// Width of the snap of `q` for the output stages in transient. A partly
/// reset latch settles on its upper branch, which ends (saddle-node) near
/// q = 0.5 + 2.45·HOLD ≈ 0.62. The snap must be fully on over that whole
/// branch: at 0.02 the discharge leak there (≈ 2.5e-3/RDIS) balanced timing
/// currents up to about 1 mA and parked the threshold just under 2/3 vcc.
/// At HOLD/10 the leak is below 1e-10 A.
const SNAP: f64 = HOLD / 10.0;
/// In the DC operating point, comparator width and snap are at least these:
/// an astable 555 has no stable DC state, only the balance point at
/// 1/3 vcc, whose loop gain the sharp transient widths make far too high
/// for Newton. The transient leaves that point within the first steps.
const DC_VW: f64 = 50e-3;
const DC_SNAP: f64 = 0.2;

/// 555 parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct TimerParams {
    pub rdiv: f64,
    pub voh_drop: f64,
    pub rout: f64,
    pub rdis: f64,
    pub rq: f64,
    pub tl: f64,
    pub vw: f64,
}

const TABLE: [Param; 7] = [
    param(&["RDIV"], 5e3),
    param(&["VOH_DROP"], 1.7),
    param(&["ROUT"], 10.0),
    param(&["RDIS"], 15.0),
    param(&["RQ"], 2e3),
    param(&["TL"], 20e-9),
    param(&["VW"], 1e-3),
];

impl TimerParams {
    /// Read parameters (unknown names are an error).
    pub fn from_model(given: &ModelParams) -> Result<Self, String> {
        let [rdiv, voh_drop, rout, rdis, rq, tl, vw] = read("555", &TABLE, given)?;
        if [rdiv, rout, rdis, rq, tl, vw].iter().any(|x| *x <= 0.0) || voh_drop < 0.0 {
            return Err("555 RDIV, ROUT, RDIS, RQ, TL, VW must be > 0 and VOH_DROP >= 0".into());
        }
        Ok(Self {
            rdiv,
            voh_drop,
            rout,
            rdis,
            rq,
            tl,
            vw,
        })
    }
}

/// A 555 timer. Internal node: the 1/3 tap of the divider. State: `q`.
#[derive(Debug, Clone)]
pub struct Timer555 {
    id: String,
    pins: [Node; 8],
    params: TimerParams,
}

impl Timer555 {
    /// A 555 on pins `[gnd, trig, out, reset, ctrl, thr, dis, vcc]`.
    pub fn new(id: String, pins: [Node; 8], params: TimerParams) -> Self {
        Self { id, pins, params }
    }
}

impl Device for Timer555 {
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
        1
    }

    fn is_nonlinear(&self) -> bool {
        true
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, slots: Slots) {
        let params = &self.params;
        let [gnd, trig, out, reset, ctrl, thr, dis, vcc] = self.pins;
        let low = stamper.internal(slots, 0);
        let divider_conductance = 1.0 / params.rdiv;
        stamper.conductance(vcc, ctrl, divider_conductance);
        stamper.conductance(ctrl, low, divider_conductance);
        stamper.conductance(low, gnd, divider_conductance);
        stamper.conductance(vcc, gnd, 1.0 / params.rq);

        let iterate = ctx.iterate;
        let v = |n: Node| n.0.map_or(0.0, |i| iterate[i]);
        let (vw, snap) = match ctx.step() {
            Some(_) => (params.vw, SNAP),
            None => (params.vw.max(DC_VW), DC_SNAP),
        };
        // Comparators: set (trigger), reset by threshold, reset pin.
        let (set, ds) = sigmoid((v(low) - v(trig)) / vw);
        let (rth, dr) = sigmoid((v(thr) - v(ctrl)) / vw);
        let (rpin, dp) = sigmoid((v(gnd) + RESET_LEVEL - v(reset)) / vw);
        let (ds, dr, dp) = (ds / vw, dr / vw, dp / vw);

        // Latch target from the previous accepted q, pushed towards 0 or 1.
        let q_prev = ctx.states.history[0][slots.state];
        let held = sigmoid((q_prev - 0.5) / HOLD).0;
        let inner = set + (1.0 - set) * (1.0 - rth) * held;
        let target = (1.0 - rpin) * inner;
        // Relax towards it over this step (straight to it in DC).
        let settling = ctx.step().map_or(1.0, |h| 1.0 - (-h / params.tl).exp());
        let q = q_prev + settling * (target - q_prev);
        ctx.states.now[slots.state] = q;
        // ∂q/∂V for each input pin.
        let d_set = settling * (1.0 - rpin) * (1.0 - (1.0 - rth) * held);
        let d_rth = -settling * (1.0 - rpin) * (1.0 - set) * held;
        let d_rpin = -settling * inner;
        let dq: [(Node, f64); LATCH_PINS] = [
            (low, d_set * ds),
            (trig, -d_set * ds),
            (thr, d_rth * dr),
            (ctrl, -d_rth * dr),
            (gnd, d_rpin * dp),
            (reset, -d_rpin * dp),
        ];

        // A current i = a·b where a depends on q and b = V(x) − V(y): add the
        // q partials (scaled by ∂a/∂q · b) to b's own.
        let product = |stamper: &mut Stamper<'_>,
                       from: Node,
                       to: Node,
                       a: f64,
                       da_dq: f64,
                       b: f64,
                       pins: [(Node, f64); 2]| {
            // `b`'s two pins, then the latch's.
            let mut partials = [(Node::GROUND, 0.0, 0.0); 2 + LATCH_PINS];
            let own = pins.iter().map(|&(n, sign)| (n, a * sign, v(n)));
            let latch = dq.iter().map(|&(n, d)| (n, da_dq * d * b, v(n)));
            (partials.iter_mut().zip(own.chain(latch))).for_each(|(slot, p)| *slot = p);
            stamper.flow(from, to, a * b, &partials);
        };
        // The stages see q snapped to 0 or 1, so a nearly set latch does not
        // leak through the discharge transistor (which could otherwise
        // balance the timing current and stall the threshold just short of
        // tripping).
        let (on, d_on) = sigmoid((q - 0.5) / snap);
        let d_on = d_on / snap;
        let out_conductance = 1.0 / params.rout;
        // High side: vcc − VOH_DROP − out, from vcc.
        let b_hi = v(vcc) - params.voh_drop - v(out);
        product(
            stamper,
            vcc,
            out,
            on * out_conductance,
            out_conductance * d_on,
            b_hi,
            [(vcc, 1.0), (out, -1.0)],
        );
        // Low side and discharge: to gnd while q is low.
        let b_lo = v(out) - v(gnd);
        product(
            stamper,
            out,
            gnd,
            (1.0 - on) * out_conductance,
            -out_conductance * d_on,
            b_lo,
            [(out, 1.0), (gnd, -1.0)],
        );
        let discharge_conductance = 1.0 / params.rdis;
        let b_dis = v(dis) - v(gnd);
        product(
            stamper,
            dis,
            gnd,
            (1.0 - on) * discharge_conductance,
            -discharge_conductance * d_on,
            b_dis,
            [(dis, 1.0), (gnd, -1.0)],
        );
    }
}
