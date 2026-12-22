//! Data EEPROM through the IAP registers.

use std::sync::Arc;

use crate::chip::{Stc8, EEPROM_SIZE};
use crate::regs::*;

const SECTOR: usize = 512;
/// Clocks to read a byte.
const READ_CLOCKS: u32 = 4;
/// Program and erase times (µs): the manual gives 30–40 and 4000–6000.
const PROGRAM_US: u32 = 35;
const ERASE_US: u32 = 5000;

#[derive(Clone, Debug, Default)]
pub(crate) struct Iap {
    /// The first trigger byte, 5Ah, was written.
    armed: bool,
}

impl Stc8 {
    /// Writes to IAP_TRIG: 5Ah then A5h runs the command, while the CPU
    /// waits.
    pub(crate) fn trigger_iap(&mut self, v: u8) {
        let armed = std::mem::replace(&mut self.iap.armed, v == 0x5A);
        if !armed || v != 0xA5 || self.sfr(IAP_CONTR) & 0x80 == 0 {
            return;
        }
        let at = usize::from(u16::from_be_bytes([
            self.sfr(IAP_ADDRH),
            self.sfr(IAP_ADDRL),
        ]));
        let command = self.sfr(IAP_CMD) & 3;
        if command == 0 {
            return;
        }
        if at >= EEPROM_SIZE {
            self.raise(IAP_CONTR, 0x10);
            return;
        }
        // IAP_TPS holds the clock in MHz: the hardware counts µs with it.
        let us = u32::from(self.sfr(IAP_TPS) & 0x3F).max(1);
        match command {
            1 => {
                self.put(IAP_DATA, self.eeprom[at]);
                self.stall += READ_CLOCKS;
            }
            2 => {
                // Programming only clears bits.
                let v = self.sfr(IAP_DATA);
                Arc::make_mut(&mut self.eeprom)[at] &= v;
                self.stall += PROGRAM_US * us;
            }
            _ => {
                let from = at / SECTOR * SECTOR;
                Arc::make_mut(&mut self.eeprom)[from..from + SECTOR].fill(0xFF);
                self.stall += ERASE_US * us;
            }
        }
    }
}
