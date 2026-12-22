//! The STM8 core: registers, addressing modes and every instruction, after
//! the STM8 CPU programming manual PM0044 Rev 3.
//!
//! An instruction takes the cycles of its table there. The manual adds that
//! some instruction sequences stall the pipeline for longer; that is not
//! modelled. DIV and DIVW take "2 to 17" cycles; assumed: 2 and one for each
//! significant bit of the dividend, up to 17.

/// Condition code bits.
pub(crate) mod cc {
    pub const C: u8 = 1;
    pub const Z: u8 = 1 << 1;
    pub const N: u8 = 1 << 2;
    pub const I0: u8 = 1 << 3;
    pub const H: u8 = 1 << 4;
    pub const I1: u8 = 1 << 5;
    pub const V: u8 = 1 << 7;
}
use cc::{C, H, I0, I1, N, V, Z};

/// Interrupts masked: level 3.
pub(crate) const MASKED: u8 = I1 | I0;
/// Address of the reset vector; TRAP and the interrupts follow.
const VECTORS: u32 = 0x8000;

/// What the core reads and writes.
pub trait Bus {
    /// The byte at `a`, with the side effects of a register read.
    fn read(&mut self, a: u32) -> u8;
    /// Store `v` at `a`.
    fn write(&mut self, a: u32, v: u8);
    /// A byte of program.
    fn fetch(&mut self, a: u32) -> u8 {
        self.read(a)
    }
}

/// What the core does after an instruction.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum State {
    #[default]
    /// Runs its program.
    Run,
    /// WFI: the CPU clock is off until an interrupt.
    Wait,
    /// HALT: every clock is off until an external interrupt.
    Halt,
}

/// Registers of the core.
#[derive(Clone, Debug)]
pub struct Cpu {
    /// Accumulator.
    pub a: u8,
    /// Index registers.
    pub x: u16,
    /// Index register Y.
    pub y: u16,
    /// Stack pointer.
    pub sp: u16,
    /// Program counter (24 bits).
    pub pc: u32,
    /// Condition codes.
    pub cc: u8,
    /// Running, waiting or halted.
    pub state: State,
    /// Address and first byte of an instruction that does not exist.
    pub illegal: Option<(u32, u8)>,
}

/// Where an operand is.
#[derive(Clone, Copy)]
enum Place {
    Imm(u16),
    Mem(u32),
}

impl Default for Cpu {
    fn default() -> Self {
        Self {
            a: 0,
            x: 0,
            y: 0,
            sp: 0x03ff,
            pc: VECTORS,
            cc: MASKED,
            state: State::Run,
            illegal: None,
        }
    }
}

impl Cpu {
    fn flag(&self, f: u8) -> bool {
        self.cc & f != 0
    }

    fn set(&mut self, f: u8, on: bool) {
        if on {
            self.cc |= f;
        } else {
            self.cc &= !f;
        }
    }

    fn set_nz8(&mut self, v: u8) -> u8 {
        self.set(N, v & 0x80 != 0);
        self.set(Z, v == 0);
        v
    }

    fn set_nz16(&mut self, v: u16) -> u16 {
        self.set(N, v & 0x8000 != 0);
        self.set(Z, v == 0);
        v
    }

    // ---- memory ------------------------------------------------------------

    fn next(&mut self, bus: &mut impl Bus) -> u8 {
        let v = bus.fetch(self.pc);
        self.pc = (self.pc + 1) & 0xff_ffff;
        v
    }

    fn next16(&mut self, bus: &mut impl Bus) -> u16 {
        u16::from_be_bytes([self.next(bus), self.next(bus)])
    }

    fn next24(&mut self, bus: &mut impl Bus) -> u32 {
        u32::from(self.next(bus)) << 16 | u32::from(self.next16(bus))
    }

    fn push(&mut self, bus: &mut impl Bus, v: u8) {
        bus.write(self.sp.into(), v);
        self.sp = self.sp.wrapping_sub(1);
    }

    fn push16(&mut self, bus: &mut impl Bus, v: u16) {
        let [h, l] = v.to_be_bytes();
        self.push(bus, l);
        self.push(bus, h);
    }

    fn pop(&mut self, bus: &mut impl Bus) -> u8 {
        self.sp = self.sp.wrapping_add(1);
        bus.read(self.sp.into())
    }

    fn pop16(&mut self, bus: &mut impl Bus) -> u16 {
        u16::from_be_bytes([self.pop(bus), self.pop(bus)])
    }

    /// Address `off` bytes from the stack pointer.
    fn on_stack(&mut self, bus: &mut impl Bus) -> u32 {
        u32::from(self.sp) + u32::from(self.next(bus))
    }

    /// The index register that prefix byte `pre` picks.
    fn index(&self, pre: u8) -> u32 {
        (if matches!(pre, 0x90 | 0x91) {
            self.y
        } else {
            self.x
        })
        .into()
    }

    /// The pointer of an indirect mode: at a long address after 72h, else a
    /// short one.
    fn pointer(&mut self, bus: &mut impl Bus, pre: u8) -> u32 {
        let at = if pre == 0x72 {
            self.next16(bus)
        } else {
            self.next(bus).into()
        };
        read16(bus, at.into()).into()
    }

    /// Operand of an instruction of rows Ax to Fx: `row` is its high digit,
    /// `word` whether an immediate has 16 bits.
    fn operand(&mut self, bus: &mut impl Bus, pre: u8, row: u8, word: bool) -> Option<Place> {
        let indirect = matches!(pre, 0x91 | 0x92 | 0x72);
        Some(Place::Mem(match row {
            0xa if !indirect && word => return Some(Place::Imm(self.next16(bus))),
            0xa if !indirect => return Some(Place::Imm(self.next(bus).into())),
            0xb if !indirect => self.next(bus).into(),
            0xc if !indirect => self.next16(bus).into(),
            0xd if !indirect => u32::from(self.next16(bus)) + self.index(pre),
            0xe if !indirect => u32::from(self.next(bus)) + self.index(pre),
            0xf if !indirect => self.index(pre),
            0xc => self.pointer(bus, pre),
            0xd => self.pointer(bus, pre) + self.index(pre),
            _ => return None,
        }))
    }

    // ---- arithmetic --------------------------------------------------------

    fn add8(&mut self, m: u8, carry: bool) {
        let (a, c) = (self.a, u8::from(carry));
        let sum = u16::from(a) + u16::from(m) + u16::from(c);
        let r = sum as u8;
        self.set(C, sum > 0xff);
        self.set(H, (a & 15) + (m & 15) + c > 15);
        self.set(V, !(a ^ m) & (a ^ r) & 0x80 != 0);
        self.a = self.set_nz8(r);
    }

    /// `a - m - borrow`, setting V, N, Z and C.
    fn sub8(&mut self, m: u8, borrow: bool) -> u8 {
        let a = self.a;
        let diff = i16::from(a) - i16::from(m) - i16::from(borrow);
        let r = diff as u8;
        self.set(C, diff < 0);
        self.set(V, (a ^ m) & (a ^ r) & 0x80 != 0);
        self.set_nz8(r)
    }

    fn add16(&mut self, a: u16, m: u16) -> u16 {
        let (r, carry) = a.overflowing_add(m);
        self.set(C, carry);
        self.set(H, (a & 0xff) + (m & 0xff) > 0xff);
        self.set(V, !(a ^ m) & (a ^ r) & 0x8000 != 0);
        self.set_nz16(r)
    }

    /// `a - m`, setting V, N, Z and C.
    fn sub16(&mut self, a: u16, m: u16) -> u16 {
        let (r, borrow) = a.overflowing_sub(m);
        self.set(C, borrow);
        self.set(V, (a ^ m) & (a ^ r) & 0x8000 != 0);
        self.set_nz16(r)
    }

    /// Operation `op` (the low digit of its code) on a byte or, with `bits`
    /// 16, an index register: the result, or `None` for a code without one.
    fn unary(&mut self, op: u8, v: u16, bits: u32) -> Option<u16> {
        let top = 1u16 << (bits - 1);
        let mask = top | (top - 1);
        let carry = u16::from(self.flag(C));
        let r = match op {
            0x0 => {
                self.set(V, v == top);
                self.set(C, v != 0);
                v.wrapping_neg()
            }
            0x3 => {
                self.set(C, true);
                !v
            }
            0x4 | 0x6 | 0x7 => {
                self.set(C, v & 1 != 0);
                let high = match op {
                    0x4 => 0,
                    0x6 => carry << (bits - 1),
                    _ => v & top,
                };
                v >> 1 | high
            }
            0x8 | 0x9 => {
                self.set(C, v & top != 0);
                v << 1 | if op == 0x9 { carry } else { 0 }
            }
            0xa => {
                self.set(V, v == top);
                v.wrapping_sub(1)
            }
            0xc => {
                self.set(V, v == top - 1);
                v.wrapping_add(1)
            }
            0xd => v,
            0xe => v >> (bits / 2) | v << (bits / 2),
            0xf => 0,
            _ => return None,
        } & mask;
        self.set(N, r & top != 0);
        self.set(Z, r == 0);
        Some(r)
    }

    /// Condition `op` (the low digit of its code) of a relative jump.
    fn condition(&self, op: u8) -> bool {
        let less = self.flag(N) != self.flag(V);
        let c = match op >> 1 {
            0 => true,
            1 => !(self.flag(C) || self.flag(Z)),
            2 => !self.flag(C),
            3 => !self.flag(Z),
            4 => !self.flag(V),
            5 => !self.flag(N),
            6 => !(self.flag(Z) || less),
            _ => !less,
        };
        c != (op & 1 != 0)
    }

    fn jump_relative(&mut self, offset: u8) {
        let to = (self.pc as u16).wrapping_add_signed((offset as i8).into());
        self.pc = self.pc & 0xff_0000 | u32::from(to);
    }

    fn jump16(&mut self, to: u32) {
        self.pc = self.pc & 0xff_0000 | to & 0xffff;
    }

    // ---- interrupts --------------------------------------------------------

    /// Save every register and go to vector `n` (1: TRAP, 2: interrupt 0)
    /// at interrupt level `level` (the I bits); returns the cycles.
    pub fn enter(&mut self, bus: &mut impl Bus, n: u32, level: u8) -> u32 {
        // WFI and HALT have saved the registers beforehand: assumed to
        // leave one cycle.
        let cycles = if self.state == State::Run { 9 } else { 1 };
        self.state = State::Run;
        self.push16(bus, self.pc as u16);
        self.push(bus, (self.pc >> 16) as u8);
        self.push16(bus, self.y);
        self.push16(bus, self.x);
        self.push(bus, self.a);
        self.push(bus, self.cc);
        self.cc = self.cc & !MASKED | level;
        self.pc = VECTORS + 4 * n;
        cycles
    }

    // ---- instructions ------------------------------------------------------

    /// Execute one instruction; returns its cycles.
    pub fn step(&mut self, bus: &mut impl Bus) -> u32 {
        let at = self.pc;
        let first = self.next(bus);
        let (pre, op) = match first {
            0x72 | 0x90..=0x92 => (first, self.next(bus)),
            _ => (0, first),
        };
        let done = match op >> 4 {
            0x0 | 0x1 if pre == 0x72 => Some(self.bit(bus, op)),
            0x1 if pre == 0x90 => Some(self.bit_from_carry(bus, op)),
            0x1 if pre == 0 => self.on_stack_group(bus, op),
            0x2 => self.relative(bus, pre, op),
            0x0 | 0x3..=0x7 => self.low_group(bus, pre, op),
            0x8 | 0x9 => self.inherent(bus, pre, op),
            _ => self.high_group(bus, pre, op),
        };
        done.unwrap_or_else(|| {
            self.illegal = Some((at, op));
            1
        })
    }

    /// BTJT, BTJF (72 0n) and BSET, BRES (72 1n).
    fn bit(&mut self, bus: &mut impl Bus, op: u8) -> u32 {
        let a = self.next16(bus).into();
        let mask = 1 << (op >> 1 & 7);
        let clear = op & 1 != 0;
        let v = bus.read(a);
        if op & 0x10 != 0 {
            bus.write(a, if clear { v & !mask } else { v | mask });
            return 1;
        }
        let offset = self.next(bus);
        let on = v & mask != 0;
        self.set(C, on);
        if on == clear {
            return 2;
        }
        self.jump_relative(offset);
        3
    }

    /// BCPL and BCCM (90 1n).
    fn bit_from_carry(&mut self, bus: &mut impl Bus, op: u8) -> u32 {
        let a = self.next16(bus).into();
        let mask = 1 << (op >> 1 & 7);
        let v = bus.read(a);
        let on = if op & 1 != 0 {
            self.flag(C)
        } else {
            v & mask == 0
        };
        bus.write(a, if on { v | mask } else { v & !mask });
        1
    }

    fn relative(&mut self, bus: &mut impl Bus, pre: u8, op: u8) -> Option<u32> {
        let taken = match (pre, op) {
            (0, _) => self.condition(op & 15),
            (0x90, 0x28 | 0x29) => self.flag(H) == (op & 1 != 0),
            (0x90, 0x2c | 0x2d) => (self.cc & MASKED == MASKED) == (op & 1 != 0),
            // The interrupt line is taken as High.
            (0x90, 0x2e | 0x2f) => op & 1 != 0,
            _ => return None,
        };
        let offset = self.next(bus);
        if !taken {
            return Some(1);
        }
        self.jump_relative(offset);
        Some(2)
    }

    /// Codes 1x: operands on the stack, ADDW and SUBW with a constant.
    fn on_stack_group(&mut self, bus: &mut impl Bus, op: u8) -> Option<u32> {
        match op {
            0x1c => {
                let m = self.next16(bus);
                self.x = self.add16(self.x, m);
                return Some(2);
            }
            0x1d => {
                let m = self.next16(bus);
                self.x = self.subw(self.x, m);
                return Some(2);
            }
            _ => {}
        }
        let a = self.on_stack(bus);
        match op {
            0x13 => {
                let m = read16(bus, a);
                self.sub16(self.x, m);
            }
            0x16 => {
                let v = read16(bus, a);
                self.y = self.set_nz16(v);
            }
            0x1e => {
                let v = read16(bus, a);
                self.x = self.set_nz16(v);
            }
            0x17 | 0x1f => {
                let v = if op == 0x17 { self.y } else { self.x };
                self.set_nz16(v);
                write16(bus, a, v);
            }
            _ => {
                let m = bus.read(a);
                self.accumulator(op & 15, m)?;
                return Some(1);
            }
        }
        Some(2)
    }

    /// SUBW: like the comparison, but with H.
    fn subw(&mut self, a: u16, m: u16) -> u16 {
        self.set(H, a & 0xff < m & 0xff);
        self.sub16(a, m)
    }

    /// The operation of low digit `op` between A and `m`.
    fn accumulator(&mut self, op: u8, m: u8) -> Option<()> {
        match op {
            0x0 => self.a = self.sub8(m, false),
            0x1 => {
                self.sub8(m, false);
            }
            0x2 => self.a = self.sub8(m, self.flag(C)),
            0x4 => self.a = self.set_nz8(self.a & m),
            0x5 => {
                self.set_nz8(self.a & m);
            }
            0x6 => self.a = self.set_nz8(m),
            0x8 => self.a = self.set_nz8(self.a ^ m),
            0x9 => self.add8(m, self.flag(C)),
            0xa => self.a = self.set_nz8(self.a | m),
            0xb => self.add8(m, false),
            _ => return None,
        }
        Some(())
    }

    /// Codes 0x and 3x to 7x: one operand, and some odd ones between them.
    fn low_group(&mut self, bus: &mut impl Bus, pre: u8, op: u8) -> Option<u32> {
        if let Some(cycles) = self.odd(bus, pre, op) {
            return Some(cycles);
        }
        let low = op & 15;
        // SLA has a second code at 5 in no row; 1, 2, 5 and B are not unary.
        if matches!(low, 0x1 | 0x2 | 0x5 | 0xb) {
            return None;
        }
        let a = match (op >> 4, pre) {
            (0x0, 0) => self.on_stack(bus),
            (0x3, 0) => self.next(bus).into(),
            (0x3, 0x92 | 0x72) => self.pointer(bus, pre),
            (0x4, 0) => {
                self.a = self.unary(low, self.a.into(), 8)? as u8;
                return Some(1);
            }
            (0x4, 0x72 | 0x90) => u32::from(self.next16(bus)) + self.index(pre),
            (0x5, 0 | 0x90) => {
                let v = if pre == 0 { self.x } else { self.y };
                let r = self.unary(low, v, 16)?;
                *(if pre == 0 { &mut self.x } else { &mut self.y }) = r;
                return Some(if matches!(low, 0xa | 0xc | 0xe | 0xf) {
                    1
                } else {
                    2
                });
            }
            (0x5, 0x72) => self.next16(bus).into(),
            (0x6, 0 | 0x90) => u32::from(self.next(bus)) + self.index(pre),
            (0x6, _) => self.pointer(bus, pre) + self.index(pre),
            (0x7, 0 | 0x90) => self.index(pre),
            _ => return None,
        };
        let v = if low == 0xf { 0 } else { bus.read(a) };
        let r = self.unary(low, v.into(), 8)?;
        if low != 0xd {
            bus.write(a, r as u8);
        }
        Some(
            if matches!(pre, 0x91 | 0x92) || pre == 0x72 && matches!(op >> 4, 3 | 6) {
                4
            } else {
                1
            },
        )
    }

    /// The codes of `low_group` that are not unary operations.
    fn odd(&mut self, bus: &mut impl Bus, pre: u8, op: u8) -> Option<u32> {
        let index = if pre == 0x90 { self.y } else { self.x };
        let cycles = match (pre, op) {
            (0 | 0x90, 0x01 | 0x02) => {
                let [h, l] = index.to_be_bytes();
                let v = if op == 1 {
                    let v = u16::from_be_bytes([self.a, h]);
                    self.a = l;
                    v
                } else {
                    let v = u16::from_be_bytes([l, self.a]);
                    self.a = h;
                    v
                };
                let v = self.set_nz16(v);
                self.set_index(pre, v);
                1
            }
            (0, 0x31) => {
                let a = self.next16(bus).into();
                let v = bus.read(a);
                bus.write(a, self.a);
                self.a = v;
                3
            }
            (0, 0x32) => {
                let a = self.next16(bus).into();
                let v = self.pop(bus);
                bus.write(a, v);
                1
            }
            (0, 0x35) => {
                let v = self.next(bus);
                let a = self.next16(bus).into();
                bus.write(a, v);
                1
            }
            (0, 0x3b) => {
                let a = self.next16(bus).into();
                let v = bus.read(a);
                self.push(bus, v);
                1
            }
            (0, 0x41 | 0x61) => {
                let r = if op == 0x41 { &mut self.x } else { &mut self.y };
                let low = *r as u8;
                *r = *r & 0xff00 | u16::from(self.a);
                self.a = low;
                1
            }
            (0 | 0x90, 0x42) => {
                self.set_index(pre, (index & 0xff) * u16::from(self.a));
                self.set(H | C, false);
                4
            }
            (0, 0x45) => {
                let from = self.next(bus).into();
                let to = self.next(bus).into();
                let v = bus.read(from);
                bus.write(to, v);
                1
            }
            (0, 0x55) => {
                let from = self.next16(bus).into();
                let to = self.next16(bus).into();
                let v = bus.read(from);
                bus.write(to, v);
                1
            }
            (0, 0x4b) => {
                let v = self.next(bus);
                self.push(bus, v);
                1
            }
            (0, 0x51) => {
                std::mem::swap(&mut self.x, &mut self.y);
                1
            }
            (0, 0x52) => {
                self.sp = self.sp.wrapping_sub(self.next(bus).into());
                1
            }
            (0, 0x5b) => {
                self.sp = self.sp.wrapping_add(self.next(bus).into());
                2
            }
            (0 | 0x90, 0x62) => {
                let (q, r) = self.divide(index, self.a.into());
                self.set_index(pre, q);
                self.a = r as u8;
                divide_cycles(index)
            }
            (0, 0x65) => {
                (self.x, self.y) = self.divide(self.x, self.y);
                divide_cycles(index)
            }
            (0, 0x6b) => {
                let a = self.on_stack(bus);
                self.set_nz8(self.a);
                bus.write(a, self.a);
                1
            }
            (0, 0x7b) => {
                let a = self.on_stack(bus);
                let v = bus.read(a);
                self.a = self.set_nz8(v);
                1
            }
            _ => return None,
        };
        Some(cycles)
    }

    fn set_index(&mut self, pre: u8, v: u16) {
        *(if pre == 0x90 {
            &mut self.y
        } else {
            &mut self.x
        }) = v;
    }

    /// Quotient and remainder; a division by zero sets C and changes nothing.
    fn divide(&mut self, a: u16, by: u16) -> (u16, u16) {
        self.set(V | H | N, false);
        self.set(C, by == 0);
        let q = a.checked_div(by).unwrap_or(a);
        let r = a.checked_rem(by).unwrap_or(by);
        self.set(Z, q == 0);
        (q, r)
    }

    /// Codes 8x and 9x: no operand, or a far one.
    fn inherent(&mut self, bus: &mut impl Bus, pre: u8, op: u8) -> Option<u32> {
        let index = if pre == 0x90 { self.y } else { self.x };
        // With the prefix for Y only the codes on an index register exist.
        match (pre, op) {
            (0x72, 0x8f) => return Some(1), // WFE: there are no events.
            (0x92, 0x8d) => {
                let at = self.next16(bus).into();
                let to = read24(bus, at);
                self.push16(bus, self.pc as u16);
                self.push(bus, (self.pc >> 16) as u8);
                self.pc = to;
                return Some(8);
            }
            (0, _) | (0x90, 0x85 | 0x89 | 0x93..=0x97 | 0x9e | 0x9f) => {}
            _ => return None,
        }
        Some(match op {
            0x80 => {
                self.cc = self.pop(bus);
                self.a = self.pop(bus);
                self.x = self.pop16(bus);
                self.y = self.pop16(bus);
                self.pc = u32::from(self.pop(bus)) << 16;
                self.pc |= u32::from(self.pop16(bus));
                11
            }
            0x81 => {
                let to = self.pop16(bus);
                self.jump16(to.into());
                4
            }
            0x82 => {
                self.pc = self.next24(bus);
                2
            }
            0x83 => self.enter(bus, 1, MASKED),
            0x84 => {
                self.a = self.pop(bus);
                1
            }
            0x85 => {
                let v = self.pop16(bus);
                self.set_index(pre, v);
                2
            }
            0x86 => {
                self.cc = self.pop(bus);
                1
            }
            0x87 => {
                self.pc = u32::from(self.pop(bus)) << 16;
                self.pc |= u32::from(self.pop16(bus));
                5
            }
            0x88 => {
                self.push(bus, self.a);
                1
            }
            0x89 => {
                self.push16(bus, index);
                2
            }
            0x8a => {
                self.push(bus, self.cc);
                1
            }
            0x8b | 0x9d => 1,
            0x8c => {
                self.cc ^= C;
                1
            }
            0x8d => {
                let to = self.next24(bus);
                self.push16(bus, self.pc as u16);
                self.push(bus, (self.pc >> 16) as u8);
                self.pc = to;
                5
            }
            0x8e | 0x8f => {
                self.cc = self.cc & !MASKED | I1;
                self.state = if op == 0x8e { State::Halt } else { State::Wait };
                10
            }
            0x93 => {
                if pre == 0 {
                    self.x = self.y;
                } else {
                    self.y = self.x;
                }
                1
            }
            0x94 => {
                self.sp = index;
                1
            }
            0x95 => {
                self.set_index(pre, index & 0xff | u16::from(self.a) << 8);
                1
            }
            0x96 => {
                self.set_index(pre, self.sp);
                1
            }
            0x97 => {
                self.set_index(pre, index & 0xff00 | u16::from(self.a));
                1
            }
            0x98 | 0x99 => {
                self.set(C, op & 1 != 0);
                1
            }
            0x9a | 0x9b => {
                self.cc |= I1;
                self.set(I0, op & 1 != 0);
                1
            }
            0x9c => {
                self.set(V, false);
                1
            }
            0x9e => {
                self.a = (index >> 8) as u8;
                1
            }
            0x9f => {
                self.a = index as u8;
                1
            }
            _ => return None,
        })
    }

    /// Codes Ax to Fx: an operand by row, an operation by low digit.
    fn high_group(&mut self, bus: &mut impl Bus, pre: u8, op: u8) -> Option<u32> {
        if let Some(cycles) = self.far(bus, pre, op) {
            return Some(cycles);
        }
        if pre == 0x72 && matches!(op >> 4, 0xa | 0xb | 0xf) {
            return self.word_arithmetic(bus, op);
        }
        let (row, low) = (op >> 4, op & 15);
        if op == 0xad && pre == 0 {
            let offset = self.next(bus);
            self.push16(bus, self.pc as u16);
            self.jump_relative(offset);
            return Some(4);
        }
        // Rows A to C have a 90h form only for the operations on Y.
        let word = matches!(low, 0x3 | 0xe | 0xf);
        if matches!(pre, 0x90 | 0x91) && row <= 0xc && !word {
            return None;
        }
        let place = self.operand(bus, pre, row, word)?;
        let extra = if matches!(pre, 0x91 | 0x92 | 0x72) {
            3
        } else {
            0
        };
        // Indexed forms of CPW and of the LDW stores use the index register
        // that does not hold the address.
        let on_y = matches!(pre, 0x90 | 0x91) != (row >= 0xd && matches!(low, 0x3 | 0xf));
        let own = if on_y { self.y } else { self.x };
        match (low, place) {
            (0x3, _) => {
                let m = get16(bus, place);
                self.sub16(own, m);
                Some(2 + extra)
            }
            (0xe, _) => {
                let m = get16(bus, place);
                let v = self.set_nz16(m);
                self.set_index(if on_y { 0x90 } else { 0 }, v);
                Some(2 + extra)
            }
            (0xf, Place::Mem(a)) => {
                self.set_nz16(own);
                write16(bus, a, own);
                Some(2 + extra)
            }
            (0x7, Place::Mem(a)) => {
                self.set_nz8(self.a);
                bus.write(a, self.a);
                Some(1 + extra)
            }
            (0xc, Place::Mem(a)) if row != 0xb => {
                self.jump16(a);
                Some(match (pre, row) {
                    (0x90, 0xd | 0xe) => 2,
                    (0 | 0x90, _) => 1,
                    _ => 5,
                })
            }
            (0xd, Place::Mem(a)) if row != 0xb => {
                self.push16(bus, self.pc as u16);
                self.jump16(a);
                Some(if extra == 0 { 4 } else { 6 })
            }
            (0x7 | 0xc | 0xd | 0xf, _) => None,
            _ => {
                let m = match place {
                    Place::Imm(v) => v as u8,
                    Place::Mem(a) => bus.read(a),
                };
                self.accumulator(low, m)?;
                Some(1 + extra)
            }
        }
    }

    /// ADDW and SUBW with an operand after 72h.
    fn word_arithmetic(&mut self, bus: &mut impl Bus, op: u8) -> Option<u32> {
        let m = match op >> 4 {
            0xa => self.next16(bus),
            0xb => {
                let a = self.next16(bus).into();
                read16(bus, a)
            }
            _ => {
                let a = self.on_stack(bus);
                read16(bus, a)
            }
        };
        match op & 15 {
            0x0 if op != 0xa0 => self.x = self.subw(self.x, m),
            0x2 => self.y = self.subw(self.y, m),
            0x9 => self.y = self.add16(self.y, m),
            0xb if op != 0xab => self.x = self.add16(self.x, m),
            _ => return None,
        }
        Some(2)
    }

    /// LDF and JPF, with 24-bit addresses.
    fn far(&mut self, bus: &mut impl Bus, pre: u8, op: u8) -> Option<u32> {
        let indirect = matches!(pre, 0x91 | 0x92);
        let indexed = matches!(op, 0xa7 | 0xaf);
        if !(indexed || matches!(op, 0xac | 0xbc | 0xbd))
            || pre == 0x72
            || matches!(pre, 0x90 | 0x91) && !indexed
        {
            return None;
        }
        let mut a = if indirect {
            let at = self.next16(bus).into();
            read24(bus, at)
        } else {
            self.next24(bus)
        };
        if indexed {
            a = (a + self.index(pre)) & 0xff_ffff;
        }
        match op {
            0xac => {
                self.pc = a;
                return Some(if indirect { 6 } else { 2 });
            }
            0xa7 | 0xbd => {
                self.set_nz8(self.a);
                bus.write(a, self.a);
                return Some(if indirect { 4 } else { 1 });
            }
            _ => {
                let v = bus.read(a);
                self.a = self.set_nz8(v);
            }
        }
        Some(if indirect { 5 } else { 1 })
    }
}

fn read16(bus: &mut impl Bus, a: u32) -> u16 {
    u16::from_be_bytes([bus.read(a), bus.read(a + 1)])
}

fn read24(bus: &mut impl Bus, a: u32) -> u32 {
    u32::from(bus.read(a)) << 16 | u32::from(read16(bus, a + 1))
}

fn write16(bus: &mut impl Bus, a: u32, v: u16) {
    let [h, l] = v.to_be_bytes();
    bus.write(a, h);
    bus.write(a + 1, l);
}

fn get16(bus: &mut impl Bus, place: Place) -> u16 {
    match place {
        Place::Imm(v) => v,
        Place::Mem(a) => read16(bus, a),
    }
}

fn divide_cycles(dividend: u16) -> u32 {
    (2 + u16::BITS - dividend.leading_zeros()).min(17)
}
