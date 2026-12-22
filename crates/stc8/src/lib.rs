//! STC8G1K08A simulator: a single-clock (1T) 8051 core with the chip's
//! ports, timers 0–2, UART1, 10-bit ADC, PCA/PWM, SPI, I²C, 16-bit
//! multiply/divide unit, data EEPROM, watchdog, interrupts and power modes.
//!
//! Register facts and instruction clocks come from the maker's "STC8G
//! family Reference Manual" (2022-03-09); the instruction results are also
//! compared with another simulator's (`tests/reference.rs`). What the
//! manual leaves open is marked "assumed" where it is modelled.

mod adc;
mod chip;
mod cpu;
mod i2c;
mod iap;
mod interrupt;
mod mdu;
mod pca;
mod pins;
mod regs;
mod sfr;
mod spi;
mod timers;
mod uart;

pub use chip::{parse_hex, PinEvent, Stc8, CODE_SIZE, EEPROM_SIZE};
pub use pins::{Drive, PINS, PIN_NAMES};
