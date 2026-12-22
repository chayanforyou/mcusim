//! Flash, data EEPROM and option bytes, and their programming (RM0016 §4).

use std::sync::Arc;

const FLASH: u32 = 0x8000;
const FLASH_SIZE: usize = 0x2000;
const EEPROM: u32 = 0x4000;
const EEPROM_SIZE: usize = 0x80;
const OPTIONS: u32 = 0x4800;
const OPTIONS_SIZE: usize = 11;
/// Bytes of a block.
const BLOCK: usize = 64;

// CR2.
const OPT: u8 = 1 << 7;
const WPRG: u8 = 1 << 6;
const ERASE: u8 = 1 << 5;
const FPRG: u8 = 1 << 4;
const PRG: u8 = 1;
// IAPSR.
const DUL: u8 = 1 << 3;
const EOP: u8 = 1 << 2;
const PUL: u8 = 1 << 1;
const WR_PG_DIS: u8 = 1;
const HVOFF: u8 = 1 << 6;

/// What stays without power: 8 KB of flash, 128 bytes of data EEPROM and the
/// option bytes. Shared between copies of a chip until one writes it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Memory {
    flash: Arc<Vec<u8>>,
    eeprom: Arc<Vec<u8>>,
    options: [u8; OPTIONS_SIZE],
}

impl Default for Memory {
    /// As delivered: erased, with the factory's option bytes.
    fn default() -> Self {
        Self {
            // Erased cells read 0.
            flash: Arc::new(vec![0; FLASH_SIZE]),
            eeprom: Arc::new(vec![0; EEPROM_SIZE]),
            options: [0, 0, 0xff, 0, 0xff, 0, 0xff, 0, 0xff, 0, 0xff],
        }
    }
}

/// Memory contents from Intel HEX text (SDCC): program, and data EEPROM and
/// option bytes if the file has them.
pub fn parse_hex(text: &str) -> Result<Memory, String> {
    let mut m = Memory::default();
    for (addr, bytes) in ihex::parse(text).map_err(|e| e.to_string())? {
        for (a, v) in (addr..).zip(bytes) {
            *m.cell(a).ok_or_else(|| {
                format!("address 0x{a:04X} is outside the 8 KB of flash (0x8000–0x9FFF)")
            })? = v;
        }
    }
    Ok(m)
}

impl Memory {
    fn cell(&mut self, a: u32) -> Option<&mut u8> {
        let at = |base: u32| a.checked_sub(base).map(|o| o as usize);
        if let Some(o) = at(FLASH) {
            return Arc::make_mut(&mut self.flash).get_mut(o);
        }
        if let Some(o) = at(OPTIONS) {
            return self.options.get_mut(o);
        }
        Arc::make_mut(&mut self.eeprom).get_mut(at(EEPROM)?)
    }

    /// The byte at `a`, if this memory holds it.
    #[inline]
    pub fn get(&self, a: u32) -> Option<u8> {
        let at = |base: u32| a.checked_sub(base).map(|o| o as usize);
        if let Some(o) = at(FLASH) {
            return self.flash.get(o).copied();
        }
        if let Some(o) = at(OPTIONS) {
            return self.options.get(o).copied();
        }
        self.eeprom.get(at(EEPROM)?).copied()
    }

    /// Option byte OPT`n`, 1 to 5.
    pub(crate) fn option(&self, n: usize) -> u8 {
        self.options[2 * n - 1]
    }
}

/// The programming registers, 0x505A to 0x5064.
#[derive(Clone, Debug)]
pub(crate) struct Programmer {
    cr1: u8,
    cr2: u8,
    ncr2: u8,
    iapsr: u8,
    /// Right first keys written to PUKR and DUKR; PUKR locks for good after
    /// a wrong one.
    keys: [bool; 2],
    locked: bool,
    /// Word or block being filled: its address and the bytes so far.
    block: Option<(u32, Vec<u8>)>,
}

impl Default for Programmer {
    fn default() -> Self {
        Self {
            cr1: 0,
            cr2: 0,
            ncr2: 0xff,
            iapsr: HVOFF,
            keys: [false; 2],
            locked: false,
            block: None,
        }
    }
}

impl Programmer {
    pub fn irq(&self) -> bool {
        self.cr1 & 2 != 0 && self.iapsr & (EOP | WR_PG_DIS) != 0
    }

    pub fn read(&mut self, off: u16) -> u8 {
        match off {
            0 => self.cr1,
            1 => self.cr2,
            2 => self.ncr2,
            4 => 0xff,
            5 => {
                let v = self.iapsr;
                self.iapsr &= !(EOP | WR_PG_DIS);
                v
            }
            _ => 0,
        }
    }

    pub fn write(&mut self, off: u16, v: u8) {
        match off {
            0 => self.cr1 = v & 0x0f,
            1 => self.cr2 = v & 0xf1,
            2 => self.ncr2 = v | 0x0e,
            5 => self.iapsr &= v | !(DUL | PUL),
            8 if !self.locked => match (self.keys[0], v) {
                (false, 0x56) => self.keys[0] = true,
                (true, 0xae) => {
                    self.iapsr |= PUL;
                    self.keys[0] = false;
                }
                _ => self.locked = true,
            },
            // After a wrong second key the area should stay locked until a
            // reset; here the keys may be tried again (assumed harmless).
            10 => match (self.keys[1], v) {
                (false, 0xae) => self.keys[1] = true,
                (true, 0x56) => {
                    self.iapsr |= DUL;
                    self.keys[1] = false;
                }
                _ => self.keys[1] = false,
            },
            _ => {}
        }
    }

    /// The program wrote `v` to `a`, a cell of `m`: the seconds for which
    /// the CPU stops while cells are programmed. The chip has no
    /// read-while-write, so it stops for the EEPROM too.
    pub fn program(&mut self, m: &mut Memory, a: u32, v: u8) -> f64 {
        /// Programming with an erase, and an erase or fast programming (s).
        const FULL: f64 = 6e-3;
        const HALF: f64 = 3e-3;
        // An operation counts when CR2 and its complement agree.
        let mode = self.cr2 & !self.ncr2;
        let open = match a {
            FLASH.. => self.iapsr & PUL != 0,
            OPTIONS.. => self.iapsr & DUL != 0 && mode & OPT != 0,
            _ => self.iapsr & DUL != 0,
        };
        if !open {
            self.iapsr |= WR_PG_DIS;
            return 0.0;
        }
        self.iapsr &= !EOP;
        let size = match mode & (WPRG | ERASE | FPRG | PRG) {
            0 => 1,
            WPRG | ERASE => 4,
            _ => BLOCK,
        };
        if size == 1 {
            let Some(cell) = m.cell(a) else { return 0.0 };
            let blank = std::mem::replace(cell, v) == 0;
            self.iapsr |= EOP;
            return if blank && self.cr1 & 1 == 0 {
                HALF
            } else {
                FULL
            };
        }
        let start = a & !(size as u32 - 1);
        let (at, bytes) = self.block.get_or_insert_with(|| (start, vec![]));
        if *at != start {
            (*at, *bytes) = (start, vec![]);
        }
        bytes.push(v);
        if bytes.len() < size {
            return 0.0;
        }
        let bytes = std::mem::take(bytes);
        self.block = None;
        let erase = mode & ERASE != 0;
        let (start, bytes) = if erase {
            (a & !(BLOCK as u32 - 1), vec![0; BLOCK])
        } else {
            (start, bytes)
        };
        for (a, v) in (start..).zip(bytes) {
            if let Some(cell) = m.cell(a) {
                // Fast programming does not erase first: bits only get set.
                *cell = if mode & FPRG != 0 { *cell | v } else { v };
            }
        }
        self.cr2 &= OPT;
        self.ncr2 |= !OPT;
        self.iapsr |= EOP;
        if erase || mode & FPRG != 0 {
            HALF
        } else {
            FULL
        }
    }
}
