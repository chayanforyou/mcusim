//! Junction diode, SPICE level 1: Shockley current with reverse breakdown,
//! series resistance, depletion and diffusion charge. Zeners and LEDs are this
//! model with suitable parameters.

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::junction::{depletion, limit, pn, vcrit, VT_300K};
use super::params::{p, read, ModelParams, Param};

/// Diode parameters (SPICE names in brackets).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DiodeParams {
    /// Saturation current [IS], A.
    pub is: f64,
    /// Emission coefficient [N].
    pub n: f64,
    /// Series resistance [RS], Ω (0 = none).
    pub rs: f64,
    /// Zero-bias junction capacitance [CJO], F.
    pub cjo: f64,
    /// Junction potential [VJ], V.
    pub vj: f64,
    /// Grading coefficient [M].
    pub m: f64,
    /// Forward-bias depletion capacitance coefficient [FC].
    pub fc: f64,
    /// Transit time [TT], s.
    pub tt: f64,
    /// Reverse breakdown voltage [BV], V (`None` = no breakdown).
    pub bv: Option<f64>,
    /// Current at the breakdown voltage [IBV], A.
    pub ibv: f64,
    /// Breakdown emission coefficient [NBV] (default: N).
    pub nbv: f64,
}

const TABLE: [Param; 16] = [
    p(&["IS"], 1e-14),
    p(&["N"], 1.0),
    p(&["RS"], 0.0),
    p(&["CJO", "CJ0", "CJ"], 0.0),
    p(&["VJ", "PB"], 1.0),
    p(&["M", "MJ"], 0.5),
    p(&["FC"], 0.5),
    p(&["TT"], 0.0),
    p(&["BV"], f64::NAN),
    p(&["IBV"], 1e-3),
    p(&["NBV"], f64::NAN), // defaults to N, as in ngspice
    // Accepted and ignored: temperature behaviour (we simulate at TNOM = 27 °C) and noise.
    p(&["EG"], 1.11),
    p(&["XTI"], 3.0),
    p(&["TNOM"], 27.0),
    p(&["KF"], 0.0),
    p(&["AF"], 1.0),
];

impl DiodeParams {
    /// True if `name` is a parameter this model reads (or accepts and ignores).
    pub fn accepts(name: &str) -> bool {
        super::params::accepts(&TABLE, name)
    }

    /// Read SPICE parameters (unknown names are an error).
    pub fn from_spice(given: &ModelParams) -> Result<Self, String> {
        let [is, n, rs, cjo, vj, m, fc, tt, bv, ibv, nbv, ..] = read("diode", &TABLE, given)?;
        let nbv = if nbv.is_nan() { n } else { nbv };
        let positive = [("IS", is), ("N", n), ("VJ", vj), ("IBV", ibv), ("NBV", nbv)];
        if let Some((name, _)) = positive.iter().find(|(_, v)| *v <= 0.0) {
            return Err(format!("diode parameter {name} must be > 0"));
        }
        if rs < 0.0
            || cjo < 0.0
            || tt < 0.0
            || !(0.0..1.0).contains(&m)
            || !(0.0..1.0).contains(&fc)
        {
            return Err("diode RS, CJO, TT must be >= 0 and M, FC in [0, 1)".into());
        }
        if bv <= 0.0 {
            return Err("diode BV must be > 0".into());
        }
        Ok(Self {
            is,
            n,
            rs,
            cjo,
            vj,
            m,
            fc,
            tt,
            bv: (!bv.is_nan()).then_some(bv),
            ibv,
            nbv,
        })
    }
}

/// A junction diode, conducting from `anode` to `cathode`.
/// States: limited junction voltage, junction charge and its derivative.
#[derive(Debug, Clone)]
pub struct Diode {
    id: String,
    anode: Node,
    cathode: Node,
    p: DiodeParams,
    /// Breakdown knee, adjusted so the current at `-BV` is `IBV` (as SPICE does).
    bv_eff: Option<f64>,
}

impl Diode {
    /// A diode with the given parameters.
    pub fn new(id: String, anode: Node, cathode: Node, p: DiodeParams) -> Self {
        let bv_eff =
            p.bv.map(|bv| breakdown_knee(bv, p.ibv, p.is, p.nbv * VT_300K));
        Self {
            id,
            anode,
            cathode,
            p,
            bv_eff,
        }
    }

    fn vte(&self) -> f64 {
        self.p.n * VT_300K
    }

    /// Junction current and conductance at `v` (without gmin).
    pub fn eval(&self, v: f64) -> (f64, f64) {
        let (is, vte) = (self.p.is, self.vte());
        match self.bv_eff {
            Some(bv) if v < -bv && v < -3.0 * vte => {
                let vtb = self.p.nbv * VT_300K;
                let e = (-(bv + v) / vtb).exp();
                (-is * e, is * e / vtb)
            }
            _ => pn(v, is, vte),
        }
    }
}

/// Voltage where the breakdown exponential is centred so that the diode
/// carries `ibv` at `-bv` (SPICE's iteration for `tBrkdwnV`).
fn breakdown_knee(bv: f64, ibv: f64, is: f64, vtb: f64) -> f64 {
    if ibv < is * bv / VT_300K {
        return bv;
    }
    let mut xbv = bv - vtb * (1.0 + ibv / is).ln();
    for _ in 0..25 {
        xbv = bv - vtb * (ibv / is + 1.0 - xbv / VT_300K).ln();
        let xcbv = is * (((bv - xbv) / vtb).exp() - 1.0 + xbv / VT_300K);
        if (xcbv - ibv).abs() <= 1e-3 * ibv {
            break;
        }
    }
    xbv
}

impl Device for Diode {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.anode, self.cathode]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        vec![(self.anode, self.cathode)]
    }

    fn internal_count(&self) -> usize {
        usize::from(self.p.rs > 0.0)
    }

    fn state_count(&self) -> usize {
        3
    }

    fn is_nonlinear(&self) -> bool {
        true
    }

    fn stamp(&self, s: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        // With RS the junction sits between an internal node and the cathode.
        let a = if self.p.rs > 0.0 {
            let j = s.internal(at, 0);
            s.conductance(self.anode, j, 1.0 / self.p.rs);
            j
        } else {
            self.anode
        };
        let v_iter = ctx.v(a) - ctx.v(self.cathode);
        let v_old = ctx.states.now[at.state];
        let vte = self.vte();
        let (v, limited) = match self.bv_eff {
            // In breakdown, limit the mirrored voltage around the knee.
            Some(bv) if v_iter < (-bv + 10.0 * self.p.nbv * VT_300K).min(0.0) => {
                let vtb = self.p.nbv * VT_300K;
                let (u, l) = limit(-(v_iter + bv), -(v_old + bv), vtb, vcrit(self.p.is, vtb));
                (-(u + bv), l)
            }
            _ => limit(v_iter, v_old, vte, vcrit(self.p.is, vte)),
        };
        ctx.limited |= limited;
        ctx.states.now[at.state] = v;

        let (id, gd) = self.eval(v);
        // Charge: depletion plus diffusion (TT times the junction current).
        let (qd, cd) = depletion(v, self.p.cjo, self.p.vj, self.p.m, self.p.fc);
        let (a0, ic) = ctx.ddt(at.state + 1, qd + self.p.tt * id);
        let g = gd + ctx.gmin + a0 * (cd + self.p.tt * gd);
        let i = id + ctx.gmin * v + ic;
        s.conductance(a, self.cathode, g);
        s.current(a, self.cathode, i - g * v);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn diode(given: &[(&str, f64)]) -> Diode {
        let m = given.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect();
        Diode::new(
            "D".into(),
            Node(Some(0)),
            Node::GROUND,
            DiodeParams::from_spice(&m).unwrap(),
        )
    }

    #[test]
    fn breakdown_carries_ibv_at_bv() {
        let d = diode(&[("BV", 5.1), ("IBV", 5e-3)]);
        let (i, _) = d.eval(-5.1);
        assert!((i + 5e-3).abs() < 1e-5, "i = {i}");
    }

    #[test]
    fn current_and_conductance_are_consistent() {
        let d = diode(&[("BV", 6.0), ("N", 1.5)]);
        for v in [-7.0, -6.2, -3.0, -0.2, -0.05, 0.0, 0.4, 0.7] {
            let h = 1e-7;
            let g = (d.eval(v + h).0 - d.eval(v - h).0) / (2.0 * h);
            let (_, gd) = d.eval(v);
            assert!(
                (g - gd).abs() <= 1e-4 * gd.abs() + 1e-18,
                "v = {v}: {g} vs {gd}"
            );
        }
    }

    #[test]
    fn rejects_unknown_and_bad_parameters() {
        let bad = |k: &str, v: f64| {
            DiodeParams::from_spice(&ModelParams::from([(k.into(), v)])).unwrap_err()
        };
        assert!(bad("XYZ", 1.0).contains("unknown"));
        assert!(bad("IS", 0.0).contains("IS"));
        assert!(bad("M", 1.0).contains("M, FC"));
    }
}
