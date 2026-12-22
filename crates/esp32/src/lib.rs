//! ESP32 simulator: the two Xtensa LX6 CPUs ([`xtensa`] with the ESP32
//! configurations), the memory map, GPIO / IO_MUX / GPIO matrix, the UARTs
//! (the ESP8266's model: same registers), the timer groups, the I2C
//! controllers, the SPI2 / SPI3 controllers (masters), the LED PWM
//! controller (LEDC), the SAR ADCs (one-shot) and the two DACs, the
//! interrupt matrices, the flash cache MMU, the
//! SPI flash chip behind SPI1, the RTC clock, and the mask ROM's functions
//! done natively. Runs bare-metal
//! programs and Arduino-ESP32 sketches (ESP-IDF with dual-core FreeRTOS).
//! No Wi-Fi, no Bluetooth, I2S, RMT, MCPWM, touch or hall sensor.

mod analog;
mod chip;
mod gpio;
mod i2c;
pub mod image;
mod ledc;
mod md5;
mod rom;
mod rom_addr;
mod spi;
pub mod spiflash;
mod timg;

pub use chip::{Burst, Esp32};
pub use esp8266::{Drive, PinEvent};
pub use gpio::{exists as pin_exists, PINS};
pub use image::Image;
pub use rom::name as rom_name;
