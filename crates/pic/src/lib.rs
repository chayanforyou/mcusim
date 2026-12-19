//! PIC12F / PIC16F midrange (14-bit core) microcontroller simulator:
//! instruction set, banked data memory, interrupts, sleep and watchdog, and
//! the peripherals mcusim needs (ports, TMR0/1/2, CCP/PWM, ADC, data EEPROM,
//! USART, external and change interrupts). Device facts come from
//! Microchip's device files (see `tools/gen_devices.py`).

pub mod asm;
mod core;
pub mod device;
pub mod devices;
mod io;
mod periph;

pub use crate::core::{config_words, parse_hex, Image, Params, Pic, PinEvent, SimError};
pub use device::{by_name, Device, Port, DEVICES};
pub use io::Drive;
