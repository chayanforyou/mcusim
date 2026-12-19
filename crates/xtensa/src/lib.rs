//! Xtensa core simulator for two configurations: the ESP8266's LX106
//! (call0 ABI, code density, 32-bit and 16-bit multiply, NSA, MIN/MAX,
//! SEXT, zero-overhead loops, exceptions, level-1 and NMI interrupts,
//! CCOUNT / CCOMPARE timers) and the ESP32's LX6 (adding windowed
//! registers, divide, MULUH / MULSH, booleans, the FPU, MAC16, interrupt
//! levels 2–7, three timers and unaligned
//! loads / stores in hardware). It reaches memory and peripherals through
//! a [`Bus`].

mod bus;
mod config;
mod cpu;
mod exec;
mod fpu;
mod mac16;
mod region;
mod window;

pub use bus::Bus;
pub use config::{Config, ESP32, ESP32_APP, LX106};
pub use cpu::{Cause, Context, Cpu, Halt};
pub mod rt;
