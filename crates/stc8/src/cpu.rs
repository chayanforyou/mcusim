//! The 8051 instruction set, with the STC8G's clocks per instruction.

use crate::chip::Stc8;
use crate::regs::*;

const CY: u8 = 0x80;
const AC: u8 = 0x40;
const OV: u8 = 0x04;

/// System clocks of each instruction; a taken conditional branch adds
/// [`taken_extra`].
const CLOCKS: [u8; 256] = {
    let mut t = [1u8; 256];
    let mut op = 0;
    while op < 256 {
        // AJMP and ACALL.
        if op & 0x0F == 1 {
            t[op] = 3;
        }
        op += 1;
    }
    let three = [
        0x02, 0x12, 0x22, 0x32, // LJMP, LCALL, RET, RETI
        0x80, 0x83, 0xD4, // SJMP, MOVC A,@A+PC, DA A
        0xE2, 0xE3, 0xF2, 0xF3, // MOVX with @Ri
    ];
    let mut k = 0;
    while k < three.len() {
        t[three[k]] = 3;
        k += 1;
    }
    t[0x73] = 4; // JMP @A+DPTR
    t[0x93] = 4; // MOVC A,@A+DPTR
    t[0xA4] = 2; // MUL
    t[0x84] = 6; // DIV
    t[0xE0] = 2; // MOVX with @DPTR
    t[0xF0] = 2;
    // CJNE (but not CJNE A,#data) and DJNZ.
    let mut n = 0xB5;
    while n <= 0xBF {
        t[n] = 2;
        n += 1;
    }
    t[0xD5] = 2;
    n = 0xD8;
    while n <= 0xDF {
        t[n] = 2;
        n += 1;
    }
    t
};

/// Every taken branch takes 3 clocks in all.
fn taken_extra(op: u8) -> u8 {
    3 - CLOCKS[usize::from(op)]
}

impl Stc8 {
    /// Fetch an instruction. Its clocks pass before [`execute`](Self::execute),
    /// so the peripherals see its result at its last clock.
    pub(crate) fn begin(&mut self) {
        let op = self.fetch();
        self.stall = u32::from(CLOCKS[usize::from(op)]);
        self.opcode = Some(op);
    }

    fn fetch(&mut self) -> u8 {
        let v = self.code_byte(self.pc);
        self.pc = self.pc.wrapping_add(1);
        v
    }

    fn fetch16(&mut self) -> u16 {
        let hi = self.fetch();
        u16::from_be_bytes([hi, self.fetch()])
    }

    pub(crate) fn acc(&self) -> u8 {
        self.sfr(ACC)
    }

    fn set_acc(&mut self, v: u8) {
        self.put(ACC, v);
    }

    fn reg_index(&self, n: u8) -> usize {
        usize::from(self.sfr(PSW) & 0x18 | n & 7)
    }

    fn reg(&self, n: u8) -> u8 {
        self.iram[self.reg_index(n)]
    }

    fn flag(&self, mask: u8) -> bool {
        self.sfr(PSW) & mask != 0
    }

    fn set_flag(&mut self, mask: u8, on: bool) {
        let psw = self.sfr(PSW);
        self.put(PSW, if on { psw | mask } else { psw & !mask });
    }

    fn read_direct(&self, a: u8) -> u8 {
        if a < 0x80 {
            self.iram[usize::from(a)]
        } else {
            self.read_sfr(a)
        }
    }

    /// A read by an instruction that writes back: ports give their latch.
    fn read_latch(&self, a: u8) -> u8 {
        match a {
            P3 | P5 => self.sfr(a),
            _ => self.read_direct(a),
        }
    }

    fn write_direct(&mut self, a: u8, v: u8) {
        if a < 0x80 {
            self.iram[usize::from(a)] = v;
        } else {
            self.write_sfr(a, v);
        }
    }

    /// Byte address and mask of bit address `bit`.
    fn bit_place(bit: u8) -> (u8, u8) {
        let a = if bit < 0x80 {
            0x20 + (bit >> 3)
        } else {
            bit & 0xF8
        };
        (a, 1 << (bit & 7))
    }

    fn read_bit(&self, bit: u8) -> bool {
        let (a, m) = Self::bit_place(bit);
        self.read_direct(a) & m != 0
    }

    /// Rewrite a bit from its old value (the port latch, for a port).
    fn change_bit(&mut self, bit: u8, f: impl FnOnce(bool) -> bool) {
        let (a, m) = Self::bit_place(bit);
        let v = self.read_latch(a);
        let v = if f(v & m != 0) { v | m } else { v & !m };
        self.write_direct(a, v);
    }

    fn push(&mut self, v: u8) {
        let sp = self.sfr(SP).wrapping_add(1);
        self.put(SP, sp);
        self.iram[usize::from(sp)] = v;
    }

    fn pop(&mut self) -> u8 {
        let sp = self.sfr(SP);
        self.put(SP, sp.wrapping_sub(1));
        self.iram[usize::from(sp)]
    }

    /// Push the return address and go to `target`.
    pub(crate) fn call(&mut self, target: u16) {
        let [hi, lo] = self.pc.to_be_bytes();
        self.push(lo);
        self.push(hi);
        self.pc = target;
    }

    fn ret(&mut self) {
        let hi = self.pop();
        self.pc = u16::from_be_bytes([hi, self.pop()]);
    }

    /// Fetch the offset and branch if `taken`.
    fn branch(&mut self, op: u8, taken: bool) {
        let rel = self.fetch() as i8;
        if taken {
            self.stall += u32::from(taken_extra(op));
            self.pc = self.pc.wrapping_add_signed(rel.into());
        }
    }

    /// The operand of opcodes xxxx0100–xxxx1111: immediate, direct, @Ri, Rn.
    fn operand(&mut self, op: u8) -> u8 {
        match op & 0x0F {
            4 => self.fetch(),
            5 => {
                let a = self.fetch();
                self.read_direct(a)
            }
            n => self.register(n),
        }
    }

    /// @Ri (`n` = 6, 7) or Rn (`n` = 8–15).
    fn register(&self, n: u8) -> u8 {
        if n & 8 == 0 {
            self.iram[usize::from(self.reg(n & 1))]
        } else {
            self.reg(n)
        }
    }

    fn set_register(&mut self, n: u8, v: u8) {
        let at = if n & 8 == 0 {
            usize::from(self.reg(n & 1))
        } else {
            self.reg_index(n)
        };
        self.iram[at] = v;
    }

    fn add(&mut self, v: u8, carry: bool) {
        let (a, c) = (self.acc(), u8::from(carry));
        let sum = u16::from(a) + u16::from(v) + u16::from(c);
        let r = sum as u8;
        self.set_flag(CY, sum > 0xFF);
        self.set_flag(AC, (a & 15) + (v & 15) + c > 15);
        self.set_flag(OV, (a ^ r) & (v ^ r) & 0x80 != 0);
        self.set_acc(r);
    }

    fn subtract(&mut self, v: u8) {
        let (a, c) = (self.acc(), u8::from(self.flag(CY)));
        let r = a.wrapping_sub(v).wrapping_sub(c);
        self.set_flag(CY, u16::from(a) < u16::from(v) + u16::from(c));
        self.set_flag(AC, a & 15 < (v & 15) + c);
        self.set_flag(OV, (a ^ v) & (a ^ r) & 0x80 != 0);
        self.set_acc(r);
    }

    fn decimal_adjust(&mut self) {
        let mut a = u16::from(self.acc());
        if a & 15 > 9 || self.flag(AC) {
            a += 6;
        }
        if a > 0x9F || self.flag(CY) {
            a += 0x60;
        }
        if a > 0xFF {
            self.set_flag(CY, true);
        }
        self.set_acc(a as u8);
    }

    fn compare_jump(&mut self, op: u8, a: u8, b: u8) {
        self.set_flag(CY, a < b);
        self.branch(op, a != b);
    }

    /// The selected data pointer.
    fn dptr(&self) -> u16 {
        let (h, l) = self.dptr_regs();
        u16::from_be_bytes([self.sfr(h), self.sfr(l)])
    }

    fn dptr_regs(&self) -> (u8, u8) {
        if self.sfr(DPS) & 1 == 0 {
            (DPH, DPL)
        } else {
            (DPH1, DPL1)
        }
    }

    fn set_dptr(&mut self, v: u16) {
        let (h, l) = self.dptr_regs();
        let [hi, lo] = v.to_be_bytes();
        self.put(h, hi);
        self.put(l, lo);
    }

    /// DPS.TSL: the data pointer instructions switch pointers.
    fn switch_dptr(&mut self) {
        let dps = self.sfr(DPS);
        if dps & 0x20 != 0 {
            self.put(DPS, dps ^ 1);
        }
    }

    /// The data pointer for MOVC and MOVX, stepped (DPS.AUn, IDn) and
    /// switched as DPS asks.
    fn use_dptr(&mut self) -> u16 {
        let (v, dps) = (self.dptr(), self.sfr(DPS));
        let n = dps & 1;
        if dps >> (3 + n) & 1 == 1 {
            let down = dps >> (6 + n) & 1 == 1;
            self.set_dptr(v.wrapping_add_signed(if down { -1 } else { 1 }));
        }
        self.switch_dptr();
        v
    }

    pub(crate) fn execute(&mut self, op: u8) {
        let row = op >> 4;
        match op {
            0x00 => {}
            // AJMP, ACALL: 11 bits of address within the 2 KB page.
            _ if op & 0x0F == 1 => {
                let low_byte = self.fetch();
                let target = self.pc & 0xF800 | u16::from(op >> 5) << 8 | u16::from(low_byte);
                if op & 0x10 == 0 {
                    self.pc = target;
                } else {
                    self.call(target);
                }
            }
            0x02 => self.pc = self.fetch16(),
            0x12 => {
                let target = self.fetch16();
                self.call(target);
            }
            0x22 => self.ret(),
            0x32 => {
                self.ret();
                self.end_interrupt();
            }
            // RR, RRC, RL, RLC.
            0x03 => self.set_acc(self.acc().rotate_right(1)),
            0x23 => self.set_acc(self.acc().rotate_left(1)),
            0x13 => {
                let a = self.acc();
                self.set_acc(a >> 1 | u8::from(self.flag(CY)) << 7);
                self.set_flag(CY, a & 1 != 0);
            }
            0x33 => {
                let a = self.acc();
                self.set_acc(a << 1 | u8::from(self.flag(CY)));
                self.set_flag(CY, a & 0x80 != 0);
            }
            // JBC, JB, JNB, JC, JNC, JZ, JNZ, SJMP.
            0x10 => {
                let bit = self.fetch();
                let (a, m) = Self::bit_place(bit);
                let set = self.read_latch(a) & m != 0;
                if set {
                    self.change_bit(bit, |_| false);
                }
                self.branch(op, set);
            }
            0x20 | 0x30 => {
                let bit = self.fetch();
                let set = self.read_bit(bit);
                self.branch(op, set == (op == 0x20));
            }
            0x40 | 0x50 => self.branch(op, self.flag(CY) == (op == 0x40)),
            0x60 | 0x70 => self.branch(op, (self.acc() == 0) == (op == 0x60)),
            0x80 => self.branch(op, true),
            // ORL, ANL, XRL with a direct destination.
            0x42 | 0x43 | 0x52 | 0x53 | 0x62 | 0x63 => {
                let a = self.fetch();
                let v = if op & 1 == 0 {
                    self.acc()
                } else {
                    self.fetch()
                };
                let old = self.read_latch(a);
                self.write_direct(a, logic(row, old, v));
            }
            // C with a bit: ORL, ANL (72, 82) and with its complement (A0, B0).
            0x72 | 0xA0 | 0x82 | 0xB0 => {
                let bit = self.fetch();
                let b = self.read_bit(bit) != (op >= 0xA0);
                let c = self.flag(CY);
                let or = op == 0x72 || op == 0xA0;
                self.set_flag(CY, if or { c | b } else { c & b });
            }
            0x92 => {
                let (bit, c) = (self.fetch(), self.flag(CY));
                self.change_bit(bit, |_| c);
            }
            0xA2 => {
                let bit = self.fetch();
                self.set_flag(CY, self.read_bit(bit));
            }
            0xB2 | 0xC2 | 0xD2 => {
                let bit = self.fetch();
                self.change_bit(bit, |v| match op {
                    0xB2 => !v,
                    _ => op == 0xD2,
                });
            }
            0xB3 => self.set_flag(CY, !self.flag(CY)),
            0xC3 => self.set_flag(CY, false),
            0xD3 => self.set_flag(CY, true),
            // Data pointer, code and external memory.
            0x73 => self.pc = self.dptr().wrapping_add(self.acc().into()),
            0x83 => self.set_acc(self.code_byte(self.pc.wrapping_add(self.acc().into()))),
            0x93 => {
                let a = self.use_dptr().wrapping_add(self.acc().into());
                self.set_acc(self.code_byte(a));
            }
            0x90 => {
                let v = self.fetch16();
                self.set_dptr(v);
                self.switch_dptr();
            }
            0xA3 => {
                self.set_dptr(self.dptr().wrapping_add(1));
                self.switch_dptr();
            }
            0xE0 => {
                let a = self.use_dptr();
                self.set_acc(self.read_x(a));
            }
            0xF0 => {
                let a = self.use_dptr();
                self.write_x(a, self.acc());
            }
            // MOVX with @Ri reaches the first 256 bytes (assumed: the chip has no P2).
            0xE2 | 0xE3 => self.set_acc(self.read_x(self.reg(op & 1).into())),
            0xF2 | 0xF3 => self.write_x(self.reg(op & 1).into(), self.acc()),
            0xC0 => {
                let a = self.fetch();
                let v = self.read_direct(a);
                self.push(v);
            }
            0xD0 => {
                let a = self.fetch();
                let v = self.pop();
                self.write_direct(a, v);
            }
            // The accumulator alone.
            0x04 => self.set_acc(self.acc().wrapping_add(1)),
            0x14 => self.set_acc(self.acc().wrapping_sub(1)),
            0xC4 => self.set_acc(self.acc().rotate_left(4)),
            0xD4 => self.decimal_adjust(),
            0xE4 => self.set_acc(0),
            0xF4 => self.set_acc(!self.acc()),
            0xA4 => {
                let r = u16::from(self.acc()) * u16::from(self.sfr(B));
                self.set_acc(r as u8);
                self.put(B, (r >> 8) as u8);
                self.set_flag(CY, false);
                self.set_flag(OV, r > 0xFF);
            }
            0x84 => {
                let (a, b) = (self.acc(), self.sfr(B));
                // Division by zero leaves A and B undefined; here unchanged.
                if let Some(q) = a.checked_div(b) {
                    self.set_acc(q);
                    self.put(B, a % b);
                }
                self.set_flag(CY, false);
                self.set_flag(OV, b == 0);
            }
            0xA5 => self.stop(format!(
                "the reserved instruction A5h at 0x{:04X}",
                self.pc.wrapping_sub(1)
            )),
            0x74 => {
                let v = self.fetch();
                self.set_acc(v);
            }
            0xB4 => {
                let v = self.fetch();
                self.compare_jump(op, self.acc(), v);
            }
            0xB5 => {
                let a = self.fetch();
                let v = self.read_direct(a);
                self.compare_jump(op, self.acc(), v);
            }
            // The regular rows, with an operand.
            _ => self.execute_row(op, row),
        }
    }

    fn execute_row(&mut self, op: u8, row: u8) {
        let n = op & 0x0F;
        let direct = n == 5;
        match row {
            // INC, DEC.
            0 | 1 => {
                let by = if row == 0 { 1 } else { 0xFF };
                if direct {
                    let a = self.fetch();
                    let v = self.read_latch(a).wrapping_add(by);
                    self.write_direct(a, v);
                } else {
                    self.set_register(n, self.register(n).wrapping_add(by));
                }
            }
            2 | 3 => {
                let v = self.operand(op);
                self.add(v, row == 3 && self.flag(CY));
            }
            4..=6 => {
                let v = self.operand(op);
                self.set_acc(logic(row, self.acc(), v));
            }
            // MOV x,#data.
            7 => {
                if direct {
                    let a = self.fetch();
                    let v = self.fetch();
                    self.write_direct(a, v);
                } else {
                    let v = self.fetch();
                    self.set_register(n, v);
                }
            }
            // MOV direct,x (the source comes first).
            8 => {
                let v = self.operand(op);
                let a = self.fetch();
                self.write_direct(a, v);
            }
            9 => {
                let v = self.operand(op);
                self.subtract(v);
            }
            // MOV x,direct.
            0xA => {
                let a = self.fetch();
                let v = self.read_direct(a);
                self.set_register(n, v);
            }
            0xB => {
                let v = self.fetch();
                self.compare_jump(op, self.register(n), v);
            }
            0xC => {
                let old = self.acc();
                if direct {
                    let a = self.fetch();
                    self.set_acc(self.read_direct(a));
                    self.write_direct(a, old);
                } else {
                    self.set_acc(self.register(n));
                    self.set_register(n, old);
                }
            }
            // XCHD A,@Ri.
            0xD if n < 8 && !direct => {
                let (a, m) = (self.acc(), self.register(n));
                self.set_acc(a & 0xF0 | m & 0x0F);
                self.set_register(n, m & 0xF0 | a & 0x0F);
            }
            // DJNZ.
            0xD => {
                let v = if direct {
                    let a = self.fetch();
                    let v = self.read_latch(a).wrapping_sub(1);
                    self.write_direct(a, v);
                    v
                } else {
                    let v = self.register(n).wrapping_sub(1);
                    self.set_register(n, v);
                    v
                };
                self.branch(op, v != 0);
            }
            0xE => {
                let v = self.operand(op);
                self.set_acc(v);
            }
            _ => {
                if direct {
                    let a = self.fetch();
                    self.write_direct(a, self.acc());
                } else {
                    self.set_register(n, self.acc());
                }
            }
        }
    }
}

/// ORL, ANL or XRL by opcode row.
fn logic(row: u8, a: u8, b: u8) -> u8 {
    match row {
        4 => a | b,
        5 => a & b,
        _ => a ^ b,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reference Manual, instruction table (chapter 9).
    #[test]
    fn clocks_follow_the_manual() {
        let clocks = |op: u8| {
            (
                CLOCKS[usize::from(op)],
                CLOCKS[usize::from(op)] + taken_extra(op),
            )
        };
        for op in [0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0xB4] {
            assert_eq!(clocks(op), (1, 3), "{op:02X}");
        }
        for op in [0xB5, 0xB6, 0xBF, 0xD5, 0xD8, 0xDF] {
            assert_eq!(clocks(op), (2, 3), "{op:02X}");
        }
        for (op, n) in [
            (0x01, 3),
            (0xF1, 3),
            (0x80, 3),
            (0x73, 4),
            (0x93, 4),
            (0x83, 3),
            (0xA4, 2),
            (0x84, 6),
            (0xD4, 3),
            (0xE0, 2),
            (0xE2, 3),
            (0xD6, 1),
            (0xC0, 1),
            (0x90, 1),
        ] {
            assert_eq!(CLOCKS[usize::from(op as u8)], n, "{op:02X}");
        }
    }
}
