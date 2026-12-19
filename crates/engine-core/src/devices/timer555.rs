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

use super::params::{p, read, ModelParams, Param};
use super::smooth::sigmoid;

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
    p(&["RDIV"], 5e3),
    p(&["VOH_DROP"], 1.7),
    p(&["ROUT"], 10.0),
    p(&["RDIS"], 15.0),
    p(&["RQ"], 2e3),
    p(&["TL"], 20e-9),
    p(&["VW"], 1e-3),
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
    p: TimerParams,
}

impl Timer555 {
    /// A 555 on pins `[gnd, trig, out, reset, ctrl, thr, dis, vcc]`.
    pub fn new(id: String, pins: [Node; 8], p: TimerParams) -> Self {
        Self { id, pins, p }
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

    fn stamp(&self, s: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let p = &self.p;
        let [gnd, trig, out, reset, ctrl, thr, dis, vcc] = self.pins;
        let low = s.internal(at, 0);
        let g = 1.0 / p.rdiv;
        s.conductance(vcc, ctrl, g);
        s.conductance(ctrl, low, g);
        s.conductance(low, gnd, g);
        s.conductance(vcc, gnd, 1.0 / p.rq);

        let x = ctx.x;
        let v = |n: Node| n.0.map_or(0.0, |i| x[i]);
        let (vw, snap) = match ctx.step() {
            Some(_) => (p.vw, SNAP),
            None => (p.vw.max(DC_VW), DC_SNAP),
        };
        // Comparators: set (trigger), reset by threshold, reset pin.
        let (set, ds) = sigmoid((v(low) - v(trig)) / vw);
        let (rth, dr) = sigmoid((v(thr) - v(ctrl)) / vw);
        let (rpin, dp) = sigmoid((v(gnd) + RESET_LEVEL - v(reset)) / vw);
        let (ds, dr, dp) = (ds / vw, dr / vw, dp / vw);

        // Latch target from the previous accepted q, pushed towards 0 or 1.
        let q_prev = ctx.states.hist[0][at.state];
        let held = sigmoid((q_prev - 0.5) / HOLD).0;
        let inner = set + (1.0 - set) * (1.0 - rth) * held;
        let target = (1.0 - rpin) * inner;
        // Relax towards it over this step (straight to it in DC).
        let w = ctx.step().map_or(1.0, |h| 1.0 - (-h / p.tl).exp());
        let q = q_prev + w * (target - q_prev);
        ctx.states.now[at.state] = q;
        // ∂q/∂V for each input pin.
        let d_set = w * (1.0 - rpin) * (1.0 - (1.0 - rth) * held);
        let d_rth = -w * (1.0 - rpin) * (1.0 - set) * held;
        let d_rpin = -w * inner;
        let dq = [
            (low, d_set * ds),
            (trig, -d_set * ds),
            (thr, d_rth * dr),
            (ctrl, -d_rth * dr),
            (gnd, d_rpin * dp),
            (reset, -d_rpin * dp),
        ];

        // A current i = a·b where a depends on q and b = V(x) − V(y): add the
        // q partials (scaled by ∂a/∂q · b) to b's own.
        let product = |s: &mut Stamper<'_>,
                       from: Node,
                       to: Node,
                       a: f64,
                       da_dq: f64,
                       b: f64,
                       pins: [(Node, f64); 2]| {
            let mut partials: Vec<(Node, f64, f64)> =
                pins.iter().map(|&(n, sign)| (n, a * sign, v(n))).collect();
            partials.extend(dq.iter().map(|&(n, d)| (n, da_dq * d * b, v(n))));
            s.flow(from, to, a * b, &partials);
        };
        // The stages see q snapped to 0 or 1, so a nearly set latch does not
        // leak through the discharge transistor (which could otherwise
        // balance the timing current and stall the threshold just short of
        // tripping).
        let (on, d_on) = sigmoid((q - 0.5) / snap);
        let d_on = d_on / snap;
        let go = 1.0 / p.rout;
        // High side: vcc − VOH_DROP − out, from vcc.
        let b_hi = v(vcc) - p.voh_drop - v(out);
        product(
            s,
            vcc,
            out,
            on * go,
            go * d_on,
            b_hi,
            [(vcc, 1.0), (out, -1.0)],
        );
        // Low side and discharge: to gnd while q is low.
        let b_lo = v(out) - v(gnd);
        product(
            s,
            out,
            gnd,
            (1.0 - on) * go,
            -go * d_on,
            b_lo,
            [(out, 1.0), (gnd, -1.0)],
        );
        let gd = 1.0 / p.rdis;
        let b_dis = v(dis) - v(gnd);
        product(
            s,
            dis,
            gnd,
            (1.0 - on) * gd,
            -gd * d_on,
            b_dis,
            [(dis, 1.0), (gnd, -1.0)],
        );
    }
}
