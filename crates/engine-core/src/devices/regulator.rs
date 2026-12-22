//! Linear voltage regulator (78xx / LDO style) with pins `[in, out, gnd]`.
//!
//! The output is held at `VOUT` above the ground pin, or `DROPOUT` below the
//! input when the input is too low (smoothly in between), through `ROUT`.
//! The pass element can source up to `IMAX` (current limit) and sink only a
//! little (`ISINK`); its current comes from the input pin. The ground pin
//! draws the quiescent current `IQ`, which fades out as the input collapses.

use crate::device::{Ctx, Device, Node, Slots, Stamper};

use super::params::{param, read, ModelParams, Param};
use super::smooth::{saturate, smooth_max, smooth_min};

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
    param(&["VOUT"], 5.0),
    param(&["DROPOUT"], 2.0),
    param(&["IMAX"], 1.0),
    param(&["ISINK"], 1e-3),
    param(&["IQ"], 5e-3),
    param(&["ROUT"], 0.01),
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
    params: RegulatorParams,
}

impl Regulator {
    /// A regulator on pins `[in, out, gnd]`.
    pub fn new(id: String, pins: [Node; 3], params: RegulatorParams) -> Self {
        Self { id, pins, params }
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

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, _at: Slots) {
        let params = &self.params;
        let [input, out, gnd] = self.pins;
        let (vi, vo, vg) = (
            ctx.voltage_at(input),
            ctx.voltage_at(out),
            ctx.voltage_at(gnd),
        );

        // Target output above ground: min(VOUT, Vin − DROPOUT), then ≥ 0.
        let (t1, _, dt1) = smooth_min(params.vout, vi - vg - params.dropout, CORNER);
        let (t, dt, _) = smooth_max(t1, 0.0, CORNER);
        let d_vin = dt * dt1;

        // Pass current from in to out, current-limited when sourcing.
        let lin = (vg + t - vo) / params.rout;
        let (i, slope) = if lin >= 0.0 {
            saturate(lin, params.imax)
        } else {
            saturate(lin, params.isink)
        };
        let k = slope / params.rout;
        let partials = [
            (input, k * d_vin, vi),
            (gnd, k * (1.0 - d_vin), vg),
            (out, -k, vo),
        ];
        stamper.flow(input, out, i, &partials);

        // Quiescent current, fading as the input collapses.
        let (q, dq) = saturate((vi - vg) / 0.5, 1.0);
        let iq = params.iq * q;
        let g = params.iq * dq / 0.5;
        stamper.flow(input, gnd, iq, &[(input, g, vi), (gnd, -g, vg)]);
    }
}
