//! Engine error type.

use std::fmt;

/// Everything that can go wrong while building or solving a circuit.
#[derive(Debug, Clone, PartialEq)]
pub enum EngineError {
    /// The netlist has no elements.
    EmptyCircuit,
    /// Two elements share the same id.
    DuplicateId(String),
    /// A parameter is out of range (for example a non-positive resistance).
    InvalidParameter {
        /// Element id.
        id: String,
        /// Human-readable reason.
        reason: String,
    },
    /// Analysis settings are invalid (for example a negative stop time).
    InvalidAnalysis(String),
    /// The MNA matrix is singular: usually a loop of ideal voltage sources
    /// (or inductors), or a node joined only to inputs that draw no current.
    /// Nodes with no DC path to ground are shunted and do not cause it.
    SingularMatrix,
    /// A junction without series resistance is driven far beyond any real
    /// current (an ideal diode straight across a source).
    Overcurrent {
        /// Element id.
        id: String,
    },
    /// Newton iterations did not converge.
    NoConvergence {
        /// Simulated time where it failed (0 for the operating point).
        time: f64,
    },
    /// The transient step size fell below the minimum.
    TimestepTooSmall {
        /// Simulated time where it failed.
        time: f64,
    },
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyCircuit => write!(f, "circuit is empty"),
            Self::DuplicateId(id) => write!(f, "duplicate element id `{id}`"),
            Self::InvalidParameter { id, reason } => write!(f, "`{id}`: {reason}"),
            Self::InvalidAnalysis(reason) => write!(f, "invalid analysis: {reason}"),
            Self::SingularMatrix => write!(
                f,
                "circuit cannot be solved: check for loops of voltage sources or inductors, and for nodes joined only to inputs"
            ),
            Self::Overcurrent { id } => write!(
                f,
                "`{id}` would carry an impossibly large current: put a resistor in series with it"
            ),
            Self::NoConvergence { time } => {
                write!(f, "solution did not converge at t = {time:e} s")
            }
            Self::TimestepTooSmall { time } => {
                write!(f, "time step too small at t = {time:e} s")
            }
        }
    }
}

impl std::error::Error for EngineError {}
