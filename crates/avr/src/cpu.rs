//! The AVRe+ instruction set of the ATmega328P (16-bit PC): decoding,
//! execution, flags and cycle counts per the AVR Instruction Set Manual.

use crate::mcu::Atmega328p;
use crate::regs::{C, H, I, N, S, SREG, T, V, Z};

/// Is `op` the first word of a two-word instruction (JMP, CALL, LDS, STS)?
fn two_words(op: u16) -> bool {
    op & 0xFE0C == 0x940C || op & 0xFC0F == 0x9000
}

/// Bit `n` of `x`.
fn bit_of(x: u8, n: u8) -> bool {
    x >> n & 1 == 1
}

impl Atmega328p {
    fn register(&self, n: usize) -> u8 {
        self.data[n]
    }

    fn set_r(&mut self, n: usize, v: u8) {
        self.data[n] = v;
    }

    fn pair(&self, n: usize) -> u16 {
        u16::from_le_bytes([self.data[n], self.data[n + 1]])
    }

    fn set_pair(&mut self, n: usize, v: u16) {
        [self.data[n], self.data[n + 1]] = v.to_le_bytes();
    }

    /// Set the flags in `mask` (SREG bit positions) to the bits of `values`.
    fn flags(&mut self, mask: u8, values: u8) {
        self.data[SREG] = (self.data[SREG] & !mask) | (values & mask);
    }

    /// Z, N, V (given), S = N ⊕ V for an 8-bit result.
    fn result_flags(r: u8, v: bool) -> u8 {
        let n = bit_of(r, 7);
        u8::from(r == 0) << Z | u8::from(n) << N | u8::from(v) << V | u8::from(n ^ v) << S
    }

    fn add_flags(&mut self, d: u8, r: u8, res: u8) {
        let carry = (d & r) | (r & !res) | (!res & d);
        let v = bit_of(d & r & !res | !d & !r & res, 7);
        let f = Self::result_flags(res, v)
            | u8::from(bit_of(carry, 7)) << C
            | u8::from(bit_of(carry, 3)) << H;
        self.flags(0x3F, f);
    }

    /// Flags of `d - r - borrow = res`; `keep_z` (SBC, CPC) only clears Z.
    fn sub_flags(&mut self, d: u8, r: u8, res: u8, keep_z: bool) {
        let borrow = (!d & r) | (r & res) | (res & !d);
        let v = bit_of(d & !r & !res | !d & r & res, 7);
        let mut f = Self::result_flags(res, v)
            | u8::from(bit_of(borrow, 7)) << C
            | u8::from(bit_of(borrow, 3)) << H;
        if keep_z && !self.flag(Z) {
            f &= !(1 << Z);
        }
        self.flags(0x3F, f);
    }

    fn logic_flags(&mut self, res: u8) {
        self.flags(0x1E, Self::result_flags(res, false));
    }

    /// Flags of a right shift (LSR, ROR, ASR) of `d` giving `res`.
    fn shift_flags(&mut self, d: u8, res: u8) {
        let (c, n) = (bit_of(d, 0), bit_of(res, 7));
        let v = n ^ c;
        let f = u8::from(res == 0) << Z
            | u8::from(n) << N
            | u8::from(v) << V
            | u8::from(n ^ v) << S
            | u8::from(c);
        self.flags(0x1F, f);
    }

    fn mul_flags(&mut self, res: u16) {
        self.flags(
            1 << C | 1 << Z,
            u8::from(res >> 15 == 1) << C | u8::from(res == 0) << Z,
        );
    }

    /// Skip the next instruction; returns the extra cycles (1 or 2).
    fn skip(&mut self) -> u32 {
        let words = if two_words(self.word(self.pc)) { 2 } else { 1 };
        self.pc += words;
        words
    }

    fn branch(&mut self, op: u16) {
        let k = (((op >> 3) & 0x7F) as i8) << 1 >> 1; // sign-extend 7 bits
        self.pc = (self.pc as i32 + i32::from(k)) as u32 & 0x3FFF;
    }

    /// Execute the instruction at PC; returns its cycle count.
    pub(crate) fn execute(&mut self) -> u32 {
        let op = self.word(self.pc);
        self.pc = (self.pc + 1) & 0x3FFF;
        let dest = usize::from(op >> 4 & 0x1F);
        let src = usize::from(op & 0x0F | (op >> 5 & 0x10));
        let dest_high = 16 + usize::from(op >> 4 & 0x0F);
        let k8 = (op >> 4 & 0xF0) as u8 | (op & 0x0F) as u8;
        match op >> 12 {
            0x0 => match op >> 10 {
                0 => match op >> 8 {
                    0 => 1, // NOP
                    1 => {
                        // MOVW
                        let (d, r) = (usize::from(op >> 4 & 0xF) * 2, usize::from(op & 0xF) * 2);
                        let v = self.pair(r);
                        self.set_pair(d, v);
                        1
                    }
                    2 => {
                        // MULS
                        let (d, r) = (
                            self.register(dest_high) as i8,
                            self.register(16 + usize::from(op & 0xF)) as i8,
                        );
                        let result = (i16::from(d) * i16::from(r)) as u16;
                        self.set_pair(0, result);
                        self.mul_flags(result);
                        2
                    }
                    _ => {
                        // MULSU, FMUL, FMULS, FMULSU (registers r16–r23)
                        let (d, r) = (
                            self.register(16 + usize::from(op >> 4 & 7)),
                            self.register(16 + usize::from(op & 7)),
                        );
                        let product = match op & 0x88 {
                            0x00 => i32::from(d as i8) * i32::from(r),
                            0x08 => i32::from(d) * i32::from(r),
                            0x80 => i32::from(d as i8) * i32::from(r as i8),
                            _ => i32::from(d as i8) * i32::from(r),
                        } as u16;
                        if op & 0x88 == 0 {
                            self.set_pair(0, product);
                            self.mul_flags(product);
                        } else {
                            let result = product << 1;
                            self.set_pair(0, result);
                            self.flags(
                                1 << C | 1 << Z,
                                u8::from(product >> 15 == 1) << C | u8::from(result == 0) << Z,
                            );
                        }
                        2
                    }
                },
                1 => {
                    // CPC
                    let (d, r) = (self.register(dest), self.register(src));
                    let result = d.wrapping_sub(r).wrapping_sub(u8::from(self.flag(C)));
                    self.sub_flags(d, r, result, true);
                    1
                }
                2 => {
                    // SBC
                    let (d, r) = (self.register(dest), self.register(src));
                    let result = d.wrapping_sub(r).wrapping_sub(u8::from(self.flag(C)));
                    self.sub_flags(d, r, result, true);
                    self.set_r(dest, result);
                    1
                }
                _ => {
                    // ADD (LSL)
                    let (d, r) = (self.register(dest), self.register(src));
                    let result = d.wrapping_add(r);
                    self.add_flags(d, r, result);
                    self.set_r(dest, result);
                    1
                }
            },
            0x1 => {
                let (d, r) = (self.register(dest), self.register(src));
                match op >> 10 & 3 {
                    0 => {
                        // CPSE
                        if d == r {
                            1 + self.skip()
                        } else {
                            1
                        }
                    }
                    1 => {
                        // CP
                        self.sub_flags(d, r, d.wrapping_sub(r), false);
                        1
                    }
                    2 => {
                        // SUB
                        let result = d.wrapping_sub(r);
                        self.sub_flags(d, r, result, false);
                        self.set_r(dest, result);
                        1
                    }
                    _ => {
                        // ADC (ROL)
                        let result = d.wrapping_add(r).wrapping_add(u8::from(self.flag(C)));
                        self.add_flags(d, r, result);
                        self.set_r(dest, result);
                        1
                    }
                }
            }
            0x2 => {
                let (d, r) = (self.register(dest), self.register(src));
                let result = match op >> 10 & 3 {
                    0 => d & r, // AND (TST)
                    1 => d ^ r, // EOR (CLR)
                    2 => d | r, // OR
                    _ => {
                        self.set_r(dest, r); // MOV
                        return 1;
                    }
                };
                self.logic_flags(result);
                self.set_r(dest, result);
                1
            }
            0x3 => {
                // CPI
                let d = self.register(dest_high);
                self.sub_flags(d, k8, d.wrapping_sub(k8), false);
                1
            }
            0x4 | 0x5 => {
                // SBCI, SUBI
                let d = self.register(dest_high);
                let carry = op >> 12 == 4 && self.flag(C);
                let result = d.wrapping_sub(k8).wrapping_sub(u8::from(carry));
                self.sub_flags(d, k8, result, op >> 12 == 4);
                self.set_r(dest_high, result);
                1
            }
            0x6 | 0x7 => {
                // ORI (SBR), ANDI (CBR)
                let d = self.register(dest_high);
                let result = if op >> 12 == 6 { d | k8 } else { d & k8 };
                self.logic_flags(result);
                self.set_r(dest_high, result);
                1
            }
            0x8 | 0xA => {
                // LDD / STD with displacement (LD/ST Y, Z without it)
                let q = usize::from((op >> 8 & 0x20) | (op >> 7 & 0x18) | (op & 7));
                let base = if op & 0x08 != 0 { 28 } else { 30 };
                let addr = usize::from(self.pair(base)) + q;
                if op & 0x0200 != 0 {
                    let v = self.register(dest);
                    self.write(addr, v);
                } else {
                    let v = self.read(addr);
                    self.set_r(dest, v);
                }
                2
            }
            0x9 => self.execute_9(op, dest, src),
            0xB => {
                // IN / OUT
                let a = 0x20 + usize::from((op >> 5 & 0x30) | (op & 0x0F));
                if op & 0x0800 != 0 {
                    let v = self.register(dest);
                    self.write(a, v);
                } else {
                    let v = self.read(a);
                    self.set_r(dest, v);
                }
                1
            }
            0xC | 0xD => {
                // RJMP, RCALL
                let k = ((op & 0x0FFF) as i16) << 4 >> 4;
                if op >> 12 == 0xD {
                    let ret = self.pc;
                    self.push_pc(ret);
                }
                self.pc = (self.pc as i32 + i32::from(k)) as u32 & 0x3FFF;
                if op >> 12 == 0xD {
                    3
                } else {
                    2
                }
            }
            0xE => {
                // LDI (SER)
                self.set_r(dest_high, k8);
                1
            }
            _ => {
                // 0xF: branches, BLD/BST, SBRC/SBRS
                let bit = (op & 7) as u8;
                match op >> 9 & 7 {
                    0..=3 => {
                        // BRBS (set) / BRBC (clear)
                        let set = self.flag(bit);
                        if set == (op & 0x0400 == 0) {
                            self.branch(op);
                            2
                        } else {
                            1
                        }
                    }
                    4 => {
                        // BLD
                        let v = self.register(dest) & !(1 << bit) | u8::from(self.flag(T)) << bit;
                        self.set_r(dest, v);
                        1
                    }
                    5 => {
                        // BST
                        let v = bit_of(self.register(dest), bit);
                        self.set_flag(T, v);
                        1
                    }
                    k => {
                        // SBRC (6), SBRS (7)
                        if bit_of(self.register(dest), bit) == (k == 7) {
                            1 + self.skip()
                        } else {
                            1
                        }
                    }
                }
            }
        }
    }

    /// The 0x9xxx group: loads, stores, one-operand, jumps, I/O bits, MUL.
    fn execute_9(&mut self, op: u16, dest: usize, src: usize) -> u32 {
        match op >> 9 & 7 {
            0 | 1 => {
                let store = op & 0x0200 != 0;
                let mode = op & 0x0F;
                match mode {
                    0x0 => {
                        // LDS / STS
                        let addr = usize::from(self.word(self.pc));
                        self.pc = (self.pc + 1) & 0x3FFF;
                        if store {
                            let v = self.register(dest);
                            self.write(addr, v);
                        } else {
                            let v = self.read(addr);
                            self.set_r(dest, v);
                        }
                        2
                    }
                    0x4 | 0x5 if !store => {
                        // LPM Rd, Z(+)
                        let z_pointer = self.pair(30);
                        let v = self.flash_byte(z_pointer);
                        self.set_r(dest, v);
                        if mode == 5 {
                            self.set_pair(30, z_pointer.wrapping_add(1));
                        }
                        3
                    }
                    0xF => {
                        if store {
                            let v = self.register(dest);
                            self.push(v);
                        } else {
                            let v = self.pop();
                            self.set_r(dest, v);
                        }
                        2
                    }
                    0x1 | 0x2 | 0x9 | 0xA | 0xC | 0xD | 0xE => {
                        // LD/ST via X, Y+, -Y, Z+, -Z
                        let base = match mode {
                            0x1 | 0x2 => 30,
                            0x9 | 0xA => 28,
                            _ => 26,
                        };
                        let mut p = self.pair(base);
                        if matches!(mode, 0x2 | 0xA | 0xE) {
                            p = p.wrapping_sub(1);
                        }
                        let addr = usize::from(p);
                        if store {
                            let v = self.register(dest);
                            self.write(addr, v);
                        } else {
                            let v = self.read(addr);
                            self.set_r(dest, v);
                        }
                        if matches!(mode, 0x1 | 0x9 | 0xD) {
                            p = p.wrapping_add(1);
                        }
                        if mode != 0xC {
                            self.set_pair(base, p);
                        }
                        2
                    }
                    _ => 1, // reserved / ELPM / XCH family: not on this device
                }
            }
            2 => self.execute_one(op, dest),
            3 => {
                // ADIW / SBIW
                let d = 24 + usize::from(op >> 4 & 3) * 2;
                let k = (op >> 2 & 0x30) | (op & 0x0F);
                let x = self.pair(d);
                let was_negative = bit_of(self.register(d + 1), 7);
                let (result, carry, v) = if op & 0x0100 == 0 {
                    let result = x.wrapping_add(k);
                    let r15 = result >> 15 == 1;
                    (result, !r15 & was_negative, !was_negative & r15)
                } else {
                    let result = x.wrapping_sub(k);
                    let r15 = result >> 15 == 1;
                    (result, r15 & !was_negative, was_negative & !r15)
                };
                self.set_pair(d, result);
                let n = result >> 15 == 1;
                let f = u8::from(result == 0) << Z
                    | u8::from(n) << N
                    | u8::from(v) << V
                    | u8::from(n ^ v) << S
                    | u8::from(carry) << C;
                self.flags(0x1F, f);
                2
            }
            4 | 5 => {
                // CBI, SBIC, SBI, SBIS
                let a = 0x20 + usize::from(op >> 3 & 0x1F);
                let bit = (op & 7) as u8;
                match op >> 8 & 3 {
                    0 | 2 => {
                        let set = op >> 8 & 3 == 2;
                        use crate::regs::{EIFR, PCIFR, PINB, PINC, PIND, TIFR0, TIFR1, TIFR2};
                        if matches!(a, PINB | PINC | PIND | TIFR0 | TIFR1 | TIFR2 | PCIFR | EIFR) {
                            // On these write-1 registers the ATmega328P's SBI/CBI write only the
                            // addressed bit: SBI toggles a PORT bit or clears a flag, CBI writes
                            // zero (no effect).
                            if set {
                                self.write(a, 1 << bit);
                            }
                        } else {
                            let v = self.data[a];
                            self.write(a, if set { v | 1 << bit } else { v & !(1 << bit) });
                        }
                        2
                    }
                    k => {
                        let v = self.read(a);
                        if bit_of(v, bit) == (k == 3) {
                            1 + self.skip()
                        } else {
                            1
                        }
                    }
                }
            }
            _ => {
                // MUL
                let result = u16::from(self.register(dest)) * u16::from(self.register(src));
                self.set_pair(0, result);
                self.mul_flags(result);
                2
            }
        }
    }

    /// 1001 010x: one-operand instructions, jumps, calls, SREG bits, misc.
    fn execute_one(&mut self, op: u16, d5: usize) -> u32 {
        let d = self.register(d5);
        match op & 0x0F {
            0x0 => {
                // COM
                let res = !d;
                self.flags(0x1F, Self::result_flags(res, false) | 1 << C);
                self.set_r(d5, res);
                1
            }
            0x1 => {
                // NEG
                let res = 0u8.wrapping_sub(d);
                let f = Self::result_flags(res, res == 0x80)
                    | u8::from(res != 0) << C
                    | u8::from(bit_of(res | d, 3)) << H;
                self.flags(0x3F, f);
                self.set_r(d5, res);
                1
            }
            0x2 => {
                self.set_r(d5, d.rotate_left(4)); // SWAP
                1
            }
            0x3 | 0xA => {
                // INC, DEC
                let inc = op & 0x0F == 3;
                let res = if inc {
                    d.wrapping_add(1)
                } else {
                    d.wrapping_sub(1)
                };
                let v = if inc { res == 0x80 } else { res == 0x7F };
                self.flags(0x1E, Self::result_flags(res, v));
                self.set_r(d5, res);
                1
            }
            0x5..=0x7 => {
                // ASR, LSR, ROR
                let top = match op & 0x0F {
                    5 => d & 0x80,
                    6 => 0,
                    _ => u8::from(self.flag(C)) << 7,
                };
                let res = top | d >> 1;
                self.shift_flags(d, res);
                self.set_r(d5, res);
                1
            }
            0x8 => self.execute_misc(op),
            0x9 => {
                // IJMP / ICALL
                let z = u32::from(self.pair(30));
                if op & 0x0100 != 0 {
                    let ret = self.pc;
                    self.push_pc(ret);
                    self.pc = z & 0x3FFF;
                    3
                } else {
                    self.pc = z & 0x3FFF;
                    2
                }
            }
            0xC..=0xF => {
                // JMP / CALL (22-bit address; 14 bits used)
                let k = u32::from(op >> 3 & 0x3E | op & 1) << 16 | u32::from(self.word(self.pc));
                let ret = (self.pc + 1) & 0x3FFF;
                if op & 0x02 != 0 {
                    self.push_pc(ret);
                    self.pc = k & 0x3FFF;
                    4
                } else {
                    self.pc = k & 0x3FFF;
                    3
                }
            }
            _ => 1, // 0x4 (reserved), 0xB (DES: XMEGA only)
        }
    }

    /// 1001 010x xxxx 1000: BSET, BCLR, RET, RETI, SLEEP, BREAK, WDR, LPM, SPM.
    fn execute_misc(&mut self, op: u16) -> u32 {
        if op & 0x0100 == 0 {
            // BSET / BCLR
            let bit = (op >> 4 & 7) as u8;
            let set = op & 0x80 == 0;
            self.set_flag(bit, set);
            if bit == I && set {
                self.irq_delay = 1;
            }
            return 1;
        }
        match op >> 4 & 0x0F {
            0x0 | 0x1 => {
                // RET / RETI
                self.pc = self.pop_pc();
                if op & 0x10 != 0 {
                    self.set_flag(I, true);
                    self.irq_delay = 1;
                }
                4
            }
            0x8 => {
                self.sleep();
                1
            }
            0x9 => {
                self.halted = true; // BREAK: stops like a debugger would
                1
            }
            0xA => {
                self.watchdog_reset();
                1
            }
            0xC => {
                // LPM (r0 ← (Z))
                let v = self.flash_byte(self.pair(30));
                self.set_r(0, v);
                3
            }
            _ => 1, // SPM (self-programming not modelled), ELPM
        }
    }
}
