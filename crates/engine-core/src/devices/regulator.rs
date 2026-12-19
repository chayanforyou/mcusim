//! Linear voltage regulator (78xx / LDO style) with pins `[in, out, gnd]`.
//!
//! The output is held at `VOUT` above the ground pin, or `DROPOUT` below the
//! input when the input is too low (smoothly in between), through `ROUT`.
//! The pass element can source up to `IMAX` (current limit) and sink only a
//! little (`ISINK`); its current comes from the input pin. The ground pin
//! draws the quiescent current `IQ`, which fades out as the input collapses.

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::params::{p, read, ModelParams, Param};
use super::smooth::{saturate, smax, smin};

/// Width of the smooth corners (dropout, zero output).
const CORNER: f64 = 20e-3;

/// Regulator parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct RegulatorParams {
    pub vout: f64,
    pub dropout: f64,
    pub imax: f64,
    pub isink: f64,
    pub iq: f64,
    pub rout: f64,
}

const TABLE: [Param; 6] = [
    p(&["VOUT"], 5.0),
    p(&["DROPOUT"], 2.0),
    p(&["IMAX"], 1.0),
    p(&["ISINK"], 1e-3),
    p(&["IQ"], 5e-3),
    p(&["ROUT"], 0.01),
];

impl RegulatorParams {
    /// Read parameters (unknown names are an error).
    pub fn from_model(given: &ModelParams) -> Result<Self, String> {
        let [vout, dropout, imax, isink, iq, rout] = read("regulator", &TABLE, given)?;
        if vout <= 0.0 || imax <= 0.0 || isink <= 0.0 || rout <= 0.0 {
            return Err("regulator VOUT, IMAX, ISINK, ROUT must be > 0".into());
        }
        if dropout < 0.0 || iq < 0.0 {
            return Err("regulator DROPOUT and IQ must be >= 0".into());
        }
        Ok(Self {
            vout,
            dropout,
            imax,
            isink,
            iq,
            rout,
        })
    }
}

/// A three-terminal regulator.
#[derive(Debug, Clone)]
pub struct Regulator {
    id: String,
    pins: [Node; 3],
    p: RegulatorParams,
}

impl Regulator {
    /// A regulator on pins `[in, out, gnd]`.
    pub fn new(id: String, pins: [Node; 3], p: RegulatorParams) -> Self {
        Self { id, pins, p }
    }
}

impl Device for Regulator {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        self.pins.to_vec()
    }

    fn is_nonlinear(&self) -> bool {
        true
    }

    fn stamp(&self, s: &mut Stamper<'_>, ctx: &mut Ctx<'_>, _at: Slots) {
        let p = &self.p;
        let [input, out, gnd] = self.pins;
        let (vi, vo, vg) = (ctx.v(input), ctx.v(out), ctx.v(gnd));

        // Target output above ground: min(VOUT, Vin − DROPOUT), then ≥ 0.
        let (t1, _, dt1) = smin(p.vout, vi - vg - p.dropout, CORNER);
        let (t, dt, _) = smax(t1, 0.0, CORNER);
        let d_vin = dt * dt1;

        // Pass current from in to out, current-limited when sourcing.
        let lin = (vg + t - vo) / p.rout;
        let (i, slope) = if lin >= 0.0 {
            saturate(lin, p.imax)
        } else {
            saturate(lin, p.isink)
        };
        let k = slope / p.rout;
        let partials = [
            (input, k * d_vin, vi),
            (gnd, k * (1.0 - d_vin), vg),
            (out, -k, vo),
        ];
        s.flow(input, out, i, &partials);

        // Quiescent current, fading as the input collapses.
        let (q, dq) = saturate((vi - vg) / 0.5, 1.0);
        let iq = p.iq * q;
        let g = p.iq * dq / 0.5;
        s.flow(input, gnd, iq, &[(input, g, vi), (gnd, -g, vg)]);
    }
}
