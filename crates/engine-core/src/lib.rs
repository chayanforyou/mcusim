//! Platform-independent simulation engine for mcusim.
//!
//! The crate is split into small layers so new parts and MCU cores plug in
//! without touching the solver:
//!
//! - [`netlist`]: serialisable circuit description (the wire format).
//! - [`circuit`]: a compiled netlist (node numbering + device instances).
//! - [`device`]: the [`device::Device`] trait every part implements, and the
//!   [`device::Stamper`] it uses to write into the MNA system.
//! - [`devices`]: built-in parts (R, C, L, diode, V and I sources).
//! - [`waveform`]: source stimulus (DC, sine, pulse, PWL).
//! - [`linalg`]: sparse matrix and sparse LU.
//! - [`analysis`]: DC operating point and transient, on a shared Newton solver.
//! - [`spice`]: export a netlist as a SPICE deck (used for ngspice cross-checks).
//! - [`kernel`]: the time kernel that will co-simulate analog, digital and MCU cores.

pub mod analysis;
pub mod circuit;
pub mod device;
pub mod devices;
pub mod digital;
pub mod error;
pub mod expr;
pub mod kernel;
pub mod linalg;
pub mod netlist;
pub mod spice;
pub mod waveform;

pub use analysis::dc::{operating_point, DcSolution};
pub use analysis::transient::{Method, Start, TranParams, TranResult};
pub use analysis::Tolerances;
pub use circuit::{Circuit, UnknownKind};
pub use error::EngineError;
pub use netlist::{ElementSpec, ModelParams, Netlist};
pub use waveform::{Source, Waveform};
