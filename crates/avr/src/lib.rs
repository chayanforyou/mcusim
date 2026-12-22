//! ATmega328P simulator: the AVRe+ CPU with its peripherals (GPIO, external
//! and pin-change interrupts, Timer 0/1/2, ADC, USART, SPI, TWI, EEPROM,
//! watchdog, sleep), cycle-counted at the clock frequency.
//!
//! The device does not know about the circuit. Its host (the mixed-signal
//! kernel in `engine-core`) reads what every pin drives ([`Drive`], with the
//! cycle of every change as a [`PinEvent`]), feeds pin input levels back
//! with [`Atmega328p::set_pin`] and analog voltages through
//! [`Atmega328p::analog`]. [`Atmega328p::run`] stops at every pin change and
//! before every ADC sample, so the host can keep the two in step.
//!
//! The device is `Clone`: a host can snapshot it and re-run from the
//! snapshot when an input turns out to have changed in the past.

mod adc;
mod cpu;
pub mod hex;
mod mcu;
pub mod regs;
mod spi;
mod timer;
mod twi;
mod usart;

pub use mcu::{
    pin, Atmega328p, Burst, Drive, PinEvent, Stop, EEPROM_SIZE, FLASH_SIZE, PINS, RAMEND,
};
