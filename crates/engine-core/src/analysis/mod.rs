//! Circuit analyses built on a shared Newton–Raphson solver.

pub mod dc;
mod newton;
pub mod transient;

use serde::{Deserialize, Serialize};

/// Convergence tolerances (SPICE defaults).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Tolerances {
    /// Relative tolerance on every unknown.
    pub reltol: f64,
    /// Absolute tolerance on node voltages (V).
    pub vntol: f64,
    /// Absolute tolerance on branch currents (A).
    pub abstol: f64,
    /// Minimum conductance across junctions (S).
    pub gmin: f64,
}

impl Default for Tolerances {
    fn default() -> Self {
        Self {
            reltol: 1e-3,
            vntol: 1e-6,
            abstol: 1e-12,
            gmin: 1e-12,
        }
    }
}
