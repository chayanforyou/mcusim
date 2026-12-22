//! Junction FET, SPICE level 1 (Shichman–Hodges, with the `B` doping-tail
//! parameter as in ngspice), gate junction diodes and gate charge.

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::junction::{depletion, fetlim, limit, pn, vcrit, VT_300K};
use super::params::{param, read, ModelParams, Param};

/// JFET parameters (SPICE names).
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct JfetParams {
    pub vto: f64,
    pub beta: f64,
    pub lambda: f64,
    pub rd: f64,
    pub rs: f64,
    pub cgs: f64,
    pub cgd: f64,
    pub pb: f64,
    pub is: f64,
    pub n: f64,
    pub b: f64,
    pub fc: f64,
}

const TABLE: [Param; 16] = [
    param(&["VTO", "VT0"], -2.0),
    param(&["BETA"], 1e-4),
    param(&["LAMBDA"], 0.0),
    param(&["RD"], 0.0),
    param(&["RS"], 0.0),
    param(&["CGS"], 0.0),
    param(&["CGD"], 0.0),
    param(&["PB"], 1.0),
    param(&["IS"], 1e-14),
    param(&["N"], 1.0),
    param(&["B"], 1.0),
    param(&["FC"], 0.5),
    // Accepted and ignored: temperature and noise.
    param(&["TNOM"], 27.0),
    param(&["KF"], 0.0),
    param(&["AF"], 1.0),
    param(&["XTI"], 3.0),
];

impl JfetParams {
    /// True if `name` is a parameter this model reads (or accepts and ignores).
    pub fn accepts(name: &str) -> bool {
        super::params::accepts(&TABLE, name)
    }

    /// Read SPICE parameters (unknown names are an error).
    pub fn from_spice(given: &ModelParams) -> Result<Self, String> {
        let [vto, beta, lambda, rd, rs, cgs, cgd, pb, is, n, b, fc, ..] =
            read("JFET", &TABLE, given)?;
        if beta <= 0.0 || pb <= 0.0 || is <= 0.0 || n <= 0.0 {
            return Err("JFET BETA, PB, IS, N must be > 0".into());
        }
        if [lambda, rd, rs, cgs, cgd].iter().any(|x| *x < 0.0) || !(0.0..1.0).contains(&fc) {
            return Err("JFET LAMBDA, RD, RS, CGS, CGD must be >= 0 and FC in [0, 1)".into());
        }
        Ok(Self {
            vto,
            beta,
            lambda,
            rd,
            rs,
            cgs,
            cgd,
            pb,
            is,
            n,
            b,
            fc,
        })
    }

    /// Drain current and partials (gm, gds) in normal mode, `vds >= 0`.
    fn channel(&self, vgs: f64, vds: f64) -> (f64, f64, f64) {
        let vgst = vgs - self.vto;
        if vgst <= 0.0 {
            return (0.0, 0.0, 0.0);
        }
        let betap = self.beta * (1.0 + self.lambda * vds);
        let bfac = (1.0 - self.b) / (self.pb - self.vto);
        if vgst >= vds {
            let apart = 2.0 * self.b + 3.0 * bfac * (vgst - vds);
            let cpart = vds * (vds * (bfac * vds - self.b) + vgst * apart);
            (
                betap * cpart,
                betap * vds * (apart + 3.0 * bfac * vgst),
                betap * (vgst - vds) * apart + self.beta * self.lambda * cpart,
            )
        } else {
            let bf = vgst * bfac;
            let cpart = vgst * vgst * (self.b + bf);
            (
                betap * cpart,
                betap * vgst * (2.0 * self.b + 3.0 * bf),
                self.lambda * self.beta * cpart,
            )
        }
    }
}

/// A JFET between drain, gate and source. States: V_GS, V_GD, then charge
/// and derivative for the gate-source and gate-drain junctions.
#[derive(Debug, Clone)]
pub struct Jfet {
    id: String,
    d: Node,
    g: Node,
    s: Node,
    /// +1 for N-channel, -1 for P-channel.
    sign: f64,
    params: JfetParams,
}

impl Jfet {
    /// A JFET with terminals `[d, g, s]`.
    pub fn new(id: String, [d, g, s]: [Node; 3], p_channel: bool, params: JfetParams) -> Self {
        Self {
            id,
            d,
            g,
            s,
            sign: if p_channel { -1.0 } else { 1.0 },
            params,
        }
    }
}

impl Device for Jfet {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.d, self.g, self.s]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        vec![(self.g, self.d), (self.g, self.s)]
    }

    fn internal_count(&self) -> usize {
        usize::from(self.params.rd > 0.0) + usize::from(self.params.rs > 0.0)
    }

    fn state_count(&self) -> usize {
        6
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
        let mut k = 0;
        let mut inner = |outer: Node, r: f64, stamper: &mut Stamper<'_>| {
            if r > 0.0 {
                let n = stamper.internal(slots, k);
                k += 1;
                stamper.conductance(outer, n, 1.0 / r);
                n
            } else {
                outer
            }
        };
        let dp = inner(self.d, params.rd, stamper);
        let sp = inner(self.s, params.rs, stamper);
        let g = self.g;
        let first_state = slots.state;
        let vte = params.n * VT_300K;

        // Junction limiting, then threshold limiting, as SPICE does.
        let (vgs_o, vgd_o) = (ctx.states.now[first_state], ctx.states.now[first_state + 1]);
        let vgs0 = polarity * (ctx.voltage_at(g) - ctx.voltage_at(sp));
        let vgd0 = polarity * (ctx.voltage_at(g) - ctx.voltage_at(dp));
        let vcrit = vcrit(params.is, vte);
        let vgs = fetlim(limit(vgs0, vgs_o, vte, vcrit).0, vgs_o, params.vto);
        let vgd = fetlim(limit(vgd0, vgd_o, vte, vcrit).0, vgd_o, params.vto);
        ctx.limited |= (vgs - vgs0).abs() + (vgd - vgd0).abs() > 1e-12;
        ctx.states.now[first_state] = vgs;
        ctx.states.now[first_state + 1] = vgd;
        let vds = vgs - vgd;

        // Channel current drain' -> source', partials in (vgs, vds).
        let (id, gm, gds) = if vds >= 0.0 {
            params.channel(vgs, vds)
        } else {
            let (i, gm, gds) = params.channel(vgd, -vds);
            (-i, -gm, gm + gds)
        };
        let terms = [(g, sp, gm, polarity * vgs), (dp, sp, gds, polarity * vds)];
        stamper.linear_current(dp, polarity * id, &terms);
        stamper.linear_current(sp, -polarity * id, &terms.map(|(a, c, x, v)| (a, c, -x, v)));

        // Gate junctions: diode current plus depletion charge (grading 0.5).
        let gmin = ctx.gmin;
        for (node, v, cz, q) in [
            (sp, vgs, params.cgs, first_state + 2),
            (dp, vgd, params.cgd, first_state + 4),
        ] {
            let (i, gj) = pn(v, params.is, vte);
            let (qj, cj) = depletion(v, cz, params.pb, 0.5, params.fc);
            let (a0, iq) = ctx.derivative(q, qj);
            let gx = gj + gmin + a0 * cj;
            stamper.conductance(g, node, gx);
            stamper.current(g, node, polarity * (i + gmin * v + iq) - gx * polarity * v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_partials_match_finite_differences() {
        let given = [
            ("VTO", -2.0),
            ("BETA", 1.3e-3),
            ("LAMBDA", 0.02),
            ("B", 0.7),
        ];
        let p = JfetParams::from_spice(&given.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect())
            .unwrap();
        let h = 1e-6;
        for (vgs, vds) in [(-1.0, 0.3), (-1.0, 4.0), (0.0, 1.0), (-0.5, 1.7)] {
            let (_, gm, gds) = p.channel(vgs, vds);
            let fd_gm = (p.channel(vgs + h, vds).0 - p.channel(vgs - h, vds).0) / (2.0 * h);
            let fd_gds = (p.channel(vgs, vds + h).0 - p.channel(vgs, vds - h).0) / (2.0 * h);
            assert!(
                (gm - fd_gm).abs() < 1e-6 * gm.abs() + 1e-12,
                "gm {vgs},{vds}"
            );
            assert!(
                (gds - fd_gds).abs() < 1e-6 * gds.abs() + 1e-12,
                "gds {vgs},{vds}"
            );
        }
    }
}
