//! Trace records: what the device did, stamped with the cycle.

/// The motor-control PWM generator state in effect from a cycle on (see
/// [`crate::pwm_edges`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PwmState {
    /// Start cycle of a period (PTMR = 0, counting up).
    pub period_start: u64,
    /// Period length in Tcy.
    pub period: u64,
    /// PTPER in effect.
    pub ptper: u16,
    /// PDC1..3 in effect.
    pub pdc: [u16; 3],
    /// OVDCON in effect.
    pub ovdcon: u16,
    /// PWMCON1.
    pub pwmcon1: u16,
    /// DTCON1.
    pub dtcon1: u16,
    /// PTCON & 0x8003.
    pub ptcon: u16,
    /// Time base running.
    pub running: bool,
}

/// One trace record.
#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    /// CPU write to an SFR: byte address, value written, value after, width (1 or 2).
    Sfr(&'static str, u16, u16, u16, u8),
    /// Register value after a peripheral changed it.
    Hw(&'static str, u16),
    /// Output pin level (port letter, bit); `None` = became an input.
    Pin(char, u8, Option<bool>),
    /// ADC sample: (channel, code) per converted input.
    AdcSample(Vec<(u8, u16)>),
    /// Data EEPROM changed: address, value (erases: address, word count).
    Eeprom(&'static str, u32, u16),
    /// NVM operation started: NVMCON operation, address.
    NvmStart(u16, u32),
    /// Interrupt or trap taken: vector number, interrupted PC.
    Int(u8, u32),
    /// RETFIE: return PC.
    Reti(u32),
    /// A warning (also in `warnings`).
    Warn(String),
}

/// A trace record.
#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    /// Cycle.
    pub cycle: u64,
    /// What happened.
    pub kind: Kind,
}
