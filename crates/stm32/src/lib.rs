//! STM32 microcontroller simulator: the Cortex-M3 (STM32F103) and
//! Cortex-M4F (STM32F401) cores with the peripherals mcusim needs.
//!
//! The core ([`Cpu`]) executes ARMv7-M Thumb-2 code (with the DSP and
//! single-precision FPU instructions of the Cortex-M4F), takes exceptions
//! through its NVIC and counts SysTick and the DWT cycle counter. It reaches
//! memory and peripherals through a [`Bus`].
//!
//! Two chips of other makers have peripherals close enough to run here too:
//! the PY32F002A (Cortex-M0+) and the CH32V003, whose RISC-V core is [`Rv`].

mod adc;
mod alu;
mod bus;
mod chip;
mod cpu;
mod exec;
mod fpu;
mod gpio;
pub mod image;
mod pfic;
mod rcc;
mod rv;
mod rvc;
mod scs;

pub use bus::Bus;
pub use chip::{by_name, Family, Package, PinEvent, Stm32, Variant, VARIANTS};
pub use cpu::{Core, Cpu, Halt};
pub use gpio::Drive;
pub use image::Image;
pub use rv::Rv;
