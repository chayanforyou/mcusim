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
use super::params::{param, read, ModelParams, Param};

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
    param(&["IS"], 1e-16),
    param(&["BF"], 100.0),
    param(&["NF"], 1.0),
    param(&["VAF", "VA"], 0.0),
    param(&["IKF", "IK"], 0.0),
    param(&["ISE"], 0.0),
    param(&["NE"], 1.5),
    param(&["BR"], 1.0),
    param(&["NR"], 1.0),
    param(&["VAR", "VB"], 0.0),
    param(&["IKR"], 0.0),
    param(&["ISC"], 0.0),
    param(&["NC"], 2.0),
    param(&["NKF", "NK"], 0.5),
    param(&["RB"], 0.0),
    param(&["RE"], 0.0),
    param(&["RC"], 0.0),
    param(&["CJE"], 0.0),
    param(&["VJE", "PE"], 0.75),
    param(&["MJE", "ME"], 0.33),
    param(&["CJC"], 0.0),
    param(&["VJC", "PC"], 0.75),
    param(&["MJC", "MC"], 0.33),
    param(&["XCJC"], 1.0),
    param(&["FC"], 0.5),
    param(&["TF"], 0.0),
    param(&["XTF"], 0.0),
    param(&["VTF"], 0.0),
    param(&["ITF"], 0.0),
    param(&["TR"], 0.0),
    // Unsupported unless zero.
    param(&["PTF"], 0.0),
    param(&["IRB"], 0.0),
    param(&["CJS", "CCS"], 0.0),
    // Accepted and ignored: RBM only matters with IRB; substrate junction
    // shape only with CJS; temperature (we run at TNOM) and noise.
    param(&["RBM"], 0.0),
    param(&["VJS", "PS"], 0.75),
    param(&["MJS", "MS"], 0.0),
    param(&["ISS"], 0.0),
    param(&["NS"], 1.0),
    param(&["EG"], 1.11),
    param(&["XTI"], 3.0),
    param(&["XTB"], 0.0),
    param(&["TNOM"], 27.0),
    param(&["KF"], 0.0),
    param(&["AF"], 1.0),
    param(&["QUASIMOD"], 0.0),
    param(&["SUBS"], 1.0),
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
fn reciprocal(x: f64) -> f64 {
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
    params: BjtParams,
}

impl Bjt {
    /// A transistor between collector `c`, base `b` and emitter `e`.
    pub fn new(id: String, [c, b, e]: [Node; 3], pnp: bool, params: BjtParams) -> Self {
        Self {
            id,
            c,
            b,
            e,
            sign: if pnp { -1.0 } else { 1.0 },
            params,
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
            inner(self.c, self.params.rc, s),
            inner(self.b, self.params.rb, s),
            inner(self.e, self.params.re, s),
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
        [self.params.rc, self.params.rb, self.params.re]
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

    fn has_junctions(&self) -> bool {
        true
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, slots: Slots) {
        let params = &self.params;
        let polarity = self.sign;
        let [cp, bp, ep] = self.inner(stamper, slots);
        let vt = VT_300K;
        let first_state = slots.state;

        // Junction voltages in NPN polarity, limited as SPICE does.
        let vcrit = vcrit(params.is, vt);
        let (vbe, l1) = limit(
            polarity * (ctx.voltage_at(bp) - ctx.voltage_at(ep)),
            ctx.states.now[first_state],
            vt,
            vcrit,
        );
        let (vbc, l2) = limit(
            polarity * (ctx.voltage_at(bp) - ctx.voltage_at(cp)),
            ctx.states.now[first_state + 1],
            vt,
            vcrit,
        );
        ctx.limited |= l1 || l2;
        ctx.states.now[first_state] = vbe;
        ctx.states.now[first_state + 1] = vbc;

        let gmin = ctx.gmin;
        let (cbe, gbe) = pn(vbe, params.is, params.nf * vt);
        let (cbc, gbc) = pn(vbc, params.is, params.nr * vt);
        let (cben, gben) = if params.ise > 0.0 {
            pn(vbe, params.ise, params.ne * vt)
        } else {
            (0.0, 0.0)
        };
        let (cbcn, gbcn) = if params.isc > 0.0 {
            pn(vbc, params.isc, params.nc * vt)
        } else {
            (0.0, 0.0)
        };
        let (cben, gben) = (cben + gmin * vbe, gben + gmin);
        let (cbcn, gbcn) = (cbcn + gmin * vbc, gbcn + gmin);

        // Normalised base charge qb and its partials.
        let (ivaf, ivar, oik, oikr) = (
            reciprocal(params.vaf),
            reciprocal(params.var),
            reciprocal(params.ikf),
            reciprocal(params.ikr),
        );
        let q1 = 1.0 / (1.0 - ivaf * vbc - ivar * vbe);
        let (qb, dqbdve, dqbdvc) = if oik == 0.0 && oikr == 0.0 {
            (q1, q1 * q1 * ivar, q1 * q1 * ivaf)
        } else {
            let q2 = oik * cbe + oikr * cbc;
            let arg = (1.0 + 4.0 * q2).max(0.0);
            let (sq, dsq) = if arg > 0.0 {
                (
                    arg.powf(params.nkf),
                    4.0 * params.nkf * arg.powf(params.nkf - 1.0),
                )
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
        let ic = (cbe - cbc) / qb - cbc / params.br - cbcn;
        let ib = cbe / params.bf + cben + cbc / params.br + cbcn;
        let gpi = gbe / params.bf + gben;
        let gmu = gbc / params.br + gbcn;
        let go = (gbc + (cbe - cbc) * dqbdvc / qb) / qb;
        let gm = (gbe - (cbe - cbc) * dqbdve / qb) / qb - go;

        // Charges: diffusion (TF modulated by XTF/VTF/ITF, TR) plus depletion.
        let (mut cbe_q, mut gbe_q, mut geqcb) = (cbe, gbe, 0.0);
        if params.tf != 0.0 && vbe > 0.0 {
            let ovtf = reciprocal(1.44 * params.vtf);
            let (mut argtf, mut arg2, mut arg3) = (0.0, 0.0, 0.0);
            if params.xtf != 0.0 {
                argtf = params.xtf;
                if ovtf != 0.0 {
                    argtf *= (vbc * ovtf).exp();
                }
                arg2 = argtf;
                if params.itf != 0.0 {
                    let t = cbe / (cbe + params.itf);
                    argtf *= t * t;
                    arg2 = argtf * (3.0 - 2.0 * t);
                }
                arg3 = cbe * argtf * ovtf;
            }
            cbe_q = cbe * (1.0 + argtf) / qb;
            gbe_q = (gbe * (1.0 + arg2) - cbe_q * dqbdve) / qb;
            geqcb = params.tf * (arg3 - cbe_q * dqbdvc) / qb;
        }
        let (qje, cje) = depletion(vbe, params.cje, params.vje, params.mje, params.fc);
        let (qjc, cjc) = depletion(vbc, params.cjc, params.vjc, params.mjc, params.fc);
        let vbx = polarity * (ctx.voltage_at(self.b) - ctx.voltage_at(cp));
        let (qjx, cjx) = depletion(vbx, params.cjc, params.vjc, params.mjc, params.fc);
        let (a0, iqbe) = ctx.derivative(first_state + 2, params.tf * cbe_q + qje);
        let (_, iqbc) = ctx.derivative(first_state + 4, params.tr * cbc + params.xcjc * qjc);
        let (_, iqbx) = ctx.derivative(first_state + 6, (1.0 - params.xcjc) * qjx);
        let capbe = params.tf * gbe_q + cje;
        let capbc = params.tr * gbc + params.xcjc * cjc;
        let capbx = (1.0 - params.xcjc) * cjx;

        // Currents into the device at B', C', E' with partials in (vbe, vbc).
        let b = (
            ib + iqbe + iqbc,
            gpi + a0 * capbe,
            gmu + a0 * (geqcb + capbc),
        );
        let c = (ic - iqbc, gm + go, -(go + gmu) - a0 * capbc);
        let e = (-(b.0 + c.0), -(b.1 + c.1), -(b.2 + c.2));
        for (node, (i, gve, gvc)) in [(bp, b), (cp, c), (ep, e)] {
            stamper.linear_current(
                node,
                polarity * i,
                &[(bp, ep, gve, polarity * vbe), (bp, cp, gvc, polarity * vbc)],
            );
        }
        // Part of the B-C depletion charge hangs on the external base.
        if capbx != 0.0 || iqbx != 0.0 {
            let g = a0 * capbx;
            stamper.linear_current(self.b, polarity * iqbx, &[(self.b, cp, g, polarity * vbx)]);
            stamper.linear_current(cp, -polarity * iqbx, &[(self.b, cp, -g, polarity * vbx)]);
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
