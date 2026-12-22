//! The QingKe V2A core of the CH32V003: RV32EC with WCH's XW (`rvc.rs`),
//! machine mode only, with its interrupt controller (`pfic.rs`) and hardware
//! stacking (HPE). From the QingKe V2 manual V1.3 and the RISC-V ISA manual.
//!
//! Assumed, as the manuals give no times: an instruction takes 1 cycle, a
//! load or store 2, a taken branch or jump 2; entering an interrupt takes 4,
//! and 10 more, as leaving it does, when the hardware stacks the ten
//! registers; the core reads flash a word at a time and waits FLASH_ACTLR's
//! wait states for each. Also assumed: the saved PC and status of an
//! interrupted handler come back with the stacked registers, unknown CSRs
//! read 0 and ignore writes, and misaligned loads and stores fault.

use crate::bus::Bus;
use crate::cpu::Halt;
use crate::pfic::{Pfic, EXC, NMI};
use crate::rvc::expand;

/// Registers that the hardware stacks, from the old stack pointer down.
const STACKED: [usize; 10] = [1, 5, 6, 7, 10, 11, 12, 13, 14, 15];
/// Bytes of a hardware stack frame.
const FRAME: u32 = 48;
const ENTRY_CYCLES: u32 = 4;
const STACK_CYCLES: u32 = STACKED.len() as u32;

// mstatus.
const MIE: u32 = 1 << 3;
const MPIE: u32 = 1 << 7;
const MPP: u32 = 3 << 11;
const MPOP: u32 = 1 << 23;
const MPPOP: u32 = 1 << 24;

// INTSYSCR.
const HWSTKEN: u32 = 1;
const INESTEN: u32 = 2;

/// An exception: its code, and why in words.
type Trap = (u32, &'static str);

const FETCH: Trap = (1, "instruction fetch from an address without memory");
const ILLEGAL: Trap = (2, "illegal instruction");
const BREAKPOINT: Trap = (3, "EBREAK without a debugger");
const LOAD_MISALIGNED: Trap = (4, "misaligned load");
const LOAD: Trap = (5, "load from an address without memory");
const STORE_MISALIGNED: Trap = (6, "misaligned store");
const STORE: Trap = (7, "store to an address without memory");
const CALL: Trap = (11, "ECALL");

/// A handler that runs, and what its hardware stacking kept beside the
/// registers.
#[derive(Debug, Clone, Copy)]
struct Level {
    number: u32,
    priority: u8,
    stacked: bool,
    mepc: u32,
    mcause: u32,
}

/// The processor core.
#[derive(Debug, Clone)]
pub struct Rv {
    /// x0–x15; x0 stays 0.
    pub x: [u32; 16],
    /// Program counter.
    pub pc: u32,
    /// Cycles since power-on.
    pub cycles: u64,
    mstatus: u32,
    mtvec: u32,
    mscratch: u32,
    mepc: u32,
    mcause: u32,
    intsyscr: u32,
    pub(crate) pfic: Pfic,
    levels: Vec<Level>,
    asleep: bool,
    halt: Option<Halt>,
    /// The flash word (address / 4) that the fetch holds.
    held: u32,
    /// Cycles of the present instruction beyond the first.
    extra: u32,
}

impl Rv {
    /// A core after power-on: it starts at address 0.
    pub fn new() -> Self {
        Self {
            x: [0; 16],
            pc: 0,
            cycles: 0,
            mstatus: 0,
            mtvec: 0,
            mscratch: 0,
            mepc: 0,
            mcause: 0,
            intsyscr: 0,
            pfic: Pfic::new(),
            levels: Vec::new(),
            asleep: false,
            halt: None,
            held: u32::MAX,
            extra: 0,
        }
    }

    /// Start over, keeping the count of cycles.
    pub fn reset(&mut self) {
        *self = Self {
            cycles: self.cycles,
            ..Self::new()
        };
    }

    /// Why the core stopped, if it did.
    pub fn halted(&self) -> Option<&Halt> {
        self.halt.as_ref()
    }

    /// Run one instruction, enter an interrupt, or sleep until `sleep_to`,
    /// the next cycle at which a peripheral can do something.
    pub fn step<B: Bus>(&mut self, bus: &mut B, sleep_to: u64) {
        if self.halt.is_some() {
            return;
        }
        self.pfic.sample(bus.irq_lines() as u64);
        if self.asleep && !self.wakes(bus) {
            let to = match self.pfic.cycles_to_interrupt() {
                Some(n) => sleep_to.min(self.cycles + n),
                None => sleep_to,
            };
            let n = to.saturating_sub(self.cycles).clamp(1, 1 << 20) as u32;
            return self.tick(n);
        }
        self.extra = 0;
        if !self.interrupt(bus) {
            let pc = self.pc;
            if let Err((code, why)) = self.execute(bus) {
                self.exception(bus, pc, code, why);
            }
            self.extra += 1;
        }
        self.tick(self.extra);
    }

    fn tick(&mut self, n: u32) {
        self.cycles += u64::from(n);
        self.pfic.advance(n);
    }

    /// Whether a sleeping core goes on.
    fn wakes<B: Bus>(&mut self, bus: &mut B) -> bool {
        self.pfic.event |= bus.take_event();
        let event = self.pfic.waits_for_event() && std::mem::take(&mut self.pfic.event);
        if event || self.pfic.wakes() {
            self.asleep = false;
        }
        !self.asleep
    }

    fn sleep(&mut self) {
        let done = self.pfic.waits_for_event() && std::mem::take(&mut self.pfic.event);
        self.asleep = !done;
    }

    // ---- interrupts and exceptions ---------------------------------------

    /// Enter the most urgent interrupt, if it may run now.
    fn interrupt<B: Bus>(&mut self, bus: &mut B) -> bool {
        if !self.pfic.wakes() {
            return false;
        }
        let Some((n, priority)) = self.pfic.first() else {
            return false;
        };
        let nested = self.intsyscr & INESTEN != 0;
        let allowed = match self.levels.last() {
            _ if n == NMI => self.levels.iter().all(|l| l.number != NMI),
            None => self.mstatus & MIE != 0,
            // The top bit of the priority decides who may interrupt whom.
            Some(l) => {
                self.mstatus & MIE != 0
                    && nested
                    && self.levels.len() < 2
                    && l.number != EXC
                    && priority >> 7 < l.priority >> 7
            }
        };
        if !allowed {
            return false;
        }
        self.pfic.enter(n);
        self.enter(bus, n, priority, 1 << 31 | n);
        true
    }

    /// Take exception `code` raised by the instruction at `pc`.
    fn exception<B: Bus>(&mut self, bus: &mut B, pc: u32, code: u32, why: &str) {
        if self.levels.iter().any(|l| l.number == EXC) {
            // A second one has no way out: the core locks up.
            self.halt = Some(Halt::Lockup {
                pc,
                reason: format!("{why} in the exception handler"),
            });
            return;
        }
        self.pc = pc;
        self.enter(bus, EXC, 0, code);
    }

    fn enter<B: Bus>(&mut self, bus: &mut B, n: u32, priority: u8, cause: u32) {
        let stacked = self.intsyscr & HWSTKEN != 0;
        self.levels.push(Level {
            number: n,
            priority,
            stacked,
            mepc: self.mepc,
            mcause: self.mcause,
        });
        self.extra += ENTRY_CYCLES;
        if stacked {
            let sp = self.x[2];
            for (k, &r) in STACKED.iter().enumerate() {
                let at = sp.wrapping_sub(4 * (k as u32 + 1));
                if bus.write(at, 4, self.x[r]).is_none() {
                    self.halt = Some(Halt::Lockup {
                        pc: self.pc,
                        reason: format!("no memory at 0x{at:08x} to stack the registers"),
                    });
                    return;
                }
            }
            self.x[2] = sp.wrapping_sub(FRAME);
            self.extra += STACK_CYCLES;
        }
        self.mepc = self.pc;
        self.mcause = cause;
        let was = self.mstatus;
        self.mstatus = if was & MIE != 0 { MPIE } else { 0 }
            | if was & MPOP != 0 { MPPOP } else { 0 }
            | if stacked { MPOP } else { 0 };
        // Interrupts stay on while another level may follow.
        let deepest = if self.intsyscr & INESTEN != 0 { 2 } else { 1 };
        if self.levels.len() < deepest {
            self.mstatus |= was & MIE;
        }
        let vectored = self.mtvec & 1 != 0;
        let entry = (self.mtvec & !3).wrapping_add(if vectored { 4 * n } else { 0 });
        let to = match self.pfic.direct(n) {
            Some(a) => Some(a),
            None if self.mtvec & 2 != 0 => bus.read(entry, 4),
            None => Some(entry),
        };
        match to {
            Some(a) => self.jump(a),
            None => {
                self.halt = Some(Halt::Lockup {
                    pc: self.pc,
                    reason: format!("no memory at the vector 0x{entry:08x}"),
                });
            }
        }
    }

    /// MRET.
    fn leave<B: Bus>(&mut self, bus: &mut B) {
        self.jump(self.mepc);
        let was = self.mstatus;
        self.mstatus = was & MPIE
            | if was & MPIE != 0 { MIE } else { 0 }
            | if was & MPPOP != 0 { MPOP } else { 0 };
        // A return without a handler is how start-up code calls main.
        let Some(level) = self.levels.pop() else {
            return;
        };
        self.pfic.leave(level.number);
        if level.stacked {
            let sp = self.x[2].wrapping_add(FRAME);
            for (k, &r) in STACKED.iter().enumerate() {
                let at = sp.wrapping_sub(4 * (k as u32 + 1));
                self.x[r] = bus.read(at, 4).unwrap_or(0);
            }
            self.x[2] = sp;
            self.extra += STACK_CYCLES;
            if !self.levels.is_empty() {
                (self.mepc, self.mcause) = (level.mepc, level.mcause);
            }
        }
        if self.levels.is_empty() && self.pfic.sleeps_on_exit() {
            self.sleep();
        }
    }

    // ---- memory ----------------------------------------------------------

    fn load<B: Bus>(&mut self, bus: &mut B, a: u32, size: u32) -> Result<u32, Trap> {
        if a & (size - 1) != 0 {
            return Err(LOAD_MISALIGNED);
        }
        self.extra += 1;
        if a >> 28 == 0xe {
            return Ok(self.pfic.read(a & !3) >> (8 * (a & 3)) & byte_mask(size));
        }
        self.extra += bus.wait_states(a);
        bus.read(a, size).ok_or(LOAD)
    }

    fn store<B: Bus>(&mut self, bus: &mut B, a: u32, size: u32, v: u32) -> Result<(), Trap> {
        if a & (size - 1) != 0 {
            return Err(STORE_MISALIGNED);
        }
        self.extra += 1;
        if a >> 28 == 0xe {
            let shift = 8 * (a & 3);
            self.pfic
                .write(a & !3, v << shift, byte_mask(size) << shift);
            return Ok(());
        }
        bus.write(a, size, v).ok_or(STORE)
    }

    /// Fetch the halfword at `a`; a new flash word costs its wait states.
    fn fetch<B: Bus>(&mut self, bus: &mut B, a: u32) -> Result<u32, Trap> {
        if a >> 2 != self.held {
            self.held = a >> 2;
            self.extra += bus.wait_states(a);
        }
        bus.fetch(a).map(u32::from).ok_or(FETCH)
    }

    fn jump(&mut self, to: u32) {
        self.pc = to & !1;
        self.held = u32::MAX;
        self.extra += 1;
    }

    // ---- instructions ----------------------------------------------------

    fn execute<B: Bus>(&mut self, bus: &mut B) -> Result<(), Trap> {
        let pc = self.pc;
        let low = self.fetch(bus, pc)?;
        let (i, next) = if low & 3 == 3 {
            let high = self.fetch(bus, pc.wrapping_add(2))?;
            (high << 16 | low, pc.wrapping_add(4))
        } else {
            (expand(low as u16).ok_or(ILLEGAL)?, pc.wrapping_add(2))
        };
        let (rd, rs1, rs2) = (i >> 7 & 31, i >> 15 & 31, i >> 20 & 31);
        let f3 = i >> 12 & 7;
        let imm = (i as i32 >> 20) as u32;
        // RV32E has no x16–x31.
        let reg = |r: u32| if r < 16 { Ok(r as usize) } else { Err(ILLEGAL) };
        self.pc = next;
        let value = match i & 0x7f {
            0x37 => i & 0xffff_f000,
            0x17 => pc.wrapping_add(i & 0xffff_f000),
            0x6f => {
                let to = (i as i32 >> 11) as u32 & 0xfff0_0000
                    | i & 0x000f_f000
                    | (i >> 20 & 1) << 11
                    | (i >> 21 & 0x3ff) << 1;
                reg(rd)?;
                self.jump(pc.wrapping_add(to));
                next
            }
            0x67 if f3 == 0 => {
                let to = self.x[reg(rs1)?].wrapping_add(imm);
                reg(rd)?;
                self.jump(to);
                next
            }
            0x63 => {
                let (a, b) = (self.x[reg(rs1)?], self.x[reg(rs2)?]);
                let taken = match f3 {
                    0 => a == b,
                    1 => a != b,
                    4 => (a as i32) < b as i32,
                    5 => a as i32 >= b as i32,
                    6 => a < b,
                    7 => a >= b,
                    _ => return Err(ILLEGAL),
                };
                if taken {
                    let by = (i as i32 >> 19) as u32 & 0xffff_f000
                        | (i >> 7 & 1) << 11
                        | (i >> 25 & 0x3f) << 5
                        | (i >> 8 & 15) << 1;
                    self.jump(pc.wrapping_add(by));
                }
                return Ok(());
            }
            0x03 => {
                let a = self.x[reg(rs1)?].wrapping_add(imm);
                reg(rd)?;
                match f3 {
                    0 => self.load(bus, a, 1)? as u8 as i8 as u32,
                    1 => self.load(bus, a, 2)? as u16 as i16 as u32,
                    2 => self.load(bus, a, 4)?,
                    4 => self.load(bus, a, 1)?,
                    5 => self.load(bus, a, 2)?,
                    _ => return Err(ILLEGAL),
                }
            }
            0x23 if f3 < 3 => {
                let by = (i as i32 >> 25 << 5) as u32 | i >> 7 & 31;
                let a = self.x[reg(rs1)?].wrapping_add(by);
                return self.store(bus, a, 1 << f3, self.x[reg(rs2)?]);
            }
            0x13 => {
                let a = self.x[reg(rs1)?];
                match (f3, i >> 25) {
                    (1, 0) | (5, 0 | 0x20) => alu(f3, i >> 30 & 1 != 0, a, rs2),
                    (1 | 5, _) => return Err(ILLEGAL),
                    _ => alu(f3, false, a, imm),
                }
            }
            0x33 => {
                let (a, b) = (self.x[reg(rs1)?], self.x[reg(rs2)?]);
                match (f3, i >> 25) {
                    (_, 0) => alu(f3, false, a, b),
                    (0 | 5, 0x20) => alu(f3, true, a, b),
                    // Multiplication is not in the V2A.
                    _ => return Err(ILLEGAL),
                }
            }
            // FENCE and FENCE.I: memory is always in order.
            0x0f if f3 < 2 => return Ok(()),
            0x73 if f3 == 0 => {
                match i >> 7 {
                    0x0000 => return Err(CALL),
                    0x2000 => return Err(BREAKPOINT),
                    0x60_4000 => self.leave(bus),
                    0x20_a000 => self.sleep(),
                    _ => return Err(ILLEGAL),
                }
                return Ok(());
            }
            0x73 if f3 != 4 => {
                let csr = i >> 20;
                let by = if f3 & 4 == 0 { self.x[reg(rs1)?] } else { rs1 };
                reg(rd)?;
                let old = self.read_csr(csr);
                match f3 & 3 {
                    1 => self.write_csr(csr, by),
                    // Setting or clearing nothing (x0, 0) does not write.
                    2 if rs1 != 0 => self.write_csr(csr, old | by),
                    3 if rs1 != 0 => self.write_csr(csr, old & !by),
                    _ => {}
                }
                old
            }
            _ => return Err(ILLEGAL),
        };
        let rd = reg(rd)?;
        if rd != 0 {
            self.x[rd] = value;
        }
        Ok(())
    }

    fn read_csr(&self, csr: u32) -> u32 {
        match csr {
            0x300 => self.mstatus | MPP,
            0x301 => 0x4080_0014,
            0x305 => self.mtvec,
            0x340 => self.mscratch,
            0x341 => self.mepc,
            0x342 => self.mcause,
            0x804 => self.intsyscr,
            0xf12 => 0xdc68_d841,
            0xf13 => 0xdc68_8001,
            _ => 0,
        }
    }

    fn write_csr(&mut self, csr: u32, v: u32) {
        match csr {
            0x300 => self.mstatus = v & (MIE | MPIE | MPOP | MPPOP),
            0x305 => self.mtvec = v,
            0x340 => self.mscratch = v,
            0x341 => self.mepc = v & !1,
            0x342 => self.mcause = v,
            0x804 => self.intsyscr = v & 7,
            _ => {}
        }
    }
}

impl Default for Rv {
    fn default() -> Self {
        Self::new()
    }
}

/// The low `size` bytes set.
fn byte_mask(size: u32) -> u32 {
    u32::MAX >> (32 - 8 * size)
}

/// Register or immediate operation `f3`; `alt`: SUB for ADD, SRA for SRL.
fn alu(f3: u32, alt: bool, a: u32, b: u32) -> u32 {
    match f3 {
        0 if alt => a.wrapping_sub(b),
        0 => a.wrapping_add(b),
        1 => a << (b & 31),
        2 => ((a as i32) < b as i32).into(),
        3 => (a < b).into(),
        4 => a ^ b,
        5 if alt => (a as i32 >> (b & 31)) as u32,
        5 => a >> (b & 31),
        6 => a | b,
        _ => a & b,
    }
}
