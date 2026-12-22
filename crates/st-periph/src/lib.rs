//! Peripherals that ST builds into several families, and that other makers
//! copied: the timers, the USART, the SPI and the I²C ("v1") of the STM32F1
//! and F4, of the PY32F002A and CH32V003, and, with the registers cut into
//! bytes, of the STM8S.
//!
//! Registers are addressed by their offset on the STM32F1. Time is counted
//! in cycles of the caller's clock; a call that needs the peripheral's own
//! clock takes the cycles of one of its periods. Each peripheral says when
//! it next has something to do (`next_event`) and is then served
//! (`service`).

mod i2c;
mod spi;
mod timer;
mod usart;

pub use i2c::I2c;
pub use spi::Spi;
pub use timer::Timer;
pub use usart::Usart;
