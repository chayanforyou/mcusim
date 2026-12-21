//! dsPIC30F2010 / dsPIC30F4013 simulator: CPU, timers, output compare, ADC,
//! motor-control PWM, data EEPROM and I/O ports, cycle-counted.
//!
//! A port of the ips-firmware-reconstruct project's Python simulator, which
//! was validated against the MPLAB X simulator (mdb). Knows nothing about
//! circuits.

pub mod cpu;
pub mod decode;
pub mod device;
pub mod hex;
mod periph;
pub mod pwmedges;
pub mod sfrs;
mod timers;
pub mod trace;

pub use cpu::{Analog, Dspic, Params, PinEvent, SimError};
pub use device::{Device, DSPIC30F2010, DSPIC30F4013};
pub use periph::{EE_BASE, EE_WORDS};
