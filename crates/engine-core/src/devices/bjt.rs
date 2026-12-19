//! Bipolar junction transistor: the Gummel–Poon model as SPICE implements it
//! (ngspice BJT level 1) at the nominal temperature.
//!
//! Supported: forward/reverse Early effect (VAF, VAR), high injection (IKF,
//! IKR, NKF), base-emitter and base-collector leakage (ISE/NE, ISC/NC),
//! series resistances (RB, RC, RE), depletion charge (CJE, CJC with XCJC) and
//! diffusion charge (TF with XTF/VTF/ITF, TR). Not supported (an error if
//! given): excess phase PTF, current-dependent base resistance IRB, substrate
//! capacitance CJS.

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::junction::{depletion, limit, pn, vcrit, VT_300K};
use super::params::{p, read, ModelParams, Param};

/// Gummel–Poon parameters (SPICE names; 0 means "infinite" for VAF, VAR, IKF, IKR, VTF).
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct BjtParams {
    pub is: f64,
    pub bf: f64,
    pub nf: f64,
    pub vaf: f64,
    pub ikf: f64,
    pub ise: f64,
    pub ne: f64,
    pub br: f64,
    pub nr: f64,
    pub var: f64,
    pub ikr: f64,
    pub isc: f64,
    pub nc: f64,
    pub nkf: f64,
    pub rb: f64,
    pub re: f64,
    pub rc: f64,
    pub cje: f64,
    pub vje: f64,
    pub mje: f64,
    pub cjc: f64,
    pub vjc: f64,
    pub mjc: f64,
    pub xcjc: f64,
    pub fc: f64,
    pub tf: f64,
    pub xtf: f64,
    pub vtf: f64,
    pub itf: f64,
    pub tr: f64,
}

const TABLE: [Param; 46] = [
    p(&["IS"], 1e-16),
    p(&["BF"], 100.0),
    p(&["NF"], 1.0),
    p(&["VAF", "VA"], 0.0),
    p(&["IKF", "IK"], 0.0),
    p(&["ISE"], 0.0),
    p(&["NE"], 1.5),
    p(&["BR"], 1.0),
    p(&["NR"], 1.0),
    p(&["VAR", "VB"], 0.0),
    p(&["IKR"], 0.0),
    p(&["ISC"], 0.0),
    p(&["NC"], 2.0),
    p(&["NKF", "NK"], 0.5),
    p(&["RB"], 0.0),
    p(&["RE"], 0.0),
    p(&["RC"], 0.0),
    p(&["CJE"], 0.0),
    p(&["VJE", "PE"], 0.75),
    p(&["MJE", "ME"], 0.33),
    p(&["CJC"], 0.0),
    p(&["VJC", "PC"], 0.75),
    p(&["MJC", "MC"], 0.33),
    p(&["XCJC"], 1.0),
    p(&["FC"], 0.5),
    p(&["TF"], 0.0),
    p(&["XTF"], 0.0),
    p(&["VTF"], 0.0),
    p(&["ITF"], 0.0),
    p(&["TR"], 0.0),
    // Unsupported unless zero.
    p(&["PTF"], 0.0),
    p(&["IRB"], 0.0),
    p(&["CJS", "CCS"], 0.0),
    // Accepted and ignored: RBM only matters with IRB; substrate junction
    // shape only with CJS; temperature (we run at TNOM) and noise.
    p(&["RBM"], 0.0),
    p(&["VJS", "PS"], 0.75),
    p(&["MJS", "MS"], 0.0),
    p(&["ISS"], 0.0),
    p(&["NS"], 1.0),
    p(&["EG"], 1.11),
    p(&["XTI"], 3.0),
    p(&["XTB"], 0.0),
    p(&["TNOM"], 27.0),
    p(&["KF"], 0.0),
    p(&["AF"], 1.0),
    p(&["QUASIMOD"], 0.0),
    p(&["SUBS"], 1.0),
];

impl BjtParams {
    /// True if `name` is a parameter this model reads (or accepts and ignores).
    pub fn accepts(name: &str) -> bool {
        super::params::accepts(&TABLE, name)
    }

    /// Read SPICE parameters (unknown or unsupported names are an error).
    pub fn from_spice(given: &ModelParams) -> Result<Self, String> {
        let v = read("BJT", &TABLE, given)?;
        let [is, bf, nf, vaf, ikf, ise, ne, br, nr, var, ikr, isc, nc, nkf, rb, re, rc, cje, vje, mje, cjc, vjc, mjc, xcjc, fc, tf, xtf, vtf, itf, tr, ptf, irb, cjs, ..] =
            v;
        for (name, x) in [("PTF (excess phase)", ptf), ("IRB", irb), ("CJS", cjs)] {
            if x != 0.0 {
                return Err(format!("BJT parameter {name} is not supported yet"));
            }
        }
        let pos = [
            ("IS", is),
            ("BF", bf),
            ("NF", nf),
            ("BR", br),
            ("NR", nr),
            ("NE", ne),
            ("NC", nc),
        ];
        if let Some((name, _)) = pos.iter().find(|(_, x)| *x <= 0.0) {
            return Err(format!("BJT parameter {name} must be > 0"));
        }
        let non_neg = [
            ("VAF", vaf),
            ("VAR", var),
            ("IKF", ikf),
            ("IKR", ikr),
            ("ISE", ise),
            ("ISC", isc),
            ("RB", rb),
            ("RE", re),
            ("RC", rc),
            ("CJE", cje),
            ("CJC", cjc),
            ("TF", tf),
            ("TR", tr),
            ("XTF", xtf),
            ("VTF", vtf),
            ("ITF", itf),
        ];
        if let Some((name, _)) = non_neg.iter().find(|(_, x)| *x < 0.0) {
            return Err(format!("BJT parameter {name} must be >= 0"));
        }
        if !(0.0..=1.0).contains(&xcjc)
            || !(0.0..1.0).contains(&fc)
            || !(0.0..1.0).contains(&mje)
            || !(0.0..1.0).contains(&mjc)
            || vje <= 0.0
            || vjc <= 0.0
            || nkf <= 0.0
        {
            return Err(
                "BJT XCJC must be in [0, 1], FC, MJE, MJC in [0, 1), VJE, VJC, NKF > 0".into(),
            );
        }
        Ok(Self {
            is,
            bf,
            nf,
            vaf,
            ikf,
            ise,
            ne,
            br,
            nr,
            var,
            ikr,
            isc,
            nc,
            nkf,
            rb,
            re,
            rc,
            cje,
            vje,
            mje,
            cjc,
            vjc,
            mjc,
            xcjc,
            fc,
            tf,
            xtf,
            vtf,
            itf,
            tr,
        })
    }
}

/// `1/x`, with 0 standing for an infinite parameter.
fn inv(x: f64) -> f64 {
    if x > 0.0 {
        1.0 / x
    } else {
        0.0
    }
}

/// A bipolar transistor. States: limited V_BE and V_BC, then charge and its
/// derivative for the B-E, B-C and external-base-to-collector junctions.
#[derive(Debug, Clone)]
pub struct Bjt {
    id: String,
    c: Node,
    b: Node,
    e: Node,
    /// +1 for NPN, -1 for PNP.
    sign: f64,
    p: BjtParams,
}

impl Bjt {
    /// A transistor between collector `c`, base `b` and emitter `e`.
    pub fn new(id: String, [c, b, e]: [Node; 3], pnp: bool, p: BjtParams) -> Self {
        Self {
            id,
            c,
            b,
            e,
            sign: if pnp { -1.0 } else { 1.0 },
            p,
        }
    }

    /// Internal (or external, without resistance) collector, base and emitter.
    fn inner(&self, s: &mut Stamper<'_>, at: Slots) -> [Node; 3] {
        let mut k = 0;
        let mut inner = |outer: Node, r: f64, s: &mut Stamper<'_>| {
            if r > 0.0 {
                let n = s.internal(at, k);
                k += 1;
                s.conductance(outer, n, 1.0 / r);
                n
            } else {
                outer
            }
        };
        [
            inner(self.c, self.p.rc, s),
            inner(self.b, self.p.rb, s),
            inner(self.e, self.p.re, s),
        ]
    }
}

impl Device for Bjt {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.c, self.b, self.e]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        vec![(self.b, self.c), (self.b, self.e)]
    }

    fn internal_count(&self) -> usize {
        [self.p.rc, self.p.rb, self.p.re]
            .iter()
            .filter(|r| **r > 0.0)
            .count()
    }

    fn state_count(&self) -> usize {
        8
    }

    fn is_nonlinear(&self) -> bool {
        true
    }

    fn stamp(&self, s: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let p = &self.p;
        let ty = self.sign;
        let [cp, bp, ep] = self.inner(s, at);
        let vt = VT_300K;
        let st = at.state;

        // Junction voltages in NPN polarity, limited as SPICE does.
        let vcrit = vcrit(p.is, vt);
        let (vbe, l1) = limit(ty * (ctx.v(bp) - ctx.v(ep)), ctx.states.now[st], vt, vcrit);
        let (vbc, l2) = limit(
            ty * (ctx.v(bp) - ctx.v(cp)),
            ctx.states.now[st + 1],
            vt,
            vcrit,
        );
        ctx.limited |= l1 || l2;
        ctx.states.now[st] = vbe;
        ctx.states.now[st + 1] = vbc;

        let gmin = ctx.gmin;
        let (cbe, gbe) = pn(vbe, p.is, p.nf * vt);
        let (cbc, gbc) = pn(vbc, p.is, p.nr * vt);
        let (cben, gben) = if p.ise > 0.0 {
            pn(vbe, p.ise, p.ne * vt)
        } else {
            (0.0, 0.0)
        };
        let (cbcn, gbcn) = if p.isc > 0.0 {
            pn(vbc, p.isc, p.nc * vt)
        } else {
            (0.0, 0.0)
        };
        let (cben, gben) = (cben + gmin * vbe, gben + gmin);
        let (cbcn, gbcn) = (cbcn + gmin * vbc, gbcn + gmin);

        // Normalised base charge qb and its partials.
        let (ivaf, ivar, oik, oikr) = (inv(p.vaf), inv(p.var), inv(p.ikf), inv(p.ikr));
        let q1 = 1.0 / (1.0 - ivaf * vbc - ivar * vbe);
        let (qb, dqbdve, dqbdvc) = if oik == 0.0 && oikr == 0.0 {
            (q1, q1 * q1 * ivar, q1 * q1 * ivaf)
        } else {
            let q2 = oik * cbe + oikr * cbc;
            let arg = (1.0 + 4.0 * q2).max(0.0);
            let (sq, dsq) = if arg > 0.0 {
                (arg.powf(p.nkf), 4.0 * p.nkf * arg.powf(p.nkf - 1.0))
            } else {
                (1.0, 0.0)
            };
            let qb = q1 * (1.0 + sq) / 2.0;
            (
                qb,
                q1 * (qb * ivar + 0.5 * dsq * oik * gbe),
                q1 * (qb * ivaf + 0.5 * dsq * oikr * gbc),
            )
        };

        // Terminal currents (NPN polarity) and their partials.
        let ic = (cbe - cbc) / qb - cbc / p.br - cbcn;
        let ib = cbe / p.bf + cben + cbc / p.br + cbcn;
        let gpi = gbe / p.bf + gben;
        let gmu = gbc / p.br + gbcn;
        let go = (gbc + (cbe - cbc) * dqbdvc / qb) / qb;
        let gm = (gbe - (cbe - cbc) * dqbdve / qb) / qb - go;

        // Charges: diffusion (TF modulated by XTF/VTF/ITF, TR) plus depletion.
        let (mut cbe_q, mut gbe_q, mut geqcb) = (cbe, gbe, 0.0);
        if p.tf != 0.0 && vbe > 0.0 {
            let ovtf = inv(1.44 * p.vtf);
            let (mut argtf, mut arg2, mut arg3) = (0.0, 0.0, 0.0);
            if p.xtf != 0.0 {
                argtf = p.xtf;
                if ovtf != 0.0 {
                    argtf *= (vbc * ovtf).exp();
                }
                arg2 = argtf;
                if p.itf != 0.0 {
                    let t = cbe / (cbe + p.itf);
                    argtf *= t * t;
                    arg2 = argtf * (3.0 - 2.0 * t);
                }
                arg3 = cbe * argtf * ovtf;
            }
            cbe_q = cbe * (1.0 + argtf) / qb;
            gbe_q = (gbe * (1.0 + arg2) - cbe_q * dqbdve) / qb;
            geqcb = p.tf * (arg3 - cbe_q * dqbdvc) / qb;
        }
        let (qje, cje) = depletion(vbe, p.cje, p.vje, p.mje, p.fc);
        let (qjc, cjc) = depletion(vbc, p.cjc, p.vjc, p.mjc, p.fc);
        let vbx = ty * (ctx.v(self.b) - ctx.v(cp));
        let (qjx, cjx) = depletion(vbx, p.cjc, p.vjc, p.mjc, p.fc);
        let (a0, iqbe) = ctx.ddt(st + 2, p.tf * cbe_q + qje);
        let (_, iqbc) = ctx.ddt(st + 4, p.tr * cbc + p.xcjc * qjc);
        let (_, iqbx) = ctx.ddt(st + 6, (1.0 - p.xcjc) * qjx);
        let capbe = p.tf * gbe_q + cje;
        let capbc = p.tr * gbc + p.xcjc * cjc;
        let capbx = (1.0 - p.xcjc) * cjx;

        // Currents into the device at B', C', E' with partials in (vbe, vbc).
        let b = (
            ib + iqbe + iqbc,
            gpi + a0 * capbe,
            gmu + a0 * (geqcb + capbc),
        );
        let c = (ic - iqbc, gm + go, -(go + gmu) - a0 * capbc);
        let e = (-(b.0 + c.0), -(b.1 + c.1), -(b.2 + c.2));
        for (node, (i, gve, gvc)) in [(bp, b), (cp, c), (ep, e)] {
            s.linear_current(
                node,
                ty * i,
                &[(bp, ep, gve, ty * vbe), (bp, cp, gvc, ty * vbc)],
            );
        }
        // Part of the B-C depletion charge hangs on the external base.
        if capbx != 0.0 || iqbx != 0.0 {
            let g = a0 * capbx;
            s.linear_current(self.b, ty * iqbx, &[(self.b, cp, g, ty * vbx)]);
            s.linear_current(cp, -ty * iqbx, &[(self.b, cp, -g, ty * vbx)]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsupported_parameters() {
        let m = ModelParams::from([("PTF".into(), 30.0)]);
        assert!(BjtParams::from_spice(&m)
            .unwrap_err()
            .contains("not supported"));
        let m = ModelParams::from([("BF".into(), 200.0), ("XTB".into(), 1.5)]);
        assert_eq!(BjtParams::from_spice(&m).unwrap().bf, 200.0);
    }
}
