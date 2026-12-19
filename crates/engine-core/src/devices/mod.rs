//! Device models. Each file holds one family; the shared semiconductor maths
//! (junction limiting, depletion charge) lives in [`junction`].

mod basic;
mod behavioral;
mod bjt;
mod controlled;
mod crystal;
mod diode;
pub mod funcgen;
mod interactive;
mod jfet;
pub mod junction;
mod mosfet;
mod opamp;
pub mod params;
mod regulator;
pub mod serial;
mod smooth;
mod thyristor;
mod timer555;

pub use basic::{Capacitor, CurrentSource, Inductor, Resistor, VoltageSource};
pub use behavioral::Behavioral;
pub use bjt::{Bjt, BjtParams};
pub use controlled::{Control, Controlled, Mutual, Output};
pub use crystal::Crystal;
pub use diode::{Diode, DiodeParams};
pub use funcgen::FunctionGenerator;
pub use interactive::{
    Changeover, Driver, LogicInput, Potentiometer, Relay, RelayParams, Switch, Variable,
    VariableKind,
};
pub use jfet::{Jfet, JfetParams};
pub use junction::{K_OVER_Q, VT_300K};
pub use mosfet::{Channel, MosParams, Mosfet};
pub use opamp::{Comparator, ComparatorParams, OpAmp, OpAmpParams};
pub use regulator::{Regulator, RegulatorParams};
pub use serial::SerialTx;
pub use thyristor::{Thyristor, ThyristorKind, ThyristorParams};
pub use timer555::{Timer555, TimerParams};
