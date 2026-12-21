//! Per-device facts: memory sizes, SFR table, I/O ports.

use crate::sfrs::{self, Sfr};

/// An I/O port: name letter, TRIS / PORT / LAT byte addresses, implemented pins.
#[derive(Clone, Copy, Debug)]
pub struct Port {
    /// `'B'`, `'C'`, ...
    pub name: char,
    /// TRISx byte address.
    pub tris: u16,
    /// PORTx byte address.
    pub port: u16,
    /// LATx byte address.
    pub lat: u16,
    /// Implemented pins (bit mask).
    pub pins: u16,
}

/// A supported device.
#[derive(Debug)]
pub struct Device {
    /// Part name.
    pub name: &'static str,
    /// First program address past program memory (PC is below it).
    pub prog_end: u32,
    /// Data RAM byte range.
    pub ram: (u16, u16),
    /// SFR table (from the MPLAB X device file).
    pub sfrs: &'static [Sfr],
    /// I/O ports.
    pub ports: &'static [Port],
    /// Has the motor-control PWM module (PWM pins on port E).
    pub mcpwm: bool,
    /// Resolution of the ADC (bits).
    pub adc_bits: u16,
}

const fn port(name: char, tris: u16, pins: u16) -> Port {
    Port {
        name,
        tris,
        port: tris + 2,
        lat: tris + 4,
        pins,
    }
}

/// dsPIC30F2010: 12 K bytes of flash (4 K words), 512 bytes of RAM, 1 KB of
/// data EEPROM, motor-control PWM.
pub static DSPIC30F2010: Device = Device {
    name: "dsPIC30F2010",
    prog_end: 0x2000,
    ram: (0x0800, 0x0A00),
    sfrs: sfrs::DSPIC30F2010,
    ports: &[
        port('B', 0x2C6, 0x003F),
        port('C', 0x2CC, 0xE000),
        port('D', 0x2D2, 0x0003),
        port('E', 0x2D8, 0x013F),
        port('F', 0x2DE, 0x000C),
    ],
    mcpwm: true,
    adc_bits: 10,
};

/// dsPIC30F4013: 48 K bytes of flash (16 K words), 2 KB of RAM, 1 KB of
/// data EEPROM. Peripherals beyond the timers, output compare, the ADC, data
/// EEPROM and ports are plain registers.
pub static DSPIC30F4013: Device = Device {
    name: "dsPIC30F4013",
    prog_end: 0x8000,
    ram: (0x0800, 0x1000),
    sfrs: sfrs::DSPIC30F4013,
    ports: &[
        port('A', 0x2C0, 0x0800),
        port('B', 0x2C6, 0x1FFF),
        port('C', 0x2CC, 0xE000),
        port('D', 0x2D2, 0x030F),
        port('F', 0x2DE, 0x007F),
    ],
    mcpwm: false,
    adc_bits: 12,
};
