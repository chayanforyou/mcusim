//! Instruction decode and execute (Xtensa ISA Reference Manual, chapter 7
//! opcode maps): the core ISA with the code density, loop, 32-bit
//! multiply, 16-bit multiply, MIN/MAX, NSA, SEXT, CLAMPS, conditional
//! move and S32C1I options; with the configuration's options, windowed
//! registers (`window.rs`), MULUH / MULSH, 32-bit divide, booleans, the
//! FPU (`fpu.rs`) and MAC16 (`mac16.rs`). Options a configuration lacks
//! decode as illegal.

use crate::bus::Bus;
use crate::cpu::{Cause, Cpu, Exc, Halt, PS_EXCM, PS_INTLEVEL};

const B4CONST: [u32; 16] = [
    0xffff_ffff,
    1,
    2,
    3,
    4,
    5,
    6,
    7,
    8,
    10,
    12,
    16,
    32,
    64,
    128,
    256,
];
const B4CONSTU: [u32; 16] = [
    32768, 65536, 2, 3, 4, 5, 6, 7, 8, 10, 12, 16, 32, 64, 128, 256,
];

const ILL: Exc = Exc(Cause::IllegalInstruction, 0);

fn sign_extend(v: u32, bits: u32) -> u32 {
    let s = 32 - bits;
    (((v << s) as i32) >> s) as u32
}

impl Cpu {
    pub(crate) fn load(&self, bus: &mut dyn Bus, addr: u32, size: u32) -> Result<u32, Exc> {
        if addr % size != 0 && self.cfg.unaligned {
            // Little-endian, a byte at a time.
            return (0..size).rev().try_fold(0, |v, k| {
                Ok(v << 8 | self.load(bus, addr.wrapping_add(k), 1)?)
            });
        }
        self.load_aligned(bus, addr, size)
    }

    /// A load that must be aligned (L32AI, S32C1I, and every load without
    /// the hardware alignment option).
    pub(crate) fn load_aligned(&self, bus: &mut dyn Bus, addr: u32, size: u32) -> Result<u32, Exc> {
        if addr % size != 0 {
            return Err(Exc(Cause::LoadStoreAlignment, addr));
        }
        bus.read(addr, size).ok_or(Exc(Cause::LoadStoreError, addr))
    }

    pub(crate) fn store(&self, bus: &mut dyn Bus, addr: u32, size: u32, v: u32) -> Result<(), Exc> {
        if addr % size != 0 && self.cfg.unaligned {
            return (0..size)
                .try_for_each(|k| self.store(bus, addr.wrapping_add(k), 1, v >> (8 * k) & 0xff));
        }
        self.store_aligned(bus, addr, size, v)
    }

    /// A store that must be aligned (S32RI, S32C1I, …).
    pub(crate) fn store_aligned(
        &self,
        bus: &mut dyn Bus,
        addr: u32,
        size: u32,
        v: u32,
    ) -> Result<(), Exc> {
        if addr % size != 0 {
            return Err(Exc(Cause::LoadStoreAlignment, addr));
        }
        bus.write(addr, size, v)
            .ok_or(Exc(Cause::LoadStoreError, addr))
    }

    /// Execute the instruction at PC. On an exception PC is unchanged.
    pub(crate) fn execute(&mut self, bus: &mut dyn Bus) -> Result<(), Exc> {
        let pc = self.pc;
        let lx6 = self.cfg.lx6;
        let (word, n) = bus.fetch_insn(pc);
        let op0 = word & 15;
        // 2 bytes for the narrow (code density) instructions, else 3.
        let len = if n >= 1 && (8..14).contains(&op0) {
            2
        } else {
            3
        };
        if n < len {
            return Err(Exc(Cause::InstructionFetchError, pc.wrapping_add(n)));
        }
        let insn = word & ((1 << (8 * len)) - 1);
        let next = pc.wrapping_add(len);
        let t = (insn >> 4 & 15) as usize;
        let s = (insn >> 8 & 15) as usize;
        let r = (insn >> 12 & 15) as usize;
        if self.cfg.windowed {
            if let Some(v) = self.overflow_for(Self::highest_reg(op0, insn, r, s, t)) {
                self.pc = v;
                return Ok(());
            }
        }
        // Target of PC-relative branches.
        let rel = |imm: u32, bits: u32| pc.wrapping_add(4).wrapping_add(sign_extend(imm, bits));
        let mut npc = next;
        let mut jumped = false;
        let mut branch = |cond: bool, target: u32, npc: &mut u32, extra: &mut u32| {
            if cond {
                *npc = target;
                *extra = 2;
                jumped = true;
            }
        };
        let mut extra = 0;
        match op0 {
            0 => self.qrst(bus, insn, &mut npc, &mut jumped)?,
            1 => {
                // L32R
                let imm = 0xffff_0000 | insn >> 8;
                let addr = if self.litbase & 1 != 0 {
                    (self.litbase & !0xfff).wrapping_add(imm << 2)
                } else {
                    (pc.wrapping_add(3) & !3).wrapping_add(imm << 2)
                };
                self.a[t] = self.load(bus, addr, 4)?;
            }
            2 => {
                let imm8 = insn >> 16;
                let base = self.a[s];
                match r {
                    0 => self.a[t] = self.load(bus, base.wrapping_add(imm8), 1)?,
                    1 => self.a[t] = self.load(bus, base.wrapping_add(imm8 << 1), 2)?,
                    2 => self.a[t] = self.load(bus, base.wrapping_add(imm8 << 2), 4)?,
                    4 => self.store(bus, base.wrapping_add(imm8), 1, self.a[t] & 0xff)?,
                    5 => self.store(bus, base.wrapping_add(imm8 << 1), 2, self.a[t] & 0xffff)?,
                    6 => self.store(bus, base.wrapping_add(imm8 << 2), 4, self.a[t])?,
                    7 => {} // CACHE: no caches modelled.
                    9 => {
                        self.a[t] =
                            sign_extend(self.load(bus, base.wrapping_add(imm8 << 1), 2)?, 16)
                    }
                    10 => self.a[t] = sign_extend((s as u32) << 8 | imm8, 12),
                    11 => self.a[t] = self.load_aligned(bus, base.wrapping_add(imm8 << 2), 4)?,
                    12 => self.a[t] = base.wrapping_add(sign_extend(imm8, 8)),
                    13 => self.a[t] = base.wrapping_add(sign_extend(imm8, 8) << 8),
                    14 => {
                        // S32C1I
                        let addr = base.wrapping_add(imm8 << 2);
                        let old = self.load_aligned(bus, addr, 4)?;
                        if old == self.scompare1 {
                            self.store_aligned(bus, addr, 4, self.a[t])?;
                        }
                        self.a[t] = old;
                    }
                    15 => self.store_aligned(bus, base.wrapping_add(imm8 << 2), 4, self.a[t])?,
                    _ => return Err(ILL),
                }
            }
            3 if lx6 => {
                // LSI, SSI, LSIP, SSIP
                if r & 3 != 0 {
                    return Err(ILL);
                }
                self.fp_mem(bus, r & 4 != 0, r & 8 != 0, t, s, (insn >> 16) << 2)?;
            }
            4 if lx6 => self.mac16(bus, insn)?,
            5 => {
                // CALL0, CALL4/8/12
                let n = (t & 3) as u32;
                if n == 0 {
                    self.a[0] = next;
                } else if self.cfg.windowed {
                    self.call_windowed(n, next);
                } else {
                    return Err(ILL);
                }
                npc = (pc & !3)
                    .wrapping_add(sign_extend(insn >> 6, 18) << 2)
                    .wrapping_add(4);
                extra = 2;
                jumped = true;
            }
            6 => {
                let n = t & 3;
                let m = t >> 2;
                let a = self.a[s];
                match n {
                    0 => {
                        npc = rel(insn >> 6, 18);
                        extra = 2;
                        jumped = true;
                    }
                    1 => {
                        let c = match m {
                            0 => a == 0,
                            1 => a != 0,
                            2 => (a as i32) < 0,
                            _ => (a as i32) >= 0,
                        };
                        branch(c, rel(insn >> 12, 12), &mut npc, &mut extra);
                    }
                    2 => {
                        let b = B4CONST[r];
                        let c = match m {
                            0 => a == b,
                            1 => a != b,
                            2 => (a as i32) < b as i32,
                            _ => (a as i32) >= b as i32,
                        };
                        branch(c, rel(insn >> 16, 8), &mut npc, &mut extra);
                    }
                    _ => match m {
                        0 if self.cfg.windowed => {
                            // ENTRY
                            if let Some(v) = self.entry(s, (insn >> 12) << 3) {
                                npc = v;
                                jumped = true;
                            }
                        }
                        1 if r < 2 && lx6 => {
                            // BF, BT
                            let c = self.boolean(s) == (r == 1);
                            branch(c, rel(insn >> 16, 8), &mut npc, &mut extra);
                        }
                        1 if (8..=10).contains(&r) => {
                            // LOOP, LOOPNEZ, LOOPGTZ
                            let end = pc.wrapping_add(4).wrapping_add(insn >> 16);
                            let skip = match r {
                                9 => a == 0,
                                10 => (a as i32) <= 0,
                                _ => false,
                            };
                            self.lbeg = next;
                            self.lend = end;
                            self.lcount = a.wrapping_sub(1);
                            if skip {
                                npc = end;
                                jumped = true;
                            }
                        }
                        2 => branch(a < B4CONSTU[r], rel(insn >> 16, 8), &mut npc, &mut extra),
                        3 => branch(a >= B4CONSTU[r], rel(insn >> 16, 8), &mut npc, &mut extra),
                        _ => return Err(ILL),
                    },
                }
            }
            7 => {
                let (a, b) = (self.a[s], self.a[t]);
                let bit = ((r as u32 & 1) << 4) | t as u32;
                let c = match r {
                    0 => a & b == 0,
                    1 => a == b,
                    2 => (a as i32) < b as i32,
                    3 => a < b,
                    4 => !a & b == 0,
                    5 => a >> (b & 31) & 1 == 0,
                    6 | 7 => a >> bit & 1 == 0,
                    8 => a & b != 0,
                    9 => a != b,
                    10 => (a as i32) >= b as i32,
                    11 => a >= b,
                    12 => !a & b != 0,
                    13 => a >> (b & 31) & 1 != 0,
                    _ => a >> bit & 1 != 0,
                };
                branch(c, rel(insn >> 16, 8), &mut npc, &mut extra);
            }
            8 => self.a[t] = self.load(bus, self.a[s].wrapping_add((r as u32) << 2), 4)?,
            9 => self.store(bus, self.a[s].wrapping_add((r as u32) << 2), 4, self.a[t])?,
            10 => self.a[r] = self.a[s].wrapping_add(self.a[t]),
            11 => self.a[r] = self.a[s].wrapping_add(if t == 0 { u32::MAX } else { t as u32 }),
            12 => {
                if t & 8 == 0 {
                    // MOVI.N: -32..95
                    let imm = ((t as u32 & 7) << 4) | r as u32;
                    self.a[s] = if imm >= 96 {
                        imm.wrapping_sub(128)
                    } else {
                        imm
                    };
                } else {
                    let target = pc
                        .wrapping_add(4)
                        .wrapping_add(((t as u32 & 3) << 4) | r as u32);
                    let zero = self.a[s] == 0;
                    branch(zero == (t & 4 == 0), target, &mut npc, &mut extra);
                }
            }
            13 => match (r, t) {
                (0, _) => self.a[t] = self.a[s],
                (15, 0) => {
                    npc = self.a[0];
                    extra = 2;
                    jumped = true;
                }
                (15, 1) if self.cfg.windowed => {
                    npc = self.retw()?;
                    extra = 2;
                    jumped = true;
                }
                (15, 2) => {
                    self.halt = Some(Halt::Breakpoint(pc));
                    return Ok(());
                }
                (15, 3) => {}
                _ => return Err(ILL),
            },
            _ => return Err(ILL),
        }
        self.extra += extra;
        // Zero-overhead loop: the end of the body goes back to its start.
        if !jumped && npc == self.lend && self.lcount != 0 && self.ps & PS_EXCM == 0 {
            self.lcount -= 1;
            npc = self.lbeg;
        }
        self.pc = npc;
        Ok(())
    }

    /// Opcode 0: register-register operations and system instructions.
    fn qrst(
        &mut self,
        bus: &mut dyn Bus,
        insn: u32,
        npc: &mut u32,
        jumped: &mut bool,
    ) -> Result<(), Exc> {
        let pc = self.pc;
        let t = (insn >> 4 & 15) as usize;
        let s = (insn >> 8 & 15) as usize;
        let r = (insn >> 12 & 15) as usize;
        let op1 = insn >> 16 & 15;
        let op2 = insn >> 20 & 15;
        let (a, b) = (self.a[s], self.a[t]);
        let (lx6, windowed) = (self.cfg.lx6, self.cfg.windowed);
        let mut jump = |cpu: &mut Self, to: u32| {
            *npc = to;
            *jumped = true;
            cpu.extra += 2;
        };
        match op1 {
            0 => match op2 {
                0 => match r {
                    0 => {
                        let (m, n) = (t >> 2, t & 3);
                        match (m, n) {
                            (2, 0) => jump(self, self.a[0]),
                            (2, 1) if windowed => {
                                let to = self.retw()?;
                                jump(self, to);
                            }
                            (2, 2) => jump(self, a),
                            (3, 0) => {
                                self.a[0] = pc.wrapping_add(3);
                                jump(self, a);
                            }
                            (3, n) if windowed => {
                                self.call_windowed(n as u32, pc.wrapping_add(3));
                                jump(self, a);
                            }
                            _ => return Err(ILL),
                        }
                    }
                    1 if windowed => self.movsp(t, s)?,
                    2 => {} // ISYNC, RSYNC, ESYNC, DSYNC, EXCW, MEMW, EXTW, NOP
                    3 => match (t, s) {
                        (0, 0) => {
                            // RFE
                            self.ps &= !PS_EXCM;
                            jump(self, self.epc[1]);
                        }
                        (0, 2) => {
                            // RFDE
                            jump(self, self.depc);
                        }
                        (0, 4 | 5) if windowed => {
                            // RFWO, RFWU
                            let to = self.rfw(s == 5);
                            jump(self, to);
                        }
                        (1, l @ 2..=7) => {
                            self.ps = self.eps[l];
                            jump(self, self.epc[l]);
                        }
                        _ => return Err(ILL),
                    },
                    4 => {
                        self.halt = Some(Halt::Breakpoint(pc));
                    }
                    5 => return Err(Exc(Cause::Syscall, 0)),
                    6 => {
                        // RSIL
                        let old = self.ps;
                        self.ps = old & !PS_INTLEVEL | s as u32;
                        self.a[t] = old;
                    }
                    7 => {
                        // WAITI
                        self.ps = self.ps & !PS_INTLEVEL | s as u32;
                        self.waiting = true;
                    }
                    8..=11 if lx6 => self.bool_reduce(r, s, t),
                    _ => return Err(ILL),
                },
                1 => self.a[r] = a & b,
                2 => self.a[r] = a | b,
                3 => self.a[r] = a ^ b,
                4 => match r {
                    0 => self.sar = a & 31,
                    1 => self.sar = 32 - (a & 31),
                    2 => self.sar = (a & 3) * 8,
                    3 => self.sar = 32 - (a & 3) * 8,
                    4 => self.sar = s as u32 | (t as u32 & 1) << 4,
                    6 | 7 => {} // RER / WER: no external registers.
                    8 if windowed => self.rotate(self.wb.wrapping_add(sign_extend(t as u32, 4))),
                    14 => {
                        let v = if (a as i32) < 0 { !a } else { a };
                        self.a[t] = if v == 0 { 31 } else { v.leading_zeros() - 1 };
                    }
                    15 => self.a[t] = a.leading_zeros(),
                    _ => return Err(ILL),
                },
                5 if lx6 => self.region(r, s, t),
                6 => match s {
                    0 => self.a[r] = b.wrapping_neg(),
                    1 => self.a[r] = (b as i32).unsigned_abs(),
                    _ => return Err(ILL),
                },
                8 => self.a[r] = a.wrapping_add(b),
                9 => self.a[r] = (a << 1).wrapping_add(b),
                10 => self.a[r] = (a << 2).wrapping_add(b),
                11 => self.a[r] = (a << 3).wrapping_add(b),
                12 => self.a[r] = a.wrapping_sub(b),
                13 => self.a[r] = (a << 1).wrapping_sub(b),
                14 => self.a[r] = (a << 2).wrapping_sub(b),
                15 => self.a[r] = (a << 3).wrapping_sub(b),
                _ => return Err(ILL),
            },
            1 => match op2 {
                0 | 1 => {
                    let f = (op2 & 1) << 4 | t as u32;
                    self.a[r] = a << ((32 - f) & 31);
                }
                2 | 3 => self.a[r] = ((b as i32) >> ((op2 & 1) << 4 | s as u32)) as u32,
                4 => self.a[r] = b >> s,
                6 => {
                    let sr = (r as u32) << 4 | s as u32;
                    let old = self.rsr(sr, bus);
                    self.wsr(sr, b);
                    self.a[t] = old;
                }
                8 => self.a[r] = ((u64::from(a) << 32 | u64::from(b)) >> self.sar) as u32,
                9 => self.a[r] = (u64::from(b) >> self.sar) as u32,
                10 => self.a[r] = ((u64::from(a) << 32) >> self.sar) as u32,
                11 => self.a[r] = ((i64::from(b as i32)) >> self.sar) as u32,
                12 => self.a[r] = (a & 0xffff) * (b & 0xffff),
                13 => self.a[r] = (i32::from(a as i16) * i32::from(b as i16)) as u32,
                _ => return Err(ILL),
            },
            2 => match op2 {
                0..=4 if lx6 => self.bool_op(op2, r, s, t),
                8 => self.a[r] = a.wrapping_mul(b),
                10 if lx6 => self.a[r] = ((u64::from(a) * u64::from(b)) >> 32) as u32,
                11 if lx6 => self.a[r] = ((i64::from(a as i32) * i64::from(b as i32)) >> 32) as u32,
                12..=15 if lx6 => {
                    if b == 0 {
                        return Err(Exc(Cause::IntegerDivideByZero, 0));
                    }
                    let (sa, sb) = (a as i32, b as i32);
                    self.a[r] = match op2 {
                        12 => a / b,
                        13 => sa.wrapping_div(sb) as u32,
                        14 => a % b,
                        _ => sa.wrapping_rem(sb) as u32,
                    };
                }
                _ => return Err(ILL),
            },
            3 => match op2 {
                0 => self.a[t] = self.rsr((r as u32) << 4 | s as u32, bus),
                1 => self.wsr((r as u32) << 4 | s as u32, b),
                2 => self.a[r] = sign_extend(a, t as u32 + 8),
                3 => {
                    let hi = (1i64 << (t + 7)) - 1;
                    self.a[r] = i64::from(a as i32).clamp(-hi - 1, hi) as u32;
                }
                4 => self.a[r] = (a as i32).min(b as i32) as u32,
                5 => self.a[r] = (a as i32).max(b as i32) as u32,
                6 => self.a[r] = a.min(b),
                7 => self.a[r] = a.max(b),
                8 if b == 0 => self.a[r] = a,
                9 if b != 0 => self.a[r] = a,
                10 if (b as i32) < 0 => self.a[r] = a,
                11 if (b as i32) >= 0 => self.a[r] = a,
                8..=11 => {}
                12 if lx6 && !self.boolean(t) => self.a[r] = a,
                13 if lx6 && self.boolean(t) => self.a[r] = a,
                12 | 13 if lx6 => {}
                // RUR / WUR: THREADPTR (231), FCR (232), FSR (233).
                14 => self.a[r] = self.ur[(s << 4 | t) & 255],
                15 => self.ur[(r << 4 | s) & 255] = b,
                _ => return Err(ILL),
            },
            4 | 5 => {
                let shift = (op1 & 1) << 4 | s as u32;
                let bits = op2 + 1;
                self.a[r] = (b >> shift) & ((1u64 << bits) - 1) as u32;
            }
            8 if lx6 && op2 & 10 == 0 => {
                // LSX, LSXP, SSX, SSXP
                self.fp_mem(bus, op2 & 4 != 0, op2 & 1 != 0, r, s, b)?;
            }
            9 if windowed && op2 & 11 == 0 => self.l32e_s32e(bus, op2 == 4, r, s, t)?,
            10 if lx6 => self.fp0(op2, r, s, t)?,
            11 if lx6 => self.fp1(op2, r, s, t)?,
            _ => return Err(ILL),
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Mem(Vec<u8>);
    impl Bus for Mem {
        fn read(&mut self, addr: u32, size: u32) -> Option<u32> {
            let o = addr as usize;
            let b = self.0.get(o..o + size as usize)?;
            Some(b.iter().rev().fold(0, |v, x| v << 8 | u32::from(*x)))
        }
        fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()> {
            let o = addr as usize;
            for (k, x) in self.0.get_mut(o..o + size as usize)?.iter_mut().enumerate() {
                *x = (value >> (8 * k)) as u8;
            }
            Some(())
        }
        fn fetch(&mut self, addr: u32) -> Option<u8> {
            self.0.get(addr as usize).copied()
        }
        fn irq_lines(&self) -> u32 {
            0
        }
    }

    /// Run bytes from address 0 until BREAK.N.
    fn run(code: &[u8], setup: impl FnOnce(&mut Cpu)) -> Cpu {
        let mut m = Mem(vec![0; 256]);
        m.0[..code.len()].copy_from_slice(code);
        let mut c = Cpu::new(0, 0x80);
        c.ps = 0;
        setup(&mut c);
        for _ in 0..100 {
            if c.halted().is_some() {
                break;
            }
            c.step(&mut m, u64::MAX);
        }
        c
    }

    #[test]
    fn gcc_arithmetic() {
        // `mul` as xtensa-lx106-elf-gcc -Os compiles it (MULL, SRLI, ADD.N,
        // SLLI, SUB), with BREAK.N in place of RET.N; a2 = 7, a3 = 5.
        let code = [
            0x30, 0x42, 0x82, 0x20, 0x23, 0x41, 0x2a, 0x24, 0xe0, 0x33, 0x11, 0x30, 0x22, 0xc0,
            0x2d, 0xf0,
        ];
        let c = run(&code, |c| {
            c.a[2] = 7;
            c.a[3] = 5;
        });
        // 35 + 0 - 20; stopped at BREAK.N.
        assert_eq!(c.a[2], 15);
        assert_eq!(c.halted(), Some(&Halt::Breakpoint(14)));
    }

    #[test]
    fn loop_and_branches() {
        // movi.n a2, 0; movi.n a3, 5; loop a3, end (+1); addi.n a2, a2, 3;
        // end: break.n
        let code = [
            0x0c, 0x02, 0x0c, 0x53, 0x76, 0x83, 0x01, 0x3b, 0x22, 0x2d, 0xf0,
        ];
        let c = run(&code, |_| {});
        assert_eq!(c.a[2], 15);
    }

    #[test]
    fn unaligned_access_by_configuration() {
        let mut m = Mem(vec![0; 16]);
        let esp32 = Cpu::with_config(&crate::ESP32, 0, 0);
        esp32.store(&mut m, 5, 4, 0x1122_3344).unwrap();
        assert_eq!(m.0[5..9], [0x44, 0x33, 0x22, 0x11]);
        assert_eq!(esp32.load(&mut m, 6, 2).ok(), Some(0x2233));
        // S32C1I and friends still need alignment; the LX106 always does.
        assert!(esp32.load_aligned(&mut m, 5, 4).is_err());
        assert!(Cpu::new(0, 0).load(&mut m, 5, 4).is_err());
    }
}
