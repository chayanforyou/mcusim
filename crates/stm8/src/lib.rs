//! STM8S003F3P6 simulator: the STM8 core with the chip's ports, clock
//! controller, interrupts, timers 1, 2 and 4, UART1, SPI and I²C masters,
//! 10-bit ADC, beeper, auto-wakeup, both watchdogs, flash, data EEPROM and
//! option bytes, and the wait and halt modes.
//!
//! Facts come from ST's datasheet DS7147 Rev 10, the STM8S reference manual
//! RM0016 Rev 14 and the CPU manual PM0044 Rev 3. The results of the
//! instructions are also compared with another simulator's
//! (`tests/reference.rs`). What the manuals leave open is marked "assumed"
//! where it is modelled.

mod adc;
mod chip;
mod cpu;
mod memory;
mod pins;
mod registers;

pub use chip::{PinEvent, Stm8};
pub use cpu::{Bus, Cpu, State};
pub use memory::{parse_hex, Memory};
pub use pins::{Drive, PINS, PIN_NAMES};
