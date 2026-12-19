//! Core state, special registers, exceptions and interrupts
//! (Xtensa ISA Reference Manual, chapter 4: exception and interrupt options).

use crate::bus::Bus;
use crate::config::{Config, LX106};

/// EXCCAUSE values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cause {
    /// Undefined or unconfigured instruction.
    IllegalInstruction = 0,
    /// SYSCALL.
    Syscall = 1,
    /// Fetch from an address with no memory.
    InstructionFetchError = 2,
    /// Load or store to an address with no memory.
    LoadStoreError = 3,
    /// A level-1 interrupt.
    Level1Interrupt = 4,
    /// MOVSP with the caller's frame spilled.
    Alloca = 5,
    /// QUOS/QUOU/REMS/REMU by zero (not in the LX106).
    IntegerDivideByZero = 6,
    /// Privileged instruction in user mode (not checked).
    Privileged = 8,
    /// Unaligned load or store.
    LoadStoreAlignment = 9,
    /// A floating-point instruction with CPENABLE bit 0 clear.
    Coprocessor0Disabled = 32,
}

/// A general exception: the cause and EXCVADDR (memory faults).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Exc(pub Cause, pub u32);

/// Why the program stopped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Halt {
    /// A BREAK instruction (no debugger attached).
    Breakpoint(u32),
    /// An exception the program cannot have handled: one inside the double
    /// exception handler, or a fetch from nowhere at a vector.
    Stuck {
        /// Where.
        pc: u32,
        /// What happened.
        reason: String,
    },
}

// PS fields.
pub(crate) const PS_INTLEVEL: u32 = 0xf;
pub(crate) const PS_EXCM: u32 = 1 << 4;
pub(crate) const PS_UM: u32 = 1 << 5;
pub(crate) const PS_OWB_SHIFT: u32 = 8;
pub(crate) const PS_CALLINC_SHIFT: u32 = 16;
pub(crate) const PS_WOE: u32 = 1 << 18;

/// Registers an interrupt dispatcher outside the program saves around a
/// handler call (see [`Cpu::save_context`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Context {
    a: [u32; 16],
    sar: u32,
    lbeg: u32,
    lend: u32,
    lcount: u32,
    epc1: u32,
    ps: u32,
}

/// The core.
#[derive(Debug, Clone)]
pub struct Cpu {
    pub(crate) a: [u32; 16],
    pub(crate) pc: u32,
    pub(crate) sar: u32,
    pub(crate) lbeg: u32,
    pub(crate) lend: u32,
    pub(crate) lcount: u32,
    pub(crate) ps: u32,
    pub(crate) cfg: &'static Config,
    /// EPC1..EPC7 (index = level), EPS2..EPS7, EXCSAVE1..EXCSAVE7.
    pub(crate) epc: [u32; 8],
    pub(crate) eps: [u32; 8],
    pub(crate) excsave: [u32; 8],
    pub(crate) depc: u32,
    pub(crate) exccause: u32,
    pub(crate) excvaddr: u32,
    pub(crate) vecbase: u32,
    pub(crate) scompare1: u32,
    pub(crate) litbase: u32,
    /// Edge-latched INTERRUPT bits (timer, software, NMI).
    pub(crate) int_latched: u32,
    pub(crate) intenable: u32,
    /// CCOMPARE0..2.
    pub(crate) ccompare: [u32; 3],
    /// CCOUNT = `cycles` + `ccount_base` (mod 2³²).
    pub(crate) ccount_base: u32,
    /// Other special registers read back as written.
    pub(crate) other_sr: [u32; 256],
    /// User registers (THREADPTR 231, FCR 232, FSR 233).
    pub(crate) ur: [u32; 256],
    /// Windowed option: the 64 physical registers (`a` is the current
    /// window, written back on rotation), WINDOWBASE and WINDOWSTART.
    pub(crate) ar: [u32; 64],
    pub(crate) wb: u32,
    pub(crate) ws: u32,
    /// FPU registers, kept as f64: the divide and square-root sequences
    /// scale intermediate values beyond the f32 exponent range.
    pub(crate) f: [f64; 16],
    /// Boolean registers (BR).
    pub(crate) br: u32,
    /// Region protection: access attribute of each 512 MB region (ITLB 0–7,
    /// DTLB 8–15).
    pub(crate) region: [u32; 16],
    /// MAC16: the 40-bit accumulator and M0..M3.
    pub(crate) acc: i64,
    pub(crate) m: [u32; 4],
    /// Waiting in WAITI.
    pub(crate) waiting: bool,
    pub(crate) halt: Option<Halt>,
    /// Extra cycles of the instruction being executed (taken branches).
    pub(crate) extra: u32,
    /// Cycles since reset.
    pub cycles: u64,
}

impl Cpu {
    /// An LX106 (ESP8266) core starting at `pc` with exception vectors at
    /// `vecbase`.
    pub fn new(pc: u32, vecbase: u32) -> Self {
        Self::with_config(&LX106, pc, vecbase)
    }

    /// A core of configuration `cfg`.
    pub fn with_config(cfg: &'static Config, pc: u32, vecbase: u32) -> Self {
        Self {
            cfg,
            a: [0; 16],
            pc,
            sar: 0,
            lbeg: 0,
            lend: 0,
            lcount: 0,
            ps: 0x1f,
            epc: [0; 8],
            eps: [0; 8],
            excsave: [0; 8],
            depc: 0,
            exccause: 0,
            excvaddr: 0,
            vecbase,
            scompare1: 0,
            litbase: 0,
            int_latched: 0,
            intenable: 0,
            ccompare: [0; 3],
            ccount_base: 0,
            other_sr: [0; 256],
            ur: [0; 256],
            ar: [0; 64],
            wb: 0,
            ws: 1,
            f: [0.0; 16],
            br: 0,
            region: [2; 16],
            acc: 0,
            m: [0; 4],
            waiting: false,
            halt: None,
            extra: 0,
            cycles: 0,
        }
    }

    /// Program counter.
    pub fn pc(&self) -> u32 {
        self.pc
    }

    /// Jump to `pc` (host-level calls, ROM function returns).
    pub fn set_pc(&mut self, pc: u32) {
        self.pc = pc;
    }

    /// Address register `n`.
    pub fn reg(&self, n: usize) -> u32 {
        self.a[n & 15]
    }

    /// Set address register `n`.
    pub fn set_reg(&mut self, n: usize, v: u32) {
        self.a[n & 15] = v;
    }

    /// Register `n` (0–31) counted from the current window: from 16 on,
    /// the physical registers past it (where a CALL12's arguments reach).
    pub fn window_reg(&self, n: usize) -> u32 {
        if n < 16 {
            self.a[n]
        } else {
            self.ar[(self.wb as usize * 4 + n) & 63]
        }
    }

    /// Why the program stopped, if it did.
    pub fn halted(&self) -> Option<&Halt> {
        self.halt.as_ref()
    }

    /// Waiting for an interrupt (WAITI).
    pub fn waiting(&self) -> bool {
        self.waiting
    }

    /// CCOUNT.
    pub fn ccount(&self) -> u32 {
        (self.cycles as u32).wrapping_add(self.ccount_base)
    }

    /// Cycles until CCOUNT reaches the nearest CCOMPARE (1..=2³²).
    pub fn cycles_to_timer(&self) -> u64 {
        (0..3)
            .filter(|&k| self.cfg.timers[k] != 0)
            .map(|k| match self.ccompare[k].wrapping_sub(self.ccount()) {
                0 => 1 << 32,
                d => u64::from(d),
            })
            .min()
            .unwrap_or(1 << 32)
    }

    pub(crate) fn interrupt(&self, bus: &dyn Bus) -> u32 {
        self.int_latched | bus.irq_lines()
    }

    /// Read special register `sr`.
    pub(crate) fn rsr(&self, sr: u32, bus: &dyn Bus) -> u32 {
        match sr {
            0 => self.lbeg,
            1 => self.lend,
            2 => self.lcount,
            3 => self.sar,
            4 => self.br,
            5 => self.litbase,
            12 => self.scompare1,
            16 => self.acc as u32,
            17 => (self.acc >> 32) as i8 as u32,
            32..=35 => self.m[sr as usize - 32],
            72 => self.wb,
            73 => self.ws,
            177..=183 => self.epc[(sr - 176) as usize],
            192 => self.depc,
            194..=199 => self.eps[(sr - 192) as usize],
            209..=215 => self.excsave[(sr - 208) as usize],
            226 => self.interrupt(bus),
            228 => self.intenable,
            230 => self.ps,
            231 => self.vecbase,
            232 => self.exccause,
            234 => self.ccount(),
            235 => self.cfg.prid,
            238 => self.excvaddr,
            240..=242 => self.ccompare[(sr - 240) as usize],
            _ => self.other_sr[sr as usize & 255],
        }
    }

    /// Write special register `sr`.
    pub(crate) fn wsr(&mut self, sr: u32, v: u32) {
        match sr {
            0 => self.lbeg = v,
            1 => self.lend = v,
            2 => self.lcount = v,
            3 => self.sar = v & 63,
            4 => self.br = v & 0xffff,
            5 => self.litbase = v,
            12 => self.scompare1 = v,
            16 => self.acc = self.acc & !0xffff_ffff | i64::from(v),
            17 => self.acc = i64::from(v as i8) << 32 | (self.acc & 0xffff_ffff),
            32..=35 => self.m[sr as usize - 32] = v,
            72 if self.cfg.windowed => self.rotate(v),
            73 => self.ws = v & 0xffff,
            177..=183 => self.epc[(sr - 176) as usize] = v,
            192 => self.depc = v,
            194..=199 => self.eps[(sr - 192) as usize] = v,
            209..=215 => self.excsave[(sr - 208) as usize] = v,
            // INTSET: software interrupts. INTCLEAR: those and the edges
            // (not the timers: writing CCOMPARE clears them).
            226 => self.int_latched |= v & self.cfg.soft,
            227 => self.int_latched &= !(v & !self.cfg.timer_mask()),
            228 => self.intenable = v,
            230 => self.ps = v & 0x0007_0fff,
            231 => self.vecbase = v & !0x3ff,
            232 => self.exccause = v & 63,
            234 => self.ccount_base = v.wrapping_sub(self.cycles as u32),
            238 => self.excvaddr = v,
            240..=242 => {
                let k = (sr - 240) as usize;
                self.ccompare[k] = v;
                self.int_latched &= !self.cfg.timers[k];
            }
            _ => self.other_sr[sr as usize & 255] = v,
        }
    }

    /// Raise a general exception at the current instruction.
    pub(crate) fn exception(&mut self, Exc(cause, vaddr): Exc) {
        self.exccause = cause as u32;
        if matches!(
            cause,
            Cause::LoadStoreError | Cause::LoadStoreAlignment | Cause::InstructionFetchError
        ) {
            self.excvaddr = vaddr;
        }
        if self.ps & PS_EXCM != 0 {
            // Double exception.
            self.depc = self.pc;
            self.pc = self.vecbase + self.cfg.double;
        } else {
            self.epc[1] = self.pc;
            self.pc = self.vecbase + self.general_vector();
            self.ps |= PS_EXCM;
        }
    }

    /// Kernel or user exception vector offset (by PS.UM).
    fn general_vector(&self) -> u32 {
        if self.ps & PS_UM != 0 {
            self.cfg.user
        } else {
            self.cfg.kernel
        }
    }

    /// Current interrupt level: PS.INTLEVEL, or EXCM_LEVEL while EXCM is set.
    fn level(&self) -> u32 {
        let l = self.ps & PS_INTLEVEL;
        if self.ps & PS_EXCM != 0 {
            l.max(self.cfg.excm_level)
        } else {
            l
        }
    }

    /// Take the highest-level pending interrupt if it is above the current
    /// level. True if one was taken.
    pub(crate) fn take_interrupt(&mut self, bus: &dyn Bus) -> bool {
        let cfg = self.cfg;
        let pending = self.interrupt(bus) & (self.intenable | cfg.nmi);
        if pending == 0 {
            return false;
        }
        let level = (0..32)
            .filter(|&n| pending >> n & 1 != 0)
            .map(|n| u32::from(cfg.int_level[n]))
            .max()
            .unwrap_or(0);
        if level <= self.level() {
            return false;
        }
        self.waiting = false;
        if level == 1 {
            self.exccause = Cause::Level1Interrupt as u32;
            self.epc[1] = self.pc;
            self.pc = self.vecbase + self.general_vector();
            self.ps |= PS_EXCM;
            return true;
        }
        let l = level as usize;
        if pending & cfg.nmi != 0
            && level == u32::from(cfg.int_level[cfg.nmi.trailing_zeros() as usize])
        {
            self.int_latched &= !cfg.nmi;
        }
        self.epc[l] = self.pc;
        self.eps[l] = self.ps;
        self.ps = self.ps & !PS_INTLEVEL | PS_EXCM | level;
        self.pc = self.vecbase + cfg.level[l];
        true
    }

    /// Execute one instruction (or take an interrupt, or wait in WAITI until
    /// `sleep_to` cycles at most). Returns the cycles used.
    pub fn step(&mut self, bus: &mut dyn Bus, sleep_to: u64) -> u64 {
        if self.halt.is_some() {
            return 0;
        }
        let before = self.cycles;
        self.int_latched |= bus.take_edges();
        if self.take_interrupt(bus) {
            // Entering the vector takes the step; the handler's first
            // instruction runs in the next one.
            self.advance(1);
            return self.cycles - before;
        }
        if self.waiting {
            // Sleep to the next timer match or `sleep_to`.
            let wake = (self.cycles + self.cycles_to_timer()).min(sleep_to.max(self.cycles + 1));
            self.advance(wake - self.cycles);
            return self.cycles - before;
        }
        self.extra = 0;
        match self.execute(bus) {
            Ok(()) => {}
            Err(e) => {
                let double = self.vecbase + self.cfg.double;
                if self.ps & PS_EXCM != 0 && (double..double + 0x10).contains(&self.pc) {
                    self.halt = Some(Halt::Stuck {
                        pc: self.pc,
                        reason: format!("exception {:?} in the double exception handler", e.0),
                    });
                    return 0;
                }
                self.exception(e);
            }
        }
        self.advance(1 + u64::from(self.extra));
        self.cycles - before
    }

    /// Count `n` cycles; CCOMPARE matches latch the timer interrupts.
    fn advance(&mut self, n: u64) {
        for k in 0..3 {
            let bit = self.cfg.timers[k];
            if bit != 0 {
                let d = match self.ccompare[k].wrapping_sub(self.ccount()) {
                    0 => 1 << 32,
                    d => u64::from(d),
                };
                if d <= n {
                    self.int_latched |= bit;
                }
            }
        }
        self.cycles += n;
    }

    /// PS.
    pub fn ps(&self) -> u32 {
        self.ps
    }

    /// Set PS (ROM functions that lock interrupts).
    pub fn set_ps(&mut self, v: u32) {
        self.ps = v & 0x0007_0fff;
    }

    /// INTENABLE.
    pub fn intenable(&self) -> u32 {
        self.intenable
    }

    /// Set INTENABLE.
    pub fn set_intenable(&mut self, v: u32) {
        self.intenable = v;
    }

    /// Raise a general exception at the current PC (a ROM function that
    /// traps, e.g. division by zero).
    pub fn raise(&mut self, cause: Cause) {
        self.exception(Exc(cause, 0));
    }

    /// Spend `n` cycles without executing (busy-wait ROM functions);
    /// CCOMPARE0 matches still latch the timer interrupt.
    pub fn stall(&mut self, n: u64) {
        self.advance(n);
    }

    /// Take a pending interrupt now (while the PC sits at a ROM function
    /// the host runs). True if one was taken.
    pub fn poll_interrupt(&mut self, bus: &mut dyn Bus) -> bool {
        self.int_latched |= bus.take_edges();
        self.take_interrupt(bus)
    }

    /// EXCSAVE1 (an exception vector parks a0 there).
    pub fn excsave1(&self) -> u32 {
        self.excsave[1]
    }

    /// EXCCAUSE, EPC1 and EXCVADDR (for fatal-exception messages).
    pub fn exception_state(&self) -> (u32, u32, u32) {
        (self.exccause, self.epc[1], self.excvaddr)
    }

    /// Interrupts pending and enabled (INTERRUPT & INTENABLE).
    pub fn pending(&self, bus: &dyn Bus) -> u32 {
        self.interrupt(bus) & self.intenable
    }

    /// Clear edge-latched interrupt bits (as INTCLEAR does).
    pub fn intclear(&mut self, mask: u32) {
        self.int_latched &= !mask;
    }

    /// The state a level-1 interrupt dispatcher must preserve: the address
    /// registers, SAR, the loop registers, EPC1 and PS (EXCM still set).
    pub fn save_context(&self) -> Context {
        Context {
            a: self.a,
            sar: self.sar,
            lbeg: self.lbeg,
            lend: self.lend,
            lcount: self.lcount,
            epc1: self.epc[1],
            ps: self.ps,
        }
    }

    /// Restore a saved context and return from the exception (as RFE).
    pub fn restore_context(&mut self, c: &Context) {
        self.a = c.a;
        self.sar = c.sar;
        self.lbeg = c.lbeg;
        self.lend = c.lend;
        self.lcount = c.lcount;
        self.epc[1] = c.epc1;
        self.ps = c.ps & !PS_EXCM;
        self.pc = c.epc1;
    }

    /// Raise the NMI (edge).
    pub fn nmi(&mut self) {
        self.int_latched |= self.cfg.nmi;
    }

    /// The configuration.
    pub fn config(&self) -> &'static Config {
        self.cfg
    }
}
