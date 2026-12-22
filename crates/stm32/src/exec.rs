//! Thumb and Thumb-2 instructions of ARMv7-M, with the DSP extension of
//! ARMv7E-M on the Cortex-M4 (Architecture Reference Manual, A5–A7).
//! Cycle counts follow the Cortex-M3/M4 Technical Reference Manuals with a
//! pipeline refill of 2 cycles; they are approximate.

use crate::alu::{
    add_with_carry, decode_imm_shift, expand_imm_c, reg_shift, shift_c, sign_extend, signed_sat,
    unsigned_sat, Shift,
};
use crate::bus::Bus;
use crate::cpu::{Cpu, Fault, Halt, DIVBYZERO, UNDEFINSTR};

type R = Result<(), Fault>;

const UNDEF: Fault = Fault::Usage(UNDEFINSTR);

impl Cpu {
    // ---- 16-bit -----------------------------------------------------------

    pub(crate) fn exec16<B: Bus>(&mut self, b: &mut B, op: u32) -> R {
        let s = !self.in_it();
        match op >> 10 {
            0b00_0000..=0b00_1111 => {
                self.t16_shift_add(op, s);
                Ok(())
            }
            0b01_0000 => {
                self.t16_dp(op, s);
                Ok(())
            }
            0b01_0001 => self.t16_special(op),
            0b01_0010 | 0b01_0011 => {
                let addr = (self.pc.wrapping_add(4) & !3).wrapping_add((op & 0xff) * 4);
                let v = self.read(b, addr, 4)?;
                self.r[(op >> 8 & 7) as usize] = v;
                self.extra += 1;
                Ok(())
            }
            0b01_0100..=0b10_0111 => self.t16_ldst(b, op),
            0b10_1000 | 0b10_1001 => {
                let v = (self.pc.wrapping_add(4) & !3).wrapping_add((op & 0xff) * 4);
                self.r[(op >> 8 & 7) as usize] = v;
                Ok(())
            }
            0b10_1010 | 0b10_1011 => {
                self.r[(op >> 8 & 7) as usize] = self.r[13].wrapping_add((op & 0xff) * 4);
                Ok(())
            }
            0b10_1100..=0b10_1111 => self.t16_misc(b, op),
            0b11_0000..=0b11_0011 => {
                let n = op >> 8 & 7;
                let list = op & 0xff;
                if op & 0x800 == 0 {
                    let end = self.stm(b, self.r[n as usize], list)?;
                    self.r[n as usize] = end;
                } else {
                    let end = self.ldm(b, self.r[n as usize], list)?;
                    if list >> n & 1 == 0 {
                        self.r[n as usize] = end;
                    }
                }
                Ok(())
            }
            0b11_0100..=0b11_0111 => {
                let cond = op >> 8 & 15;
                match cond {
                    14 => Err(UNDEF),
                    15 => {
                        self.svc();
                        Ok(())
                    }
                    _ => {
                        if self.cond(cond) {
                            let target = self.reg(15).wrapping_add(sign_extend(op & 0xff, 8) << 1);
                            self.branch(target);
                        }
                        Ok(())
                    }
                }
            }
            0b11_1000 | 0b11_1001 => {
                let target = self.reg(15).wrapping_add(sign_extend(op & 0x7ff, 11) << 1);
                self.branch(target);
                Ok(())
            }
            _ => Err(UNDEF),
        }
    }

    fn t16_shift_add(&mut self, op: u32, s: bool) {
        let d = (op & 7) as usize;
        let m = op >> 3 & 7;
        match op >> 11 & 7 {
            0..=2 => {
                let (ty, n) = decode_imm_shift(op >> 11 & 3, op >> 6 & 31);
                let (r, c) = shift_c(self.reg(m), ty, n, self.c);
                self.r[d] = r;
                if s {
                    self.set_nz(r);
                    self.c = c;
                }
            }
            3 => {
                let x = if op & 0x400 != 0 {
                    op >> 6 & 7
                } else {
                    self.reg(op >> 6 & 7)
                };
                let res = if op & 0x200 != 0 {
                    add_with_carry(self.reg(m), !x, true)
                } else {
                    add_with_carry(self.reg(m), x, false)
                };
                self.r[d] = res.0;
                if s {
                    self.set_nzcv(res);
                }
            }
            k => {
                let d = (op >> 8 & 7) as usize;
                let imm = op & 0xff;
                match k {
                    4 => {
                        self.r[d] = imm;
                        if s {
                            self.set_nz(imm);
                        }
                    }
                    5 => self.set_nzcv(add_with_carry(self.r[d], !imm, true)),
                    6 | 7 => {
                        let res = if k == 6 {
                            add_with_carry(self.r[d], imm, false)
                        } else {
                            add_with_carry(self.r[d], !imm, true)
                        };
                        self.r[d] = res.0;
                        if s {
                            self.set_nzcv(res);
                        }
                    }
                    _ => unreachable!(),
                }
            }
        }
    }

    fn t16_dp(&mut self, op: u32, s: bool) {
        let d = (op & 7) as usize;
        let a = self.r[d];
        let m = self.r[(op >> 3 & 7) as usize];
        let logic = |cpu: &mut Self, r: u32, c: bool, write: bool| {
            if write {
                cpu.r[d] = r;
            }
            if s || !write {
                cpu.set_nz(r);
                cpu.c = c;
            }
        };
        let arith = |cpu: &mut Self, res: (u32, bool, bool), write: bool| {
            if write {
                cpu.r[d] = res.0;
            }
            if s || !write {
                cpu.set_nzcv(res);
            }
        };
        let c = self.c;
        match op >> 6 & 15 {
            0 => logic(self, a & m, c, true),
            1 => logic(self, a ^ m, c, true),
            k @ 2..=4 | k @ 7 => {
                let ty = match k {
                    2 => Shift::Lsl,
                    3 => Shift::Lsr,
                    4 => Shift::Asr,
                    _ => Shift::Ror,
                };
                let (r, c) = shift_c(a, ty, m & 0xff, c);
                logic(self, r, c, true);
            }
            5 => arith(self, add_with_carry(a, m, c), true),
            6 => arith(self, add_with_carry(a, !m, c), true),
            8 => logic(self, a & m, c, false),
            9 => arith(self, add_with_carry(!m, 0, true), true),
            10 => arith(self, add_with_carry(a, !m, true), false),
            11 => arith(self, add_with_carry(a, m, false), false),
            12 => logic(self, a | m, c, true),
            13 => {
                let r = a.wrapping_mul(m);
                self.r[d] = r;
                if s {
                    self.set_nz(r);
                }
            }
            14 => logic(self, a & !m, c, true),
            _ => logic(self, !m, c, true),
        }
    }

    fn t16_special(&mut self, op: u32) -> R {
        let dn = (op >> 4 & 8) | (op & 7);
        let m = op >> 3 & 15;
        match op >> 8 & 3 {
            0 => {
                let r = self.reg(dn).wrapping_add(self.reg(m));
                self.set(dn, r);
            }
            1 => self.set_nzcv(add_with_carry(self.reg(dn), !self.reg(m), true)),
            2 => {
                let v = self.reg(m);
                self.set(dn, v);
            }
            _ => {
                let target = self.reg(m);
                if op & 0x80 != 0 {
                    self.r[14] = self.pc.wrapping_add(2) | 1;
                }
                self.bx(target)?;
            }
        }
        Ok(())
    }

    fn t16_ldst<B: Bus>(&mut self, b: &mut B, op: u32) -> R {
        let t = op & 7;
        let n = op >> 3 & 7;
        let imm5 = op >> 6 & 31;
        let (load, size, signed, addr) = match op >> 12 {
            0b0101 => {
                let addr = self.reg(n).wrapping_add(self.reg(op >> 6 & 7));
                match op >> 9 & 7 {
                    0 => (false, 4, false, addr),
                    1 => (false, 2, false, addr),
                    2 => (false, 1, false, addr),
                    3 => (true, 1, true, addr),
                    4 => (true, 4, false, addr),
                    5 => (true, 2, false, addr),
                    6 => (true, 1, false, addr),
                    _ => (true, 2, true, addr),
                }
            }
            0b0110 => (
                op & 0x800 != 0,
                4,
                false,
                self.reg(n).wrapping_add(imm5 * 4),
            ),
            0b0111 => (op & 0x800 != 0, 1, false, self.reg(n).wrapping_add(imm5)),
            0b1000 => (
                op & 0x800 != 0,
                2,
                false,
                self.reg(n).wrapping_add(imm5 * 2),
            ),
            _ => {
                let t = op >> 8 & 7;
                let addr = self.r[13].wrapping_add((op & 0xff) * 4);
                return if op & 0x800 != 0 {
                    self.r[t as usize] = self.read(b, addr, 4)?;
                    self.extra += 1;
                    Ok(())
                } else {
                    self.write(b, addr, 4, self.r[t as usize])
                };
            }
        };
        if load {
            let v = self.read(b, addr, size)?;
            self.r[t as usize] = if signed { sign_extend(v, size * 8) } else { v };
            self.extra += 1;
            Ok(())
        } else {
            self.write(b, addr, size, self.r[t as usize])
        }
    }

    fn t16_misc<B: Bus>(&mut self, b: &mut B, op: u32) -> R {
        match op >> 8 & 15 {
            0b0000 => {
                let imm = (op & 0x7f) * 4;
                self.r[13] = if op & 0x80 == 0 {
                    self.r[13].wrapping_add(imm)
                } else {
                    self.r[13].wrapping_sub(imm)
                };
            }
            0b0001 | 0b0011 | 0b1001 | 0b1011 => {
                let imm = (op >> 9 & 1) << 6 | (op >> 3 & 31) << 1;
                let zero = self.r[(op & 7) as usize] == 0;
                if zero != (op & 0x800 != 0) {
                    let target = self.reg(15).wrapping_add(imm);
                    self.branch(target);
                }
            }
            0b0010 => {
                let m = self.r[(op >> 3 & 7) as usize];
                self.r[(op & 7) as usize] = match op >> 6 & 3 {
                    0 => sign_extend(m, 16),
                    1 => sign_extend(m, 8),
                    2 => m & 0xffff,
                    _ => m & 0xff,
                };
            }
            0b0100 | 0b0101 => {
                let list = op & 0xff | (op & 0x100) << 6;
                self.push(b, list)?;
            }
            0b0110 => {
                if op & 0xffe8 != 0xb660 {
                    return Err(UNDEF);
                }
                let disable = op & 0x10 != 0;
                if self.privileged() {
                    if op & 2 != 0 {
                        self.primask = disable;
                    }
                    if op & 1 != 0 && (!disable || self.execution_priority() > -1) {
                        self.faultmask = disable;
                    }
                }
            }
            0b1010 => {
                let m = self.r[(op >> 3 & 7) as usize];
                self.r[(op & 7) as usize] = match op >> 6 & 3 {
                    0 => m.swap_bytes(),
                    1 => rev16(m),
                    3 => sign_extend(u32::from((m as u16).swap_bytes()), 16),
                    _ => return Err(UNDEF),
                };
            }
            0b1100 | 0b1101 => {
                let list = op & 0xff | (op & 0x100) << 7;
                self.pop(b, list)?;
            }
            0b1110 => {
                self.halt = Some(Halt::Breakpoint(self.pc));
            }
            0b1111 => {
                if op & 0xf != 0 {
                    self.it = op & 0xff;
                } else {
                    self.hint(op >> 4 & 15);
                }
            }
            _ => return Err(UNDEF),
        }
        Ok(())
    }

    fn hint(&mut self, h: u32) {
        match h {
            2 => self.wfe(),
            3 => self.wfi(),
            4 => self.sev(),
            _ => {}
        }
    }

    /// Store `list` from `addr` up; returns the address after the last.
    fn stm<B: Bus>(&mut self, b: &mut B, mut addr: u32, list: u32) -> Result<u32, Fault> {
        for k in 0..15 {
            if list >> k & 1 != 0 {
                self.write_aligned(b, addr, self.r[k as usize])?;
                addr = addr.wrapping_add(4);
                self.extra += 1;
            }
        }
        Ok(addr)
    }

    /// Load `list` from `addr` up (R15 last, as a branch); returns the end.
    fn ldm<B: Bus>(&mut self, b: &mut B, mut addr: u32, list: u32) -> Result<u32, Fault> {
        let mut pc = None;
        let mut vals = [0u32; 16];
        for (k, v) in vals.iter_mut().enumerate() {
            if list >> k & 1 != 0 {
                *v = self.read_aligned(b, addr)?;
                addr = addr.wrapping_add(4);
                self.extra += 1;
                if k == 15 {
                    pc = Some(*v);
                }
            }
        }
        for (k, v) in vals.iter().enumerate().take(15) {
            if list >> k & 1 != 0 {
                if k == 13 {
                    self.r[13] = v & !3;
                } else {
                    self.r[k] = *v;
                }
            }
        }
        if let Some(pc) = pc {
            self.bx(pc)?;
        }
        Ok(addr)
    }

    fn push<B: Bus>(&mut self, b: &mut B, list: u32) -> R {
        let start = self.r[13].wrapping_sub(4 * list.count_ones());
        self.stm(b, start, list)?;
        self.r[13] = start;
        Ok(())
    }

    fn pop<B: Bus>(&mut self, b: &mut B, list: u32) -> R {
        // The SP is written before a loaded PC can return from an exception.
        let sp = self.r[13];
        let end = sp.wrapping_add(4 * list.count_ones());
        let saved = self.r[13];
        let r = self.ldm(b, sp, list);
        if r.is_err() {
            self.r[13] = saved;
        } else if list >> 13 & 1 == 0 {
            self.r[13] = end;
        }
        r.map(|_| ())
    }

    // ---- 32-bit -----------------------------------------------------------

    pub(crate) fn exec32<B: Bus>(&mut self, b: &mut B, h1: u32, h2: u32) -> R {
        let op2 = h1 >> 4 & 0x7f;
        match h1 >> 11 & 3 {
            1 => {
                if op2 & 0x64 == 0 {
                    self.t32_ldm_stm(b, h1, h2)
                } else if op2 & 0x64 == 4 {
                    self.t32_dual(b, h1, h2)
                } else if op2 & 0x60 == 0x20 {
                    self.t32_dp_shifted(h1, h2)
                } else {
                    self.coprocessor(b, h1, h2)
                }
            }
            2 => {
                if h2 & 0x8000 != 0 {
                    self.t32_branch_misc(h1, h2)
                } else if op2 & 0x20 == 0 {
                    let imm12 = (h1 >> 10 & 1) << 11 | (h2 >> 12 & 7) << 8 | h2 & 0xff;
                    let (x, c) = expand_imm_c(imm12, self.c);
                    self.data_processing(h1 >> 5 & 15, h1 & 0x10 != 0, h1 & 15, h2 >> 8 & 15, x, c)
                } else {
                    self.t32_plain_imm(h1, h2)
                }
            }
            _ => {
                if op2 & 0x71 == 0 {
                    self.t32_store(b, h1, h2)
                } else if op2 & 0x67 == 1 || op2 & 0x67 == 3 || op2 & 0x67 == 5 {
                    self.t32_load(b, h1, h2)
                } else if op2 & 0x70 == 0x20 {
                    self.t32_dp_reg(h1, h2)
                } else if op2 & 0x78 == 0x30 {
                    self.t32_mul(h1, h2)
                } else if op2 & 0x78 == 0x38 {
                    self.t32_long_mul(h1, h2)
                } else if op2 & 0x40 != 0 {
                    self.coprocessor(b, h1, h2)
                } else {
                    Err(UNDEF)
                }
            }
        }
    }

    fn t32_ldm_stm<B: Bus>(&mut self, b: &mut B, h1: u32, h2: u32) -> R {
        let n = h1 & 15;
        let wback = h1 & 0x20 != 0;
        let load = h1 & 0x10 != 0;
        let list = h2 & 0xffff;
        let count = list.count_ones();
        let base = self.reg(n);
        let (start, end) = match h1 >> 7 & 3 {
            1 => (base, base.wrapping_add(4 * count)),
            2 => {
                let s = base.wrapping_sub(4 * count);
                (s, s)
            }
            _ => return Err(UNDEF),
        };
        if load {
            let saved = self.r[13];
            if wback && list >> n & 1 == 0 {
                self.set(n, end);
            }
            if let Err(f) = self.ldm(b, start, list) {
                self.r[13] = saved;
                return Err(f);
            }
        } else {
            self.stm(b, start, list)?;
            if wback {
                self.set(n, end);
            }
        }
        Ok(())
    }

    fn t32_dual<B: Bus>(&mut self, bus: &mut B, h1: u32, h2: u32) -> R {
        let op1 = h1 >> 7 & 3;
        let op2 = h1 >> 4 & 3;
        let base_reg = h1 & 15;
        let reg1 = h2 >> 12;
        let reg2 = h2 >> 8 & 15;
        let imm8 = (h2 & 0xff) * 4;
        match (op1, op2) {
            (0, 0) => {
                let addr = self.reg(base_reg).wrapping_add(imm8);
                self.strex(bus, addr, 4, reg1, reg2)
            }
            (0, 1) => {
                let addr = self.reg(base_reg).wrapping_add(imm8);
                let v = self.read_aligned(bus, addr)?;
                self.r[reg1 as usize] = v;
                self.exclusive = true;
                self.extra += 1;
                Ok(())
            }
            (1, 0) => {
                let size = match h2 >> 4 & 15 {
                    4 => 1,
                    5 => 2,
                    _ => return Err(UNDEF),
                };
                self.strex(bus, self.reg(base_reg), size, reg1, h2 & 15)
            }
            (1, 1) => {
                let index_reg = h2 & 15;
                match h2 >> 4 & 15 {
                    0 | 1 => {
                        let half = h2 & 0x10 != 0;
                        let addr = if half {
                            self.reg(base_reg).wrapping_add(self.reg(index_reg) << 1)
                        } else {
                            self.reg(base_reg).wrapping_add(self.reg(index_reg))
                        };
                        let off = self.read(bus, addr, if half { 2 } else { 1 })?;
                        let target = self.reg(15).wrapping_add(off * 2);
                        self.branch(target);
                        self.extra += 1;
                        Ok(())
                    }
                    k @ (4 | 5) => {
                        let v = self.read(bus, self.reg(base_reg), if k == 4 { 1 } else { 2 })?;
                        self.r[reg1 as usize] = v;
                        self.exclusive = true;
                        self.extra += 1;
                        Ok(())
                    }
                    _ => Err(UNDEF),
                }
            }
            _ => {
                let pre_indexed = h1 & 0x100 != 0;
                let add_offset = h1 & 0x80 != 0;
                let write_back = h1 & 0x20 != 0;
                let load = op2 & 1 != 0;
                let base = if base_reg == 15 {
                    self.reg(15) & !3
                } else {
                    self.reg(base_reg)
                };
                let off = if add_offset {
                    base.wrapping_add(imm8)
                } else {
                    base.wrapping_sub(imm8)
                };
                let addr = if pre_indexed { off } else { base };
                if load {
                    let a = self.read_aligned(bus, addr)?;
                    let c = self.read_aligned(bus, addr.wrapping_add(4))?;
                    self.set(reg1, a);
                    self.set(reg2, c);
                } else {
                    let (a, c) = (self.reg(reg1), self.reg(reg2));
                    self.write_aligned(bus, addr, a)?;
                    self.write_aligned(bus, addr.wrapping_add(4), c)?;
                }
                if write_back {
                    self.set(base_reg, off);
                }
                self.extra += 1;
                Ok(())
            }
        }
    }

    fn strex<B: Bus>(&mut self, b: &mut B, addr: u32, size: u32, t: u32, d: u32) -> R {
        if size > 1 && addr & (size - 1) != 0 {
            return Err(Fault::Usage(crate::cpu::UNALIGNED));
        }
        if self.exclusive {
            self.write(b, addr, size, self.reg(t))?;
            self.r[d as usize] = 0;
        } else {
            self.r[d as usize] = 1;
        }
        self.exclusive = false;
        Ok(())
    }

    fn t32_dp_shifted(&mut self, h1: u32, h2: u32) -> R {
        let op = h1 >> 5 & 15;
        let n = h1 & 15;
        let d = h2 >> 8 & 15;
        let imm5 = (h2 >> 12 & 7) << 2 | (h2 >> 6 & 3);
        let (ty, amount) = decode_imm_shift(h2 >> 4 & 3, imm5);
        let (x, c) = shift_c(self.reg(h2 & 15), ty, amount, self.c);
        if op == 6 {
            // PKHBT / PKHTB.
            if !self.is_m4 {
                return Err(UNDEF);
            }
            let r = if h2 & 0x20 != 0 {
                self.reg(n) & 0xffff_0000 | x & 0xffff
            } else {
                x & 0xffff_0000 | self.reg(n) & 0xffff
            };
            self.set(d, r);
            return Ok(());
        }
        self.data_processing(op, h1 & 0x10 != 0, n, d, x, c)
    }

    /// Data processing with a modified immediate or a shifted register:
    /// `x` is the second operand and `c` the shifter's carry out.
    fn data_processing(&mut self, op: u32, s: bool, n: u32, d: u32, x: u32, c: bool) -> R {
        let test = d == 15 && s;
        let logic = |cpu: &mut Self, r: u32| {
            if !test {
                cpu.set(d, r);
            }
            if s {
                cpu.set_nz(r);
                cpu.c = c;
            }
        };
        let arith = |cpu: &mut Self, res: (u32, bool, bool)| {
            if !test {
                cpu.set(d, res.0);
            }
            if s {
                cpu.set_nzcv(res);
            }
        };
        let a = self.reg(n);
        match op {
            0 => logic(self, a & x),
            1 => logic(self, a & !x),
            2 => logic(self, if n == 15 { x } else { a | x }),
            3 => logic(self, if n == 15 { !x } else { a | !x }),
            4 => logic(self, a ^ x),
            8 => arith(self, add_with_carry(a, x, false)),
            10 => arith(self, add_with_carry(a, x, self.c)),
            11 => arith(self, add_with_carry(a, !x, self.c)),
            13 => arith(self, add_with_carry(a, !x, true)),
            14 => arith(self, add_with_carry(!a, x, true)),
            _ => return Err(UNDEF),
        }
        Ok(())
    }

    fn t32_plain_imm(&mut self, h1: u32, h2: u32) -> R {
        let n = h1 & 15;
        let d = h2 >> 8 & 15;
        let imm12 = (h1 >> 10 & 1) << 11 | (h2 >> 12 & 7) << 8 | h2 & 0xff;
        let imm16 = (h1 & 15) << 12 | imm12;
        let lsb = (h2 >> 12 & 7) << 2 | (h2 >> 6 & 3);
        let low5 = h2 & 31;
        let rn = self.reg(n);
        match h1 >> 4 & 31 {
            0 => {
                let base = if n == 15 { self.reg(15) & !3 } else { rn };
                self.set(d, base.wrapping_add(imm12));
            }
            4 => self.set(d, imm16),
            10 => {
                let base = if n == 15 { self.reg(15) & !3 } else { rn };
                self.set(d, base.wrapping_sub(imm12));
            }
            12 => {
                let v = self.reg(d) & 0xffff | imm16 << 16;
                self.set(d, v);
            }
            k @ (16 | 18 | 24 | 26) => {
                let signed = k < 24;
                if k & 2 != 0 && lsb == 0 {
                    // SSAT16 / USAT16.
                    if !self.is_m4 {
                        return Err(UNDEF);
                    }
                    let bits = if signed { low5 + 1 } else { low5 };
                    let mut out = 0;
                    for half in 0..2 {
                        let v = i64::from((rn >> (16 * half)) as u16 as i16);
                        let (r, q) = if signed {
                            signed_sat(v, bits)
                        } else {
                            unsigned_sat(v, bits)
                        };
                        self.q |= q;
                        out |= (r & 0xffff) << (16 * half);
                    }
                    self.set(d, out);
                } else {
                    let v = if k & 2 != 0 {
                        i64::from((rn as i32) >> lsb.min(31))
                    } else {
                        i64::from((rn << lsb) as i32)
                    };
                    let (r, q) = if signed {
                        signed_sat(v, low5 + 1)
                    } else {
                        unsigned_sat(v, low5)
                    };
                    self.q |= q;
                    self.set(d, r);
                }
            }
            20 | 28 => {
                let width = low5 + 1;
                if lsb + width > 32 {
                    return Err(UNDEF);
                }
                let field = (u64::from(rn) >> lsb) as u32 & low_bits(width);
                let r = if h1 >> 4 & 31 == 20 {
                    sign_extend(field, width)
                } else {
                    field
                };
                self.set(d, r);
            }
            22 => {
                let msb = low5;
                if msb >= lsb {
                    let m = low_bits(msb - lsb + 1) << lsb;
                    let src = if n == 15 { 0 } else { rn << lsb };
                    let v = self.reg(d) & !m | src & m;
                    self.set(d, v);
                }
            }
            _ => return Err(UNDEF),
        }
        Ok(())
    }

    fn t32_branch_misc(&mut self, h1: u32, h2: u32) -> R {
        let op1 = h2 >> 12 & 7;
        let s = h1 >> 10 & 1;
        let j1 = h2 >> 13 & 1;
        let j2 = h2 >> 11 & 1;
        let imm11 = h2 & 0x7ff;
        if op1 & 5 == 0 {
            if h1 >> 7 & 7 != 7 {
                let imm = s << 20 | j2 << 19 | j1 << 18 | (h1 & 63) << 12 | imm11 << 1;
                if self.cond(h1 >> 6 & 15) {
                    let target = self.reg(15).wrapping_add(sign_extend(imm, 21));
                    self.branch(target);
                }
                return Ok(());
            }
            return match h1 >> 4 & 0x7f {
                0b011_1000 | 0b011_1001 => {
                    let v = self.reg(h1 & 15);
                    self.msr(h2 & 0xff, h2 >> 10 & 3, v);
                    Ok(())
                }
                0b011_1010 => {
                    self.hint(h2 & 0xff);
                    Ok(())
                }
                0b011_1011 => {
                    if h2 >> 4 & 15 == 2 {
                        self.exclusive = false;
                    }
                    Ok(())
                }
                0b011_1110 | 0b011_1111 => {
                    let v = self.mrs(h2 & 0xff);
                    self.set(h2 >> 8 & 15, v);
                    Ok(())
                }
                _ => Err(UNDEF),
            };
        }
        if op1 & 5 == 4 {
            return Err(UNDEF);
        }
        let i1 = !(j1 ^ s) & 1;
        let i2 = !(j2 ^ s) & 1;
        let imm = s << 24 | i1 << 23 | i2 << 22 | (h1 & 0x3ff) << 12 | imm11 << 1;
        let target = self.reg(15).wrapping_add(sign_extend(imm, 25));
        if op1 & 5 == 5 {
            self.r[14] = self.pc.wrapping_add(4) | 1;
        }
        self.branch(target);
        Ok(())
    }

    /// Address and write-back of a single load or store (not literal).
    fn single_addr(&self, h1: u32, h2: u32) -> Result<(u32, Option<u32>), Fault> {
        let rn = self.reg(h1 & 15);
        if h1 & 0x80 != 0 {
            Ok((rn.wrapping_add(h2 & 0xfff), None))
        } else if h2 & 0x800 != 0 {
            let imm = h2 & 0xff;
            let off = if h2 & 0x200 != 0 {
                rn.wrapping_add(imm)
            } else {
                rn.wrapping_sub(imm)
            };
            let addr = if h2 & 0x400 != 0 { off } else { rn };
            Ok((addr, (h2 & 0x100 != 0).then_some(off)))
        } else if h2 >> 6 & 63 == 0 {
            Ok((rn.wrapping_add(self.reg(h2 & 15) << (h2 >> 4 & 3)), None))
        } else {
            Err(UNDEF)
        }
    }

    fn t32_store<B: Bus>(&mut self, b: &mut B, h1: u32, h2: u32) -> R {
        let size = match h1 >> 5 & 3 {
            0 => 1,
            1 => 2,
            2 => 4,
            _ => return Err(UNDEF),
        };
        if h1 & 15 == 15 {
            return Err(UNDEF);
        }
        let (addr, wb) = self.single_addr(h1, h2)?;
        self.write(b, addr, size, self.reg(h2 >> 12))?;
        if let Some(off) = wb {
            self.set(h1 & 15, off);
        }
        Ok(())
    }

    fn t32_load<B: Bus>(&mut self, b: &mut B, h1: u32, h2: u32) -> R {
        let size = 1 << (h1 >> 5 & 3);
        let signed = h1 & 0x100 != 0;
        let n = h1 & 15;
        let t = h2 >> 12;
        let (addr, wb) = if n == 15 {
            let base = self.reg(15) & !3;
            let imm = h2 & 0xfff;
            let a = if h1 & 0x80 != 0 {
                base.wrapping_add(imm)
            } else {
                base.wrapping_sub(imm)
            };
            (a, None)
        } else {
            self.single_addr(h1, h2)?
        };
        if t == 15 && size < 4 {
            // PLD / PLI: no effect.
            return Ok(());
        }
        let v = self.read(b, addr, size)?;
        let v = if signed { sign_extend(v, size * 8) } else { v };
        if let Some(off) = wb {
            self.set(n, off);
        }
        self.extra += 1;
        if t == 15 {
            self.bx(v)
        } else {
            self.set(t, v);
            Ok(())
        }
    }

    fn t32_dp_reg(&mut self, h1: u32, h2: u32) -> R {
        let op1 = h1 >> 4 & 15;
        let op2 = h2 >> 4 & 15;
        let reg_n = h1 & 15;
        let dest = h2 >> 8 & 15;
        let reg_m = h2 & 15;
        let (rn, rm) = (self.reg(reg_n), self.reg(reg_m));
        if op1 < 8 && op2 == 0 {
            let (r, c) = shift_c(rn, reg_shift(op1 >> 1), rm & 0xff, self.c);
            self.set(dest, r);
            if op1 & 1 != 0 {
                self.set_nz(r);
                self.c = c;
            }
            return Ok(());
        }
        if op1 < 8 && op2 & 8 != 0 {
            let x = rm.rotate_right((h2 >> 4 & 3) * 8);
            let acc = if reg_n == 15 { 0 } else { rn };
            let r = match op1 {
                0 => acc.wrapping_add(sign_extend(x, 16)),
                1 => acc.wrapping_add(x & 0xffff),
                2 | 3 if self.is_m4 => {
                    let ext = |v: u32| {
                        if op1 == 2 {
                            sign_extend(v & 0xff, 8)
                        } else {
                            v & 0xff
                        }
                    };
                    let lo = acc.wrapping_add(ext(x)) & 0xffff;
                    let hi = (acc >> 16).wrapping_add(ext(x >> 16)) & 0xffff;
                    hi << 16 | lo
                }
                4 => acc.wrapping_add(sign_extend(x & 0xff, 8)),
                5 => acc.wrapping_add(x & 0xff),
                _ => return Err(UNDEF),
            };
            self.set(dest, r);
            return Ok(());
        }
        if op1 & 8 != 0 && op2 & 8 == 0 {
            if !self.is_m4 {
                return Err(UNDEF);
            }
            let r = self.parallel(op1 & 7, op2 & 7, rn, rm)?;
            self.set(dest, r);
            return Ok(());
        }
        if op1 & 12 == 8 && op2 & 12 == 8 {
            let r = match (op1 & 3, op2 & 3) {
                (0, k) => {
                    if !self.is_m4 {
                        return Err(UNDEF);
                    }
                    let (a, b) = (i64::from(rm as i32), i64::from(rn as i32));
                    let b = if k & 1 != 0 {
                        let (v, q) = signed_sat(2 * b, 32);
                        self.q |= q;
                        i64::from(v as i32)
                    } else {
                        b
                    };
                    let (v, q) = signed_sat(if k & 2 != 0 { a - b } else { a + b }, 32);
                    self.q |= q;
                    v
                }
                (1, 0) => rm.swap_bytes(),
                (1, 1) => rev16(rm),
                (1, 2) => rm.reverse_bits(),
                (1, 3) => sign_extend(u32::from((rm as u16).swap_bytes()), 16),
                (2, 0) if self.is_m4 => {
                    let mut r = 0;
                    for k in 0..4 {
                        let src = if self.ge >> k & 1 != 0 { rn } else { rm };
                        r |= src & 0xff << (8 * k);
                    }
                    r
                }
                (3, 0) => rm.leading_zeros(),
                _ => return Err(UNDEF),
            };
            self.set(dest, r);
            return Ok(());
        }
        Err(UNDEF)
    }

    /// Parallel add and subtract (ARMv7E-M A5.3.13/14). `op` selects the
    /// operation (ADD16, ASX, SAX, SUB16, ADD8, SUB8), `kind` the form
    /// (S, Q, SH, U, UQ, UH).
    fn parallel(&mut self, op: u32, kind: u32, rn: u32, rm: u32) -> Result<u32, Fault> {
        let signed = kind & 4 == 0;
        let form = kind & 3;
        if form == 3 {
            return Err(UNDEF);
        }
        let (lanes, bits): (u32, u32) = match op {
            0 | 4 => (4, 8),
            1 | 2 | 5 | 6 => (2, 16),
            _ => return Err(UNDEF),
        };
        // Per lane: sign of the second operand (+1 add, -1 subtract) and
        // which lane of Rm it takes.
        let lane_op = |k: u32| -> (i64, u32) {
            match (op, k) {
                (0, _) => (1, k),
                (4, _) => (-1, k),
                (1, _) => (1, k),
                (5, _) => (-1, k),
                (2, 0) => (-1, 1),
                (2, _) => (1, 0),
                (6, 0) => (1, 1),
                (6, _) => (-1, 0),
                _ => (1, k),
            }
        };
        let get = |v: u32, k: u32| -> i64 {
            let raw = v >> (k * bits) & low_bits(bits);
            if signed {
                i64::from(sign_extend(raw, bits) as i32)
            } else {
                i64::from(raw)
            }
        };
        let mut out = 0u32;
        let mut ge = 0u32;
        for k in 0..lanes {
            let (sign, src) = lane_op(k);
            let sum = get(rn, k) + sign * get(rm, src);
            let v = match form {
                0 => {
                    let flag = if signed {
                        sum >= 0
                    } else if sign > 0 {
                        sum >= 1 << bits
                    } else {
                        sum >= 0
                    };
                    if flag {
                        let per = if bits == 8 { 1 } else { 3 };
                        ge |= per << (k * if bits == 8 { 1 } else { 2 });
                    }
                    sum as u32
                }
                1 => {
                    if signed {
                        signed_sat(sum, bits).0
                    } else {
                        unsigned_sat(sum, bits).0
                    }
                }
                _ => (sum >> 1) as u32,
            };
            out |= (v & low_bits(bits)) << (k * bits);
        }
        if form == 0 {
            self.ge = ge;
        }
        Ok(out)
    }

    fn t32_mul(&mut self, h1: u32, h2: u32) -> R {
        let op1 = h1 >> 4 & 7;
        let op2 = h2 >> 4 & 3;
        let acc_reg = h2 >> 12;
        let dest = h2 >> 8 & 15;
        let (rn, rm) = (self.reg(h1 & 15), self.reg(h2 & 15));
        let ra = if acc_reg == 15 { 0 } else { self.reg(acc_reg) };
        let half =
            |v: u32, top: bool| -> i64 { i64::from(if top { (v >> 16) as i16 } else { v as i16 }) };
        let acc_q = |cpu: &mut Self, p: i64| -> u32 {
            let result = p + if acc_reg == 15 {
                0
            } else {
                i64::from(ra as i32)
            };
            if result != i64::from(result as i32) {
                cpu.q = true;
            }
            result as u32
        };
        let result = match (op1, op2) {
            (0, 0) => {
                if acc_reg != 15 {
                    self.extra += 1;
                }
                rn.wrapping_mul(rm).wrapping_add(ra)
            }
            (0, 1) => {
                self.extra += 1;
                ra.wrapping_sub(rn.wrapping_mul(rm))
            }
            _ if !self.is_m4 => return Err(UNDEF),
            (1, _) => {
                let p = half(rn, op2 & 2 != 0) * half(rm, op2 & 1 != 0);
                acc_q(self, p)
            }
            (2, _) | (4, _) => {
                let m = if op2 & 1 != 0 {
                    rm.rotate_right(16)
                } else {
                    rm
                };
                let p1 = half(rn, false) * half(m, false);
                let p2 = half(rn, true) * half(m, true);
                acc_q(self, if op1 == 2 { p1 + p2 } else { p1 - p2 })
            }
            (3, _) => {
                let p = (i64::from(rn as i32) * half(rm, op2 & 1 != 0)) >> 16;
                acc_q(self, p)
            }
            (5, _) | (6, _) => {
                let p = i64::from(rn as i32) * i64::from(rm as i32);
                let base = i64::from(ra as i32) << 32;
                let mut result = if op1 == 5 {
                    base.wrapping_add(p)
                } else {
                    base.wrapping_sub(p)
                };
                if op2 & 1 != 0 {
                    result = result.wrapping_add(0x8000_0000);
                }
                (result >> 32) as u32
            }
            (7, 0) => {
                let sad: u32 = (0..4)
                    .map(|k| {
                        ((rn >> (8 * k) & 0xff) as i32 - (rm >> (8 * k) & 0xff) as i32)
                            .unsigned_abs()
                    })
                    .sum();
                sad.wrapping_add(ra)
            }
            _ => return Err(UNDEF),
        };
        self.set(dest, result);
        Ok(())
    }

    fn t32_long_mul(&mut self, h1: u32, h2: u32) -> R {
        let op1 = h1 >> 4 & 7;
        let op2 = h2 >> 4 & 15;
        let low_reg = h2 >> 12;
        let high_reg = h2 >> 8 & 15;
        let (rn, rm) = (self.reg(h1 & 15), self.reg(h2 & 15));
        let acc = u64::from(self.reg(high_reg)) << 32 | u64::from(self.reg(low_reg));
        let result: u64 = match (op1, op2) {
            (1, 15) | (3, 15) => {
                // SDIV / UDIV: the destination is RdHi's field.
                let q = if rm == 0 {
                    if self.scs.ccr & 0x10 != 0 {
                        return Err(Fault::Usage(DIVBYZERO));
                    }
                    0
                } else if op1 == 1 {
                    (rn as i32).wrapping_div(rm as i32) as u32
                } else {
                    rn / rm
                };
                self.set(high_reg, q);
                self.extra += 1 + (32 - q.leading_zeros()) / 4;
                return Ok(());
            }
            (0, 0) => (i64::from(rn as i32) * i64::from(rm as i32)) as u64,
            (2, 0) => u64::from(rn) * u64::from(rm),
            (4, 0) => acc.wrapping_add((i64::from(rn as i32) * i64::from(rm as i32)) as u64),
            (6, 0) => acc.wrapping_add(u64::from(rn) * u64::from(rm)),
            _ if !self.is_m4 => return Err(UNDEF),
            (4, 8..=11) => {
                let a = i64::from(if op2 & 2 != 0 {
                    (rn >> 16) as i16
                } else {
                    rn as i16
                });
                let b = i64::from(if op2 & 1 != 0 {
                    (rm >> 16) as i16
                } else {
                    rm as i16
                });
                acc.wrapping_add((a * b) as u64)
            }
            (4, 12 | 13) | (5, 12 | 13) => {
                let m = if op2 & 1 != 0 {
                    rm.rotate_right(16)
                } else {
                    rm
                };
                let p1 = i64::from(rn as i16) * i64::from(m as i16);
                let p2 = i64::from((rn >> 16) as i16) * i64::from((m >> 16) as i16);
                let p = if op1 == 4 { p1 + p2 } else { p1 - p2 };
                acc.wrapping_add(p as u64)
            }
            (6, 6) => {
                u64::from(rn) * u64::from(rm)
                    + u64::from(self.reg(low_reg))
                    + u64::from(self.reg(high_reg))
            }
            _ => return Err(UNDEF),
        };
        self.set(low_reg, result as u32);
        self.set(high_reg, (result >> 32) as u32);
        self.extra += 3;
        Ok(())
    }
}

fn rev16(v: u32) -> u32 {
    (v & 0xff00_ff00) >> 8 | (v & 0x00ff_00ff) << 8
}

fn low_bits(bits: u32) -> u32 {
    if bits >= 32 {
        u32::MAX
    } else {
        (1 << bits) - 1
    }
}
