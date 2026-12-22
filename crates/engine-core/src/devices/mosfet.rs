//! MOSFET with two channel models sharing everything else:
//!
//! - `LEVEL=1`: Shichman–Hodges as in SPICE (ngspice MOS1), with body effect,
//!   channel-length modulation, Meyer gate capacitance (when TOX is given),
//!   overlap capacitances, bulk junction diodes and their capacitances.
//! - `LEVEL=44`: a long-channel EKV (the level number ngspice gives EKV).
//!   One continuous expression from weak to strong inversion; gate charge
//!   uses the same Meyer model. Its equations follow the EKV 2.6 core
//!   (pinch-off voltage, slope factor, interpolation `ln²(1 + e^(x/2))`)
//!   without the short-channel and mobility-reduction terms.
//!
//! Width and length are given with the model parameters (`W`, `L`).

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::junction::{depletion, fetlim, limit, limvds, pn, vcrit, VT_300K};
use super::params::{param, read, ModelParams, Param};

/// Permittivity of SiO2, F/m (3.9 ε0).
const EPS_OX: f64 = 3.9 * 8.854_187_8e-12;

/// Which channel equations to use.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    /// Shichman–Hodges (SPICE level 1).
    Level1,
    /// Simplified long-channel EKV.
    Ekv,
}

/// MOSFET parameters after defaults and derived values.
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct MosParams {
    pub channel: Channel,
    pub vto: f64,
    /// Transconductance β = KP·W/Leff, A/V².
    pub beta: f64,
    pub gamma: f64,
    pub phi: f64,
    pub lambda: f64,
    pub rd: f64,
    pub rs: f64,
    /// Bulk junction saturation current.
    pub is: f64,
    pub cbd: f64,
    pub cbs: f64,
    pub pb: f64,
    pub mj: f64,
    pub fc: f64,
    /// Oxide capacitance over the channel (0 = no intrinsic gate charge).
    pub cox: f64,
    /// Overlap capacitances (already multiplied by W or L).
    pub cgso: f64,
    pub cgdo: f64,
    pub cgbo: f64,
}

const TABLE: [Param; 33] = [
    param(&["LEVEL"], 1.0),
    param(&["VTO", "VT0"], 0.0),
    param(&["KP"], f64::NAN),
    param(&["GAMMA"], f64::NAN),
    param(&["PHI"], f64::NAN),
    param(&["LAMBDA"], 0.0),
    param(&["RD"], 0.0),
    param(&["RS"], 0.0),
    param(&["RSH"], 0.0),
    param(&["IS"], 1e-14),
    param(&["CBD"], 0.0),
    param(&["CBS"], 0.0),
    param(&["PB"], 0.8),
    param(&["MJ"], 0.5),
    param(&["FC"], 0.5),
    param(&["TOX"], 0.0),
    param(&["UO", "U0"], 600.0),
    param(&["NSUB"], 0.0),
    param(&["LD"], 0.0),
    param(&["CGSO"], 0.0),
    param(&["CGDO"], 0.0),
    param(&["CGBO"], 0.0),
    param(&["W"], 100e-6),
    param(&["L"], 100e-6),
    // Accepted and ignored: area/perimeter junction terms (need AD/AS/PD/PS,
    // which are 0 by default), temperature, noise, process flags.
    param(&["CJ"], 0.0),
    param(&["MJSW"], 0.33),
    param(&["CJSW"], 0.0),
    param(&["JS"], 0.0),
    param(&["NSS"], 0.0),
    param(&["TPG"], 1.0),
    param(&["TNOM"], 27.0),
    param(&["KF"], 0.0),
    param(&["AF"], 1.0),
];

/// Intrinsic carrier concentration of silicon at 300 K, 1/m³ (SPICE value 1.45e10 cm⁻³).
const NI: f64 = 1.45e16;
/// Elementary charge, C; silicon permittivity, F/m.
const Q: f64 = 1.602_176_634e-19;
const EPS_SI: f64 = 11.7 * 8.854_187_8e-12;

impl MosParams {
    /// True if `name` is a parameter this model reads (or accepts and ignores).
    pub fn accepts(name: &str) -> bool {
        super::params::accepts(&TABLE, name)
    }

    /// Read SPICE parameters (unknown names are an error).
    pub fn from_spice(given: &ModelParams) -> Result<Self, String> {
        let [level, vto, kp, gamma, phi, lambda, rd, rs, rsh, is, cbd, cbs, pb, mj, fc, tox, uo, nsub, ld, cgso, cgdo, cgbo, w, l, ..] =
            read("MOSFET", &TABLE, given)?;
        let channel = match level as i64 {
            1 => Channel::Level1,
            44 => Channel::Ekv,
            other => {
                return Err(format!(
                    "MOSFET LEVEL={other} is not supported (use 1 or 44 = EKV)"
                ))
            }
        };
        let leff = l - 2.0 * ld;
        if w <= 0.0 || leff <= 0.0 {
            return Err("MOSFET W and L - 2·LD must be > 0".into());
        }
        if tox < 0.0 || nsub < 0.0 || uo <= 0.0 || pb <= 0.0 || is <= 0.0 {
            return Err("MOSFET TOX, NSUB must be >= 0 and UO, PB, IS > 0".into());
        }
        let cox_area = if tox > 0.0 { EPS_OX / tox } else { 0.0 };
        // KP from mobility and oxide when not given (UO is in cm²/V·s).
        let kp = if kp.is_nan() {
            if tox > 0.0 {
                uo * 1e-4 * cox_area
            } else {
                2e-5
            }
        } else {
            kp
        };
        // PHI and GAMMA from substrate doping when not given (NSUB in cm⁻³).
        let n = nsub * 1e6;
        let phi = if phi.is_nan() {
            if n > NI {
                (2.0 * VT_300K * (n / NI).ln()).max(0.1)
            } else {
                0.6
            }
        } else {
            phi
        };
        let gamma = if gamma.is_nan() {
            if n > 0.0 && cox_area > 0.0 {
                (2.0 * EPS_SI * Q * n).sqrt() / cox_area
            } else {
                0.0
            }
        } else {
            gamma
        };
        let non_neg = [
            ("KP", kp),
            ("GAMMA", gamma),
            ("LAMBDA", lambda),
            ("RD", rd),
            ("RS", rs),
            ("CBD", cbd),
            ("CBS", cbs),
        ];
        if let Some((name, _)) = non_neg.iter().find(|(_, x)| *x < 0.0) {
            return Err(format!("MOSFET parameter {name} must be >= 0"));
        }
        if phi <= 0.0 || !(0.0..1.0).contains(&mj) || !(0.0..1.0).contains(&fc) {
            return Err("MOSFET PHI must be > 0 and MJ, FC in [0, 1)".into());
        }
        // Sheet resistance stands in for RD/RS (one square each) when they are not given.
        let rd = if rd > 0.0 { rd } else { rsh };
        let rs = if rs > 0.0 { rs } else { rsh };
        Ok(Self {
            channel,
            vto,
            beta: kp * w / leff,
            gamma,
            phi,
            lambda,
            rd,
            rs,
            is,
            cbd,
            cbs,
            pb,
            mj,
            fc,
            cox: cox_area * w * leff,
            cgso: cgso * w,
            cgdo: cgdo * w,
            cgbo: cgbo * leff,
        })
    }
}

/// Drain current and its partials in the normal mode (`vds >= 0`).
#[derive(Debug, Clone, Copy, PartialEq)]
struct Op {
    id: f64,
    gm: f64,
    gds: f64,
    gmbs: f64,
    /// Threshold including body effect.
    von: f64,
    vdsat: f64,
}

/// `sqrt(phi - vbs)`, continued for forward bulk bias as SPICE does.
fn sarg(phi: f64, vbs: f64) -> f64 {
    if vbs <= 0.0 {
        (phi - vbs).sqrt()
    } else {
        let s = phi.sqrt();
        (s - vbs / (2.0 * s)).max(0.0)
    }
}

fn level1(p: &MosParams, vgs: f64, vds: f64, vbs: f64) -> Op {
    let s = sarg(p.phi, vbs);
    let von = p.vto + p.gamma * (s - p.phi.sqrt());
    let vgst = vgs - von;
    let vdsat = vgst.max(0.0);
    let arg = if s > 0.0 { p.gamma / (2.0 * s) } else { 0.0 };
    if vgst <= 0.0 {
        return Op {
            id: 0.0,
            gm: 0.0,
            gds: 0.0,
            gmbs: 0.0,
            von,
            vdsat,
        };
    }
    let betap = p.beta * (1.0 + p.lambda * vds);
    let (id, gm, gds) = if vgst <= vds {
        let id = betap * vgst * vgst * 0.5;
        (id, betap * vgst, p.lambda * p.beta * vgst * vgst * 0.5)
    } else {
        let id = betap * vds * (vgst - 0.5 * vds);
        (
            id,
            betap * vds,
            betap * (vgst - vds) + p.lambda * p.beta * vds * (vgst - 0.5 * vds),
        )
    };
    Op {
        id,
        gm,
        gds,
        gmbs: gm * arg,
        von,
        vdsat,
    }
}

/// EKV interpolation F(x) = ln²(1 + e^(x/2)) and its derivative.
fn ekv_f(x: f64) -> (f64, f64) {
    // ln(1 + e^y) computed without overflow; its derivative is the logistic.
    let y = x / 2.0;
    let l = if y > 30.0 { y } else { y.exp().ln_1p() };
    let sig = 1.0 / (1.0 + (-y).exp());
    (l * l, l * sig)
}

fn ekv(p: &MosParams, vgs: f64, vds: f64, vbs: f64) -> Op {
    let vt = VT_300K;
    // Bulk-referenced voltages.
    let (vg, vs, vd) = (vgs - vbs, -vbs, vds - vbs);
    let a = p.phi.sqrt() + p.gamma / 2.0;
    let u = vg - p.vto + a * a;
    let (vp, dvp) = if u > 0.0 && p.gamma > 0.0 {
        let r = u.sqrt();
        (vg - p.vto - p.gamma * (r - a), 1.0 - p.gamma / (2.0 * r))
    } else if p.gamma > 0.0 {
        (-p.phi, 0.0)
    } else {
        (vg - p.vto, 1.0)
    };
    // Slope factor and specific current.
    let w = (p.phi + vp + 4.0 * vt).max(1e-9);
    let n = 1.0 + p.gamma / (2.0 * w.sqrt());
    let dn = -p.gamma / (4.0 * w * w.sqrt());
    let ispec = 2.0 * n * p.beta * vt * vt;
    let dispec = 2.0 * dn * p.beta * vt * vt;
    let (ff, dff) = ekv_f((vp - vs) / vt);
    let (fr, dfr) = ekv_f((vp - vd) / vt);
    let clm = 1.0 + p.lambda * vds;
    let i0 = ispec * (ff - fr);
    let id = i0 * clm;
    // Partials with respect to the bulk-referenced voltages.
    let d_vg = (dispec * (ff - fr) + ispec * (dff - dfr) / vt) * dvp * clm;
    let d_vs = -ispec * dff / vt * clm - i0 * p.lambda;
    let d_vd = ispec * dfr / vt * clm + i0 * p.lambda;
    // Threshold estimate for limiting and the Meyer capacitances.
    let von = p.vto + p.gamma * (sarg(p.phi, vbs) - p.phi.sqrt());
    Op {
        id,
        gm: d_vg,
        gds: d_vd,
        gmbs: -(d_vg + d_vs + d_vd),
        von,
        vdsat: (vgs - von).max(0.0),
    }
}

/// Meyer gate capacitances (each half the full value, as SPICE stores them):
/// gate-source, gate-drain, gate-bulk.
fn meyer(vgs: f64, vgd: f64, von: f64, vdsat: f64, phi: f64, cox: f64) -> (f64, f64, f64) {
    let vgst = vgs - von;
    if vgst <= -phi {
        (0.0, 0.0, cox / 2.0)
    } else if vgst <= -phi / 2.0 {
        (0.0, 0.0, -vgst * cox / (2.0 * phi))
    } else if vgst <= 0.0 {
        (
            vgst * cox / (1.5 * phi) + cox / 3.0,
            0.0,
            -vgst * cox / (2.0 * phi),
        )
    } else {
        let vds = vgs - vgd;
        if vdsat <= vds {
            (cox / 3.0, 0.0, 0.0)
        } else {
            let d = 2.0 * vdsat - vds;
            let d1 = vdsat - vds;
            let d2 = d * d;
            (
                cox * (1.0 - d1 * d1 / d2) / 3.0,
                cox * (1.0 - vdsat * vdsat / d2) / 3.0,
                0.0,
            )
        }
    }
}

// State layout.
const VGS: usize = 0;
const VDS: usize = 1;
const VBS: usize = 2;
const VON: usize = 3;
/// Half Meyer capacitances gs, gd, gb.
const CAP: usize = 4;
/// Charge and its derivative for gs, gd, gb, bd, bs.
const QGS: usize = 7;
const QGD: usize = 9;
const QGB: usize = 11;
const QBD: usize = 13;
const QBS: usize = 15;

/// A MOSFET between drain, gate, source and bulk.
#[derive(Debug, Clone)]
pub struct Mosfet {
    id: String,
    d: Node,
    g: Node,
    s: Node,
    b: Node,
    /// +1 for N-channel, -1 for P-channel.
    sign: f64,
    params: MosParams,
}

impl Mosfet {
    /// A transistor with terminals `[d, g, s, b]`.
    pub fn new(
        id: String,
        [d, g, s, b]: [Node; 4],
        p_channel: bool,
        mut params: MosParams,
    ) -> Self {
        let sign = if p_channel { -1.0 } else { 1.0 };
        // SPICE gives VTO with its sign (negative for an enhancement PMOS);
        // the equations work in N-channel polarity.
        params.vto *= sign;
        Self {
            id,
            d,
            g,
            s,
            b,
            sign,
            params,
        }
    }

    fn channel(&self, vgs: f64, vds: f64, vbs: f64) -> Op {
        match self.params.channel {
            Channel::Level1 => level1(&self.params, vgs, vds, vbs),
            Channel::Ekv => ekv(&self.params, vgs, vds, vbs),
        }
    }
}

/// Incremental Meyer charge: `q = q₁ + C·(v − v₁)` with `C` the sum of the
/// present and previous half capacitances plus the overlap (SPICE's scheme);
/// in DC the charge is simply `C·v`. Returns (current, conductance).
fn meyer_charge(
    ctx: &mut Ctx<'_>,
    slot: usize,
    cap_slot: usize,
    half: f64,
    overlap: f64,
    v: f64,
    v_slot_hist: f64,
) -> (f64, f64) {
    let dc = ctx.integration.is_none();
    let (c, q) = if dc {
        let c = 2.0 * half + overlap;
        (c, c * v)
    } else {
        let h = &ctx.states.history[0];
        let c = half + h[cap_slot] + overlap;
        (c, h[slot] + c * (v - v_slot_hist))
    };
    ctx.states.now[cap_slot] = half;
    let (a0, i) = ctx.derivative(slot, q);
    (i, a0 * c)
}

impl Device for Mosfet {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.d, self.g, self.s, self.b]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        // The gate is insulated; the bulk junctions join drain and source.
        vec![(self.d, self.b), (self.s, self.b)]
    }

    fn internal_count(&self) -> usize {
        usize::from(self.params.rd > 0.0) + usize::from(self.params.rs > 0.0)
    }

    fn state_count(&self) -> usize {
        17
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
        let (g, b) = (self.g, self.b);
        let first_state = slots.state;
        let vt = VT_300K;

        // Limit the iterate as SPICE MOS1 does.
        let old = |i: usize| ctx.states.now[first_state + i];
        let (vgs_o, vds_o, vbs_o, von_o) = (old(VGS), old(VDS), old(VBS), old(VON));
        let mut vgs = polarity * (ctx.voltage_at(g) - ctx.voltage_at(sp));
        let mut vds = polarity * (ctx.voltage_at(dp) - ctx.voltage_at(sp));
        let mut vbs = polarity * (ctx.voltage_at(b) - ctx.voltage_at(sp));
        let (vgs0, vds0, vbs0) = (vgs, vds, vbs);
        let vgd = vgs - vds;
        if vds_o >= 0.0 {
            vgs = fetlim(vgs, vgs_o, von_o);
            vds = limvds(vgs - vgd, vds_o);
        } else {
            let vgd = fetlim(vgd, vgs_o - vds_o, von_o);
            vds = -limvds(-(vgs - vgd), -vds_o);
            vgs = vgd + vds;
        }
        let vcrit = vcrit(params.is, vt);
        if vds >= 0.0 {
            vbs = limit(vbs, vbs_o, vt, vcrit).0;
        } else {
            let vbd = limit(vbs - vds, vbs_o - vds_o, vt, vcrit).0;
            vbs = vbd + vds;
        }
        ctx.limited |= (vgs - vgs0).abs() + (vds - vds0).abs() + (vbs - vbs0).abs() > 1e-12;
        let vbd = vbs - vds;
        let vgd = vgs - vds;
        let vgb = vgs - vbs;

        // Channel current from drain' to source' with partials in (vgs, vds, vbs).
        let (id, gm, gds, gmbs, von, vdsat, reverse) = if vds >= 0.0 {
            let o = self.channel(vgs, vds, vbs);
            (o.id, o.gm, o.gds, o.gmbs, o.von, o.vdsat, false)
        } else {
            let o = self.channel(vgd, -vds, vbd);
            (
                -o.id,
                -o.gm,
                o.gm + o.gds + o.gmbs,
                -o.gmbs,
                o.von,
                o.vdsat,
                true,
            )
        };
        ctx.states.now[first_state + VGS] = vgs;
        ctx.states.now[first_state + VDS] = vds;
        ctx.states.now[first_state + VBS] = vbs;
        ctx.states.now[first_state + VON] = von;
        let terms = [
            (g, sp, gm, polarity * vgs),
            (dp, sp, gds, polarity * vds),
            (b, sp, gmbs, polarity * vbs),
        ];
        stamper.linear_current(dp, polarity * id, &terms);
        let neg = terms.map(|(a, c, gx, v)| (a, c, -gx, v));
        stamper.linear_current(sp, -polarity * id, &neg);

        // Two-terminal nonlinear pieces: (from, to, current, conductance, voltage).
        let two = |stamper: &mut Stamper<'_>, a: Node, c: Node, i: f64, gx: f64, v: f64| {
            stamper.conductance(a, c, gx);
            stamper.current(a, c, polarity * i - gx * polarity * v);
        };
        // Bulk junctions (bulk is the anode for N-channel).
        let gmin = ctx.gmin;
        let (cbd, gbd) = pn(vbd, params.is, vt);
        let (cbs, gbs) = pn(vbs, params.is, vt);
        two(stamper, b, dp, cbd + gmin * vbd, gbd + gmin, vbd);
        two(stamper, b, sp, cbs + gmin * vbs, gbs + gmin, vbs);
        let (qbd, cjd) = depletion(vbd, params.cbd, params.pb, params.mj, params.fc);
        let (qbs, cjs) = depletion(vbs, params.cbs, params.pb, params.mj, params.fc);
        let (a0, ibd) = ctx.derivative(first_state + QBD, qbd);
        two(stamper, b, dp, ibd, a0 * cjd, vbd);
        let (a0, ibs) = ctx.derivative(first_state + QBS, qbs);
        two(stamper, b, sp, ibs, a0 * cjs, vbs);

        // Gate charge (Meyer halves swap with the channel direction).
        let (cgs, cgd, cgb) = if params.cox > 0.0 {
            if reverse {
                let (cs, cd, cb) = meyer(vgd, vgs, von, vdsat, params.phi, params.cox);
                (cd, cs, cb)
            } else {
                meyer(vgs, vgd, von, vdsat, params.phi, params.cox)
            }
        } else {
            (0.0, 0.0, 0.0)
        };
        let h = &ctx.states.history[0];
        let (vgs1, vgd1, vgb1) = (
            h[first_state + VGS],
            h[first_state + VGS] - h[first_state + VDS],
            h[first_state + VGS] - h[first_state + VBS],
        );
        let (i, gx) = meyer_charge(
            ctx,
            first_state + QGS,
            first_state + CAP,
            cgs,
            params.cgso,
            vgs,
            vgs1,
        );
        two(stamper, g, sp, i, gx, vgs);
        let (i, gx) = meyer_charge(
            ctx,
            first_state + QGD,
            first_state + CAP + 1,
            cgd,
            params.cgdo,
            vgd,
            vgd1,
        );
        two(stamper, g, dp, i, gx, vgd);
        let (i, gx) = meyer_charge(
            ctx,
            first_state + QGB,
            first_state + CAP + 2,
            cgb,
            params.cgbo,
            vgb,
            vgb1,
        );
        two(stamper, g, b, i, gx, vgb);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(given: &[(&str, f64)]) -> MosParams {
        MosParams::from_spice(&given.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect()).unwrap()
    }

    #[test]
    fn level1_partials_match_finite_differences() {
        let p = params(&[
            ("VTO", 0.7),
            ("KP", 1e-4),
            ("GAMMA", 0.4),
            ("LAMBDA", 0.02),
            ("W", 10e-6),
            ("L", 1e-6),
        ]);
        check(
            |a, b, c| level1(&p, a, b, c),
            &[(2.0, 0.3, -1.0), (2.0, 3.0, -0.5), (1.0, 0.1, 0.0)],
        );
    }

    #[test]
    fn ekv_partials_match_finite_differences_from_weak_to_strong_inversion() {
        let p = params(&[
            ("LEVEL", 44.0),
            ("VTO", 0.5),
            ("KP", 2e-4),
            ("GAMMA", 0.6),
            ("PHI", 0.7),
            ("LAMBDA", 0.05),
        ]);
        check(
            |a, b, c| ekv(&p, a, b, c),
            &[
                (0.2, 1.0, 0.0),
                (0.6, 0.05, -0.3),
                (2.0, 0.5, -1.0),
                (2.0, 3.0, 0.0),
            ],
        );
    }

    #[test]
    fn ekv_matches_square_law_in_strong_saturation() {
        // Without body effect, EKV in strong inversion tends to β(V_GS − V_T)²/2.
        let p = params(&[
            ("LEVEL", 44.0),
            ("VTO", 0.5),
            ("KP", 1e-4),
            ("W", 10e-6),
            ("L", 10e-6),
        ]);
        let id = ekv(&p, 3.0, 5.0, 0.0).id;
        let square = 1e-4 * 2.5 * 2.5 / 2.0;
        assert!((id / square - 1.0).abs() < 0.05, "{id} vs {square}");
        // And it is exponential in weak inversion: about 60 mV/decade × n.
        let (i1, i2) = (ekv(&p, 0.1, 1.0, 0.0).id, ekv(&p, 0.2, 1.0, 0.0).id);
        assert!(((i2 / i1).log10() - 0.1 / (VT_300K * std::f64::consts::LN_10)).abs() < 0.05);
    }

    fn check(f: impl Fn(f64, f64, f64) -> Op, points: &[(f64, f64, f64)]) {
        let h = 1e-6;
        for &(vgs, vds, vbs) in points {
            let o = f(vgs, vds, vbs);
            let d = |a: Op, b: Op| (b.id - a.id) / (2.0 * h);
            let gm = d(f(vgs - h, vds, vbs), f(vgs + h, vds, vbs));
            let gds = d(f(vgs, vds - h, vbs), f(vgs, vds + h, vbs));
            let gmbs = d(f(vgs, vds, vbs - h), f(vgs, vds, vbs + h));
            let tol = |x: f64| 1e-4 * x.abs() + 1e-12;
            assert!(
                (gm - o.gm).abs() < tol(gm),
                "gm at {vgs},{vds},{vbs}: {gm} vs {}",
                o.gm
            );
            assert!(
                (gds - o.gds).abs() < tol(gds),
                "gds at {vgs},{vds},{vbs}: {gds} vs {}",
                o.gds
            );
            assert!(
                (gmbs - o.gmbs).abs() < tol(gmbs),
                "gmbs at {vgs},{vds},{vbs}: {gmbs} vs {}",
                o.gmbs
            );
        }
    }
}
