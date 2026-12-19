//! ESP8266 simulator: the Xtensa LX106 core (crate `xtensa`) with the
//! memory map, GPIO, UARTs, HSPI, FRC timers and the SAR ADC, and the mask
//! ROM implemented natively (the real ROM is not redistributable). No Wi-Fi.

mod chip;
pub mod image;
mod rom;
mod sar;
mod spi;
pub mod uart;

pub use chip::{Drive, Esp8266, PinEvent, A0, FLASH_SIZE, PINS};
pub use image::Image;
pub use rom::name as rom_name;
