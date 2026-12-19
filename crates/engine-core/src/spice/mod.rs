//! SPICE interchange: export a netlist for ngspice, import models and
//! subcircuits from SPICE libraries.

mod export;
mod import;

pub use export::{element_name, node_name, to_spice};
pub use import::{import, Library, ModelDef, ModelKind};
