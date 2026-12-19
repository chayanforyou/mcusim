//! STM32 microcontroller simulator: the Cortex-M3 (STM32F103) and
//! Cortex-M4F (STM32F401) cores with the peripherals mcusim needs.
//!
//! The core ([`Cpu`]) executes ARMv7-M Thumb-2 code (with the DSP and
//! single-precision FPU instructions of the Cortex-M4F), takes exceptions
//! through its NVIC and counts SysTick and the DWT cycle counter. It reaches
//! memory and peripherals through a [`Bus`].

mod adc;
mod alu;
mod bus;
mod chip;
mod cpu;
mod exec;
mod fpu;
mod gpio;
mod i2c;
pub mod image;
mod rcc;
mod scs;
mod spi;
mod timer;
mod usart;

pub use bus::Bus;
pub use chip::{by_name, Family, PinEvent, Stm32, Variant, VARIANTS};
pub use cpu::{Cpu, Halt};
pub use gpio::Drive;
pub use image::Image;
