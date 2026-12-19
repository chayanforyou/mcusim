//! The MAC16 option (ESP32): 16×16-bit multiplies into a 40-bit
//! accumulator (ACCLO, ACCHI), the M0..M3 operand registers and their
//! LDINC / LDDEC loads (opcode 4).

use crate::bus::Bus;
use crate::cpu::{Cause, Cpu, Exc};

impl Cpu {
    pub(crate) fn mac16(&mut self, bus: &mut dyn Bus, insn: u32) -> Result<(), Exc> {
        let (t, s, r) = (
            (insn >> 4 & 15) as usize,
            (insn >> 8 & 15) as usize,
            (insn >> 12 & 15) as usize,
        );
        let (op1, op2) = (insn >> 16 & 15, insn >> 20 & 15);
        let mx = r >> 2;
        let my = 2 + (t >> 2 & 1);
        // Operands (read before any load) and the load of the LDINC /
        // LDDEC forms.
        let (x, y, load) = match op2 {
            0 | 1 => (self.m[mx], self.m[my], Some(op2 == 0)),
            2 => (self.m[mx], self.m[my], None),
            3 => (self.a[s], self.m[my], None),
            4 | 5 => (self.m[mx], self.a[t], Some(op2 == 4)),
            6 => (self.m[mx], self.a[t], None),
            7 => (self.a[s], self.a[t], None),
            8 | 9 if op1 == 0 => (0, 0, Some(op2 == 8)),
            _ => return Err(Exc(Cause::IllegalInstruction, 0)),
        };
        if op2 <= 7 {
            let half = |v: u32, high: bool| if high { v >> 16 } else { v & 0xffff };
            let (hx, hy) = (half(x, op1 & 1 != 0), half(y, op1 & 2 != 0));
            let p = if op1 >> 2 == 0 {
                i64::from(hx * hy)
            } else {
                i64::from(i32::from(hx as i16) * i32::from(hy as i16))
            };
            let acc = match op1 >> 2 {
                0 | 1 => p,
                2 => self.acc + p,
                _ => self.acc - p,
            };
            // 40 bits, sign-extended.
            self.acc = acc << 24 >> 24;
        }
        if let Some(inc) = load {
            let addr = if inc {
                self.a[s].wrapping_add(4)
            } else {
                self.a[s].wrapping_sub(4)
            };
            self.m[r & 3] = self.load(bus, addr, 4)?;
            self.a[s] = addr;
        }
        Ok(())
    }
}
