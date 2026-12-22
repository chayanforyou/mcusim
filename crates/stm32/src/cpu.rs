//! Cortex-M3 / Cortex-M4F core state, memory access, exceptions and the
//! instruction step (ARMv7-M Architecture Reference Manual, B1).

use crate::bus::Bus;
use crate::fpu::Fpu;
use crate::scs::Scs;

pub(crate) const NMI: u32 = 2;
pub(crate) const HARDFAULT: u32 = 3;
pub(crate) const MEMMANAGE: u32 = 4;
pub(crate) const BUSFAULT: u32 = 5;
pub(crate) const USAGEFAULT: u32 = 6;
pub(crate) const SVCALL: u32 = 11;
pub(crate) const PENDSV: u32 = 14;
pub(crate) const SYSTICK: u32 = 15;

/// UsageFault status bits (CFSR[31:16]).
pub(crate) const UNDEFINSTR: u32 = 1 << 16;
pub(crate) const INVSTATE: u32 = 1 << 17;
pub(crate) const INVPC: u32 = 1 << 18;
pub(crate) const NOCP: u32 = 1 << 19;
pub(crate) const UNALIGNED: u32 = 1 << 24;
pub(crate) const DIVBYZERO: u32 = 1 << 25;

/// A synchronous fault raised by an instruction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Fault {
    /// UsageFault with its CFSR bit.
    Usage(u32),
    /// Precise data bus error at the address.
    Bus(u32),
    /// Instruction fetch bus error.
    Fetch,
}

/// Why the core stopped for good.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Halt {
    /// A fault in the HardFault handler (or while stacking for one): the
    /// core locks up at `pc`.
    Lockup {
        /// Address of the instruction that faulted.
        pc: u32,
        /// What went wrong.
        reason: String,
    },
    /// A `BKPT` instruction (no debugger attached).
    Breakpoint(u32),
}

/// How the core went to sleep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Sleep {
    /// WFI, or sleep-on-exit.
    Wfi,
    /// WFE.
    Wfe,
}

/// Which Cortex-M core.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Core {
    /// Cortex-M0+ (ARMv6-M): two-stage pipeline, two priority bits.
    M0Plus,
    /// Cortex-M3 (ARMv7-M).
    M3,
    /// Cortex-M4F (ARMv7E-M with the DSP instructions and the FPU).
    M4F,
}

/// The processor core.
#[derive(Debug, Clone)]
pub struct Cpu {
    /// R0–R14; R13 is the stack pointer in use.
    pub(crate) r: [u32; 16],
    /// Address of the instruction being executed.
    pub(crate) pc: u32,
    /// Address of the next instruction.
    pub(crate) npc: u32,
    /// The stack pointer not in use (PSP when on MSP and the reverse).
    sp_alt: u32,
    psp_active: bool,
    pub(crate) n: bool,
    pub(crate) z: bool,
    pub(crate) c: bool,
    pub(crate) v: bool,
    pub(crate) q: bool,
    pub(crate) ge: u32,
    /// ITSTATE.
    pub(crate) it: u32,
    pub(crate) ipsr: u32,
    pub(crate) primask: bool,
    pub(crate) faultmask: bool,
    pub(crate) basepri: u32,
    /// CONTROL: nPRIV (0), SPSEL (1), FPCA (2).
    pub(crate) control: u32,
    pub(crate) scs: Scs,
    pub(crate) fpu: Fpu,
    pub(crate) core: Core,
    /// Cortex-M4F (DSP instructions and FPU).
    pub(crate) is_m4: bool,
    pub(crate) exclusive: bool,
    /// Sleeping in WFI (or on exit) or in WFE.
    pub(crate) sleep: Option<Sleep>,
    event: bool,
    pub(crate) halt: Option<Halt>,
    /// Extra cycles of the current instruction (1 is counted anyway).
    pub(crate) extra: u32,
    /// An exception return requested by the current instruction.
    exc_return: Option<u32>,
    /// HCLK cycles since reset.
    pub(crate) cycles: u64,
}

impl Cpu {
    /// A core after power-on (call [`Cpu::reset`] before running).
    pub fn new(core: Core, irqs: u32, calib: u32) -> Self {
        let m4 = core == Core::M4F;
        Self {
            r: [0; 16],
            pc: 0,
            npc: 0,
            sp_alt: 0,
            psp_active: false,
            n: false,
            z: false,
            c: false,
            v: false,
            q: false,
            ge: 0,
            it: 0,
            ipsr: 0,
            primask: false,
            faultmask: false,
            basepri: 0,
            control: 0,
            scs: Scs::new(core, irqs, calib),
            fpu: Fpu::default(),
            core,
            is_m4: m4,
            exclusive: false,
            sleep: None,
            event: false,
            halt: None,
            extra: 0,
            exc_return: None,
            cycles: 0,
        }
    }

    /// Reset: SP and PC from the vector table at address 0.
    pub fn reset<B: Bus>(&mut self, bus: &mut B) {
        let cycles = self.cycles;
        *self = Self::new(self.core, self.scs.irqs, self.scs.systick.calib);
        self.cycles = cycles;
        self.scs.cyccnt_at = cycles;
        let sp = bus.read(0, 4).unwrap_or(0);
        let pc = bus.read(4, 4).unwrap_or(0);
        self.r[13] = sp & !3;
        self.pc = pc & !1;
        if pc & 1 == 0 {
            self.halt = Some(Halt::Lockup {
                pc,
                reason: "reset vector without the Thumb bit (no program?)".into(),
            });
        }
    }

    /// Why the core stopped, if it did.
    pub fn halted(&self) -> Option<&Halt> {
        self.halt.as_ref()
    }

    /// Program counter (address of the next instruction).
    pub fn pc(&self) -> u32 {
        self.pc
    }

    // ---- registers -------------------------------------------------------

    /// Register `n` as an operand (R15 reads as the instruction address + 4).
    #[inline]
    pub(crate) fn reg(&self, n: u32) -> u32 {
        if n == 15 {
            self.pc.wrapping_add(4)
        } else {
            self.r[n as usize]
        }
    }

    /// Write register `n` (not the PC; the SP keeps word alignment).
    #[inline]
    pub(crate) fn set(&mut self, n: u32, v: u32) {
        match n {
            13 => self.r[13] = v & !3,
            15 => self.branch(v),
            _ => self.r[n as usize] = v,
        }
    }

    /// Extra cycles of a taken branch: the pipeline refill.
    #[inline]
    fn refill(&self) -> u32 {
        if self.core == Core::M0Plus {
            1
        } else {
            2
        }
    }

    /// Exception entry latency: 15 cycles on the Cortex-M0+, 12 on the
    /// Cortex-M3/M4 (zero wait-state memory).
    fn entry_cycles(&self) -> u32 {
        if self.core == Core::M0Plus {
            15
        } else {
            12
        }
    }

    /// `BranchWritePC` / `ALUWritePC`.
    #[inline]
    pub(crate) fn branch(&mut self, addr: u32) {
        self.npc = addr & !1;
        self.extra += self.refill();
    }

    /// `BXWritePC` / `LoadWritePC`: interworking branch or exception return.
    pub(crate) fn bx(&mut self, addr: u32) -> Result<(), Fault> {
        if self.ipsr != 0 && addr >> 28 == 0xf {
            self.exc_return = Some(addr);
            self.extra += self.refill();
            return Ok(());
        }
        if addr & 1 == 0 {
            return Err(Fault::Usage(INVSTATE));
        }
        self.branch(addr);
        Ok(())
    }

    pub(crate) fn set_nz(&mut self, v: u32) {
        self.n = v >> 31 != 0;
        self.z = v == 0;
    }

    pub(crate) fn set_nzcv(&mut self, (r, c, v): (u32, bool, bool)) {
        self.set_nz(r);
        self.c = c;
        self.v = v;
    }

    /// `ConditionPassed` for condition `cond`.
    pub(crate) fn cond(&self, cond: u32) -> bool {
        let r = match cond >> 1 {
            0 => self.z,
            1 => self.c,
            2 => self.n,
            3 => self.v,
            4 => self.c && !self.z,
            5 => self.n == self.v,
            6 => !self.z && self.n == self.v,
            _ => true,
        };
        if cond & 1 != 0 && cond != 15 {
            !r
        } else {
            r
        }
    }

    pub(crate) fn in_it(&self) -> bool {
        self.it & 0xf != 0
    }

    /// APSR with IPSR and EPSR, as stacked.
    pub(crate) fn xpsr(&self) -> u32 {
        u32::from(self.n) << 31
            | u32::from(self.z) << 30
            | u32::from(self.c) << 29
            | u32::from(self.v) << 28
            | u32::from(self.q) << 27
            | (self.it & 3) << 25
            | 1 << 24
            | self.ge << 16
            | (self.it >> 2) << 10
            | self.ipsr
    }

    pub(crate) fn set_apsr(&mut self, v: u32, flags: bool, ge: bool) {
        if flags {
            self.n = v >> 31 & 1 != 0;
            self.z = v >> 30 & 1 != 0;
            self.c = v >> 29 & 1 != 0;
            self.v = v >> 28 & 1 != 0;
            self.q = v >> 27 & 1 != 0;
        }
        if ge && self.is_m4 {
            self.ge = v >> 16 & 15;
        }
    }

    pub(crate) fn privileged(&self) -> bool {
        self.ipsr != 0 || self.control & 1 == 0
    }

    /// Stack pointer `psp` (true) or `msp`, whichever is in use.
    pub(crate) fn sp_of(&self, psp: bool) -> u32 {
        if psp == self.psp_active {
            self.r[13]
        } else {
            self.sp_alt
        }
    }

    pub(crate) fn set_sp_of(&mut self, psp: bool, v: u32) {
        if psp == self.psp_active {
            self.r[13] = v & !3;
        } else {
            self.sp_alt = v & !3;
        }
    }

    /// Switch the SP in use to PSP (`true`) or MSP.
    pub(crate) fn use_psp(&mut self, psp: bool) {
        if psp != self.psp_active {
            std::mem::swap(&mut self.r[13], &mut self.sp_alt);
            self.psp_active = psp;
        }
    }

    // ---- memory ----------------------------------------------------------

    /// Data read of `size` bytes (unaligned word and halfword reads allowed).
    pub(crate) fn read<B: Bus>(&mut self, bus: &mut B, addr: u32, size: u32) -> Result<u32, Fault> {
        if size > 1 && addr & (size - 1) != 0 {
            if self.scs.ccr & 8 != 0 {
                return Err(Fault::Usage(UNALIGNED));
            }
            let mut v = 0;
            for k in 0..size {
                v |= self.read(bus, addr.wrapping_add(k), 1)? << (8 * k);
            }
            return Ok(v);
        }
        match addr >> 20 {
            0xe00 => Ok(self.scs_read(addr, size)),
            0x220..=0x23f | 0x420..=0x43f => {
                let (word, bit) = bitband(addr);
                let v = bus.read(word, 4).ok_or(Fault::Bus(addr))?;
                Ok(v >> bit & 1)
            }
            _ => bus.read(addr, size).ok_or(Fault::Bus(addr)),
        }
    }

    /// Data write of `size` bytes.
    pub(crate) fn write<B: Bus>(
        &mut self,
        bus: &mut B,
        addr: u32,
        size: u32,
        value: u32,
    ) -> Result<(), Fault> {
        if size > 1 && addr & (size - 1) != 0 {
            if self.scs.ccr & 8 != 0 {
                return Err(Fault::Usage(UNALIGNED));
            }
            for k in 0..size {
                self.write(bus, addr.wrapping_add(k), 1, value >> (8 * k))?;
            }
            return Ok(());
        }
        match addr >> 20 {
            0xe00 => {
                self.scs_write(addr, size, value);
                Ok(())
            }
            0x220..=0x23f | 0x420..=0x43f => {
                let (word, bit) = bitband(addr);
                // Peripherals are read-modify-written a word at a time.
                let v = bus.read(word, 4).ok_or(Fault::Bus(addr))?;
                let v = v & !(1 << bit) | (value & 1) << bit;
                bus.write(word, 4, v).ok_or(Fault::Bus(addr))
            }
            _ => bus.write(addr, size, value).ok_or(Fault::Bus(addr)),
        }
    }

    /// A word access that must be aligned (LDM, STM, LDRD, LDREX, stacking).
    pub(crate) fn read_aligned<B: Bus>(&mut self, bus: &mut B, addr: u32) -> Result<u32, Fault> {
        if addr & 3 != 0 {
            return Err(Fault::Usage(UNALIGNED));
        }
        self.read(bus, addr, 4)
    }

    pub(crate) fn write_aligned<B: Bus>(
        &mut self,
        bus: &mut B,
        addr: u32,
        v: u32,
    ) -> Result<(), Fault> {
        if addr & 3 != 0 {
            return Err(Fault::Usage(UNALIGNED));
        }
        self.write(bus, addr, 4, v)
    }

    // ---- execution -------------------------------------------------------

    /// Run one instruction, or take an exception, or sleep. Returns the
    /// cycles used. `sleep_to` bounds a sleep: the next cycle at which a
    /// peripheral can raise an interrupt.
    pub fn step<B: Bus>(&mut self, bus: &mut B, sleep_to: u64) -> u32 {
        if self.halt.is_some() {
            return 1;
        }
        self.scs.pending |= bus.irq_lines() << 16 & !self.scs.active;
        if let Some(kind) = self.sleep {
            if !self.wakes(kind) {
                let to = match self.scs.systick.cycles_to_interrupt() {
                    Some(t) => sleep_to.min(self.cycles + t),
                    None => sleep_to,
                };
                let n = to.saturating_sub(self.cycles).clamp(1, 1 << 20) as u32;
                self.tick(n);
                return n;
            }
            self.sleep = None;
        }
        if let Some((e, p)) = self.scs.highest_pending() {
            if self.scs.group(p) < self.execution_priority() {
                let ret = self.pc;
                self.take_exception(bus, e, ret);
                let n = self.entry_cycles();
                self.tick(n);
                return n;
            }
        }
        self.extra = 0;
        let n = match self.execute(bus) {
            Ok(()) => {
                self.pc = self.npc;
                if let Some(r) = self.exc_return.take() {
                    if let Err(f) = self.exception_return(bus, r) {
                        self.fault(bus, f);
                    }
                }
                1 + self.extra
            }
            Err(f) => {
                self.exc_return = None;
                self.fault(bus, f);
                self.entry_cycles()
            }
        };
        self.tick(n);
        n
    }

    /// Advance the core's timers by `n` cycles.
    fn tick(&mut self, n: u32) {
        self.cycles += u64::from(n);
        if self.scs.systick.advance(n) {
            self.scs.pending |= 1 << SYSTICK;
        }
    }

    fn execute<B: Bus>(&mut self, bus: &mut B) -> Result<(), Fault> {
        let pc = self.pc;
        let h1 = u32::from(bus.fetch(pc).ok_or(Fault::Fetch)?);
        let wide = h1 >> 11 >= 0b11101;
        let h2 = if wide {
            u32::from(bus.fetch(pc.wrapping_add(2)).ok_or(Fault::Fetch)?)
        } else {
            0
        };
        self.npc = pc.wrapping_add(if wide { 4 } else { 2 });
        let it = self.it;
        let pass = it & 0xf == 0 || self.cond(it >> 4);
        let r = if !pass {
            Ok(())
        } else if wide {
            self.exec32(bus, h1, h2)
        } else {
            self.exec16(bus, h1)
        };
        // Advance ITSTATE unless this was the IT instruction itself.
        if it & 0xf != 0 && self.it == it {
            self.it = if it & 7 == 0 {
                0
            } else {
                it & 0xe0 | (it << 1) & 0x1f
            };
        }
        r
    }

    // ---- exceptions ------------------------------------------------------

    /// Current execution priority (B1.5.4); 256 is thread mode unmasked.
    pub(crate) fn execution_priority(&self) -> i32 {
        let mut p = 256;
        let mut bits = self.scs.active;
        while bits != 0 {
            let e = bits.trailing_zeros();
            bits &= bits - 1;
            p = p.min(self.scs.group(self.scs.priority(e)));
        }
        if self.basepri != 0 {
            p = p.min(self.scs.group(self.basepri as i32));
        }
        if self.primask {
            p = p.min(0);
        }
        if self.faultmask {
            p = p.min(-1);
        }
        p
    }

    /// Whether the sleep ends (B1.5.18, B1.5.19): a pending exception that
    /// would preempt ends either kind (PRIMASK does not stop it); the event
    /// register and SEVONPEND end only WFE.
    fn wakes(&mut self, kind: Sleep) -> bool {
        let wfe = kind == Sleep::Wfe;
        if wfe && self.event {
            self.event = false;
            return true;
        }
        let Some((_, p)) = self.scs.highest_pending() else {
            return false;
        };
        let mut limit = 256;
        let mut bits = self.scs.active;
        while bits != 0 {
            let e = bits.trailing_zeros();
            bits &= bits - 1;
            limit = limit.min(self.scs.group(self.scs.priority(e)));
        }
        if self.basepri != 0 {
            limit = limit.min(self.scs.group(self.basepri as i32));
        }
        self.scs.group(p) < limit || wfe && self.scs.scr & 0x10 != 0
    }

    /// WFI: sleep until an interrupt.
    pub(crate) fn wfi(&mut self) {
        self.sleep = Some(Sleep::Wfi);
    }

    /// WFE: sleep unless the event register is set.
    pub(crate) fn wfe(&mut self) {
        if self.event {
            self.event = false;
        } else {
            self.sleep = Some(Sleep::Wfe);
        }
    }

    pub(crate) fn sev(&mut self) {
        self.event = true;
    }

    /// SVC: the exception is taken at once (or escalates).
    pub(crate) fn svc(&mut self) {
        self.scs.pending |= 1 << SVCALL;
        if self.scs.group(self.scs.priority(SVCALL)) >= self.execution_priority() {
            self.scs.pending &= !(1 << SVCALL);
            self.scs.hfsr |= 1 << 30;
            self.scs.pending |= 1 << HARDFAULT;
        }
    }

    /// Take a synchronous fault: its own handler if enabled and allowed,
    /// otherwise HardFault; a fault at HardFault priority locks up.
    fn fault<B: Bus>(&mut self, bus: &mut B, f: Fault) {
        let (e, status, reason) = match f {
            Fault::Usage(bits) => (USAGEFAULT, bits, usage_reason(bits)),
            Fault::Bus(addr) => {
                self.scs.bfar = addr;
                (
                    BUSFAULT,
                    1 << 9 | 1 << 15,
                    format!("bus error at 0x{addr:08x}"),
                )
            }
            Fault::Fetch => (
                BUSFAULT,
                1 << 8,
                format!("instruction fetch from 0x{:08x}", self.pc),
            ),
        };
        self.scs.cfsr |= status;
        let here = self.execution_priority();
        let own = self.scs.can_take(e) && self.scs.group(self.scs.priority(e)) < here;
        let e = if own {
            e
        } else {
            if here <= -1 {
                self.halt = Some(Halt::Lockup {
                    pc: self.pc,
                    reason,
                });
                return;
            }
            self.scs.hfsr |= 1 << 30;
            HARDFAULT
        };
        let ret = self.pc;
        self.take_exception(bus, e, ret);
    }

    /// Exception entry (B1.5.6): stack the frame, switch to handler mode
    /// and jump to the vector.
    fn take_exception<B: Bus>(&mut self, bus: &mut B, e: u32, ret: u32) {
        let fp_frame = self.is_m4 && self.control & 4 != 0;
        let size = if fp_frame { 0x68 } else { 0x20 };
        let sp = self.r[13];
        let force8 = self.scs.ccr & 0x200 != 0 || fp_frame;
        let mut frame = sp.wrapping_sub(size);
        let mut xpsr = self.xpsr();
        if force8 && frame & 4 != 0 {
            frame &= !7;
            xpsr |= 1 << 9;
        }
        let mut words = vec![
            self.r[0], self.r[1], self.r[2], self.r[3], self.r[12], self.r[14], ret, xpsr,
        ];
        if fp_frame {
            words.extend_from_slice(&self.fpu.s[..16]);
            words.extend_from_slice(&[self.fpu.fpscr, 0]);
        }
        for (k, w) in words.iter().enumerate() {
            if self.write_aligned(bus, frame + 4 * k as u32, *w).is_err() {
                self.halt = Some(Halt::Lockup {
                    pc: self.pc,
                    reason: format!(
                        "stack overflow: no memory at SP 0x{frame:08x} for an exception frame"
                    ),
                });
                return;
            }
        }
        self.r[13] = frame;
        let thread = self.ipsr == 0;
        let mut lr = if fp_frame { 0xffff_ffe1 } else { 0xffff_fff1 };
        if thread {
            lr |= 8;
            if self.psp_active {
                lr |= 4;
            }
        }
        self.use_psp(false);
        self.r[14] = lr;
        self.ipsr = e;
        self.scs.active |= 1 << e;
        self.scs.pending &= !(1 << e);
        self.control &= !4;
        self.it = 0;
        self.exclusive = false;
        self.event = true;
        let vector = self.scs.vtor.wrapping_add(4 * e);
        let target = bus.read(vector, 4).unwrap_or(0);
        if target & 1 == 0 {
            self.halt = Some(Halt::Lockup {
                pc: self.pc,
                reason: format!(
                    "exception {e} has no handler (vector 0x{target:08x} at 0x{vector:08x})"
                ),
            });
            return;
        }
        self.pc = target & !1;
    }

    /// Exception return (B1.5.8).
    fn exception_return<B: Bus>(&mut self, bus: &mut B, exc: u32) -> Result<(), Fault> {
        if !matches!(exc & 0xf, 1 | 9 | 0xd) || (exc & 0x10 == 0 && !self.is_m4) {
            return Err(Fault::Usage(INVPC));
        }
        let e = self.ipsr;
        self.scs.active &= !(1 << e);
        if e != NMI {
            self.faultmask = false;
        }
        let to_thread = exc & 8 != 0;
        let psp = exc & 4 != 0 && to_thread;
        let fp_frame = exc & 0x10 == 0;
        self.use_psp(psp);
        let frame = self.r[13];
        let mut words = [0u32; 26];
        let n = if fp_frame { 26 } else { 8 };
        for (k, w) in words.iter_mut().enumerate().take(n) {
            *w = self.read_aligned(bus, frame + 4 * k as u32)?;
        }
        let xpsr = words[7];
        self.r[..4].copy_from_slice(&words[..4]);
        self.r[12] = words[4];
        self.r[14] = words[5];
        self.pc = words[6] & !1;
        if fp_frame {
            self.fpu.s[..16].copy_from_slice(&words[8..24]);
            self.fpu.fpscr = words[24];
        }
        let mut sp = frame + if fp_frame { 0x68 } else { 0x20 };
        if xpsr & 1 << 9 != 0 {
            sp |= 4;
        }
        self.r[13] = sp;
        self.set_apsr(xpsr, true, true);
        self.it = (xpsr >> 25 & 3) | (xpsr >> 10 & 0x3f) << 2;
        self.ipsr = if to_thread { 0 } else { xpsr & 0x1ff };
        if to_thread {
            self.control = self.control & !2 | u32::from(psp) << 1;
        }
        if self.is_m4 {
            self.control = self.control & !4 | u32::from(fp_frame) << 2;
        }
        self.exclusive = false;
        self.event = true;
        // SLEEPONEXIT sleeps as WFI does: the event just set must not wake it.
        if to_thread && self.scs.scr & 2 != 0 {
            self.sleep = Some(Sleep::Wfi);
        }
        Ok(())
    }

    // ---- special registers (MRS / MSR) ------------------------------------

    pub(crate) fn mrs(&self, sysm: u32) -> u32 {
        let x = self.xpsr();
        match sysm {
            0..=7 => {
                let mut v = 0;
                if sysm & 1 != 0 {
                    v |= self.ipsr;
                }
                if sysm & 4 == 0 {
                    v |= x & 0xf80f_0000;
                }
                v
            }
            8 => self.sp_of(false),
            9 => self.sp_of(true),
            16 => u32::from(self.primask),
            17 | 18 => self.basepri,
            19 => u32::from(self.faultmask),
            20 => self.control & if self.is_m4 { 7 } else { 3 },
            _ => 0,
        }
    }

    pub(crate) fn msr(&mut self, sysm: u32, mask: u32, v: u32) {
        match sysm {
            0..=3 => self.set_apsr(v, mask & 2 != 0, mask & 1 != 0),
            _ if !self.privileged() => {}
            8 => self.set_sp_of(false, v),
            9 => self.set_sp_of(true, v),
            16 => self.primask = v & 1 != 0,
            17 => self.basepri = v & u32::from(self.scs.prio_mask),
            18 => {
                let b = v & u32::from(self.scs.prio_mask);
                if b != 0 && (b < self.basepri || self.basepri == 0) {
                    self.basepri = b;
                }
            }
            19 => {
                if self.execution_priority() > -1 {
                    self.faultmask = v & 1 != 0;
                }
            }
            20 => {
                self.control = self.control & !1 | v & 1;
                if self.ipsr == 0 {
                    self.control = self.control & !2 | v & 2;
                    self.use_psp(v & 2 != 0);
                }
                if self.is_m4 {
                    self.control = self.control & !4 | v & 4;
                }
            }
            _ => {}
        }
    }
}

/// The word and bit a bit-band alias address stands for.
fn bitband(addr: u32) -> (u32, u32) {
    let region = addr & 0xf000_0000;
    let offset = addr & 0x01ff_ffff;
    (region | (offset >> 5) & !3, offset >> 2 & 31)
}

fn usage_reason(bits: u32) -> String {
    match bits {
        UNDEFINSTR => "undefined instruction".into(),
        INVSTATE => "branch to an address without the Thumb bit".into(),
        INVPC => "bad exception return".into(),
        NOCP => "FPU instruction with the FPU off (CPACR)".into(),
        UNALIGNED => "unaligned access".into(),
        DIVBYZERO => "division by zero".into(),
        _ => "usage fault".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::{bitband, Bus, Cpu};

    /// Flash at 0 and RAM at 0x2000_0000.
    struct Mem(Vec<u8>, Vec<u8>);

    impl Mem {
        fn at(&mut self, addr: u32) -> Option<&mut [u8]> {
            match addr {
                0..=0xfff => Some(&mut self.0[addr as usize..]),
                0x2000_0000..=0x2000_0fff => Some(&mut self.1[(addr - 0x2000_0000) as usize..]),
                _ => None,
            }
        }
    }

    impl Bus for Mem {
        fn read(&mut self, addr: u32, size: u32) -> Option<u32> {
            let m = self.at(addr)?;
            Some((0..size as usize).fold(0, |v, k| v | u32::from(m[k]) << (8 * k)))
        }
        fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()> {
            let m = self.at(addr)?;
            for (k, b) in m.iter_mut().take(size as usize).enumerate() {
                *b = (value >> (8 * k)) as u8;
            }
            Some(())
        }
        fn fetch(&mut self, addr: u32) -> Option<u16> {
            self.read(addr, 2).map(|v| v as u16)
        }
        fn irq_lines(&self) -> u128 {
            0
        }
    }

    /// Thread `loop: <wait>; adds r0, #1; b loop`, a SysTick handler
    /// `adds r4, #1; bx lr` and SysTick every 100 cycles. Returns the
    /// thread's count (r0) after `n` interrupts (r4), once the core sleeps.
    fn run_sleep_loop(wait: u16, scr: u32, n: u32) -> u32 {
        let mut flash = vec![0; 0x1000];
        let mut put = |at: usize, w: &[u16]| {
            for (k, h) in w.iter().enumerate() {
                flash[at + 2 * k..at + 2 * k + 2].copy_from_slice(&h.to_le_bytes());
            }
        };
        put(0, &[0x1000, 0x2000, 0x41, 0]);
        put(0x3c, &[0x81, 0]);
        put(0x40, &[wait, 0x3001, 0xe7fc]);
        put(0x80, &[0x3401, 0x4770]);
        let mut bus = Mem(flash, vec![0; 0x1000]);
        let mut cpu = Cpu::new(super::Core::M3, 32, 0);
        cpu.reset(&mut bus);
        cpu.scs.scr = scr;
        cpu.scs.systick.ctrl = 7;
        cpu.scs.systick.load = 99;
        while cpu.r[4] < n {
            cpu.step(&mut bus, u64::MAX);
        }
        while cpu.sleep.is_none() {
            cpu.step(&mut bus, u64::MAX);
        }
        assert_eq!(cpu.r[4], n);
        cpu.r[0]
    }

    const WFI: u16 = 0xbf30;
    const WFE: u16 = 0xbf20;

    #[test]
    fn sleep_on_exit_never_returns_to_the_thread() {
        assert_eq!(run_sleep_loop(WFI, 2, 5), 0);
    }

    #[test]
    fn wfi_loop_runs_once_per_interrupt() {
        assert_eq!(run_sleep_loop(WFI, 0, 5), 5);
    }

    #[test]
    fn wfe_loop_also_wakes_on_the_exception_return_event() {
        // The event set by the exception return ends the next WFE at once.
        assert_eq!(run_sleep_loop(WFE, 0, 5), 10);
    }

    #[test]
    fn bit_band_aliases() {
        // GPIOC ODR bit 13: 0x4001100C -> 0x42000000 + 0x1100C*32 + 13*4.
        assert_eq!(bitband(0x4222_01b4), (0x4001_100c, 13));
        assert_eq!(bitband(0x2200_0004), (0x2000_0000, 1));
    }
}
