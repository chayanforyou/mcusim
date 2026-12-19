//! The windowed register option (Xtensa ISA Reference Manual, 4.7.1): 64
//! physical registers seen 16 at a time from WINDOWBASE (in units of 4),
//! WINDOWSTART marking the frames that hold live registers, and the window
//! overflow / underflow exceptions that spill and reload them.
//!
//! Overflow is checked at ENTRY for the whole new frame (16 registers), and
//! before any other instruction for the highest address register its
//! fields could name, as the hardware does for the registers it uses (an
//! over-estimate only spills a live frame early, which RETW's underflow
//! undoes). Code that spills every frame on purpose (ESP-IDF's
//! SPILL_ALL_WINDOWS: ROTW and a12 accesses) relies on the latter.

use crate::bus::Bus;
use crate::cpu::{Cause, Cpu, Exc, PS_CALLINC_SHIFT, PS_EXCM, PS_OWB_SHIFT, PS_WOE};

impl Cpu {
    /// Set WINDOWBASE: write the current window back and load the new one.
    pub(crate) fn rotate(&mut self, wb: u32) {
        let base = (self.wb * 4) as usize;
        for k in 0..16 {
            self.ar[(base + k) & 63] = self.a[k];
        }
        self.wb = wb & 15;
        let base = (self.wb * 4) as usize;
        for k in 0..16 {
            self.a[k] = self.ar[(base + k) & 63];
        }
    }

    pub(crate) fn ws_bit(&self, unit: u32) -> bool {
        self.ws >> (unit & 15) & 1 != 0
    }

    /// CALL4/8/12 and CALLX4/8/12: return address and window increment
    /// in a(4n), PS.CALLINC = n.
    pub(crate) fn call_windowed(&mut self, n: u32, next: u32) {
        self.a[(n * 4) as usize] = n << 30 | next & 0x3fff_ffff;
        self.ps = self.ps & !(3 << PS_CALLINC_SHIFT) | n << PS_CALLINC_SHIFT;
    }

    /// ENTRY as, imm: rotate by PS.CALLINC and allocate the stack frame,
    /// or take a window overflow exception first (its vector is returned).
    pub(crate) fn entry(&mut self, s: usize, frame: u32) -> Option<u32> {
        let callinc = self.ps >> PS_CALLINC_SHIFT & 3;
        if self.ps & PS_WOE != 0 && self.ps & PS_EXCM == 0 {
            if let Some(n) = (1..=callinc + 3).find(|&n| self.ws_bit(self.wb + n)) {
                return Some(self.overflow(n));
            }
        }
        let sp = self.a[s].wrapping_sub(frame);
        self.rotate(self.wb + callinc);
        self.a[s] = sp;
        self.ws |= 1 << self.wb;
        None
    }

    /// Window overflow: spill the live frame `n` units above WINDOWBASE.
    /// The handler runs in that frame and returns with RFWO to retry.
    pub(crate) fn overflow(&mut self, n: u32) -> u32 {
        let owb = self.wb;
        // The frame's size: the distance to the next live frame.
        let size = (1..16)
            .find(|&d| self.ws_bit(owb + n + d))
            .unwrap_or(3)
            .min(3);
        self.rotate(owb + n);
        self.ps = self.ps & !(15 << PS_OWB_SHIFT) | owb << PS_OWB_SHIFT | PS_EXCM;
        self.epc[1] = self.pc;
        self.vecbase + self.cfg.window[size as usize - 1]
    }

    /// The window overflow vector to take before an instruction that uses
    /// registers up to a`n`, if a live frame holds any of a4..=a`n`.
    pub(crate) fn overflow_for(&mut self, n: usize) -> Option<u32> {
        if n < 4 || self.ps & PS_WOE == 0 || self.ps & PS_EXCM != 0 {
            return None;
        }
        let k = (1..=n as u32 / 4).find(|&k| self.ws_bit(self.wb + k))?;
        Some(self.overflow(k))
    }

    /// The highest address register instruction `insn` (major opcode
    /// `op0`, fields r, s, t) may name; an over-estimate for formats whose
    /// fields are sometimes immediates or special register numbers.
    pub(crate) fn highest_reg(op0: u32, insn: u32, r: usize, s: usize, t: usize) -> usize {
        match op0 {
            // QRST (RRR and friends), MAC16, ADD.N.
            0 | 4 | 10 => r.max(s).max(t),
            // L32R: at only.
            1 => t,
            // LSAI / RRI8, branches on two registers, L32I.N / S32I.N,
            // MOV.N and friends.
            2 | 7 | 8 | 9 | 13 => s.max(t),
            // LSCI (FP loads / stores: as only).
            3 => s,
            // CALL: none.
            5 => 0,
            // SI: J has none; ENTRY checks its own frame; BZ / BI0 / BI1,
            // LOOP use as.
            6 => match (insn >> 4 & 3, insn >> 6 & 3) {
                (0, _) | (3, 0) => 0,
                _ => s,
            },
            // ADDI.N.
            11 => r.max(s),
            // MOVI.N / BEQZ.N / BNEZ.N.
            12 => s,
            _ => 0,
        }
    }

    /// RETW / RETW.N: return to the caller's window, or take a window
    /// underflow exception to reload it (the handler returns with RFWU,
    /// and RETW runs again).
    pub(crate) fn retw(&mut self) -> Result<u32, Exc> {
        let n = self.a[0] >> 30;
        if n == 0 {
            return Err(Exc(Cause::IllegalInstruction, 0));
        }
        let target = self.pc & 0xc000_0000 | self.a[0] & 0x3fff_ffff;
        let owb = self.wb;
        self.rotate(owb.wrapping_sub(n));
        if self.ws_bit(self.wb) {
            self.ws &= !(1 << owb);
            Ok(target)
        } else {
            self.ps = self.ps & !(15 << PS_OWB_SHIFT) | owb << PS_OWB_SHIFT | PS_EXCM;
            self.epc[1] = self.pc;
            Ok(self.vecbase + self.cfg.window[2 + n as usize])
        }
    }

    /// RFWO (`underflow` false) / RFWU: mark the frame spilled / reloaded,
    /// go back to PS.OWB and EPC1.
    pub(crate) fn rfw(&mut self, underflow: bool) -> u32 {
        if underflow {
            self.ws |= 1 << self.wb;
        } else {
            self.ws &= !(1 << self.wb);
        }
        self.rotate(self.ps >> PS_OWB_SHIFT & 15);
        self.ps &= !PS_EXCM;
        self.epc[1]
    }

    /// MOVSP at, as: an Alloca exception when the caller's frame is spilled
    /// (no live frame in the three units below).
    pub(crate) fn movsp(&mut self, t: usize, s: usize) -> Result<(), Exc> {
        if self.cfg.windowed && (1..=3).all(|k| !self.ws_bit(self.wb.wrapping_sub(k))) {
            return Err(Exc(Cause::Alloca, 0));
        }
        self.a[t] = self.a[s];
        Ok(())
    }

    /// L32E / S32E (window exception handlers): offset -64..-4.
    pub(crate) fn l32e_s32e(
        &mut self,
        bus: &mut dyn Bus,
        store: bool,
        r: usize,
        s: usize,
        t: usize,
    ) -> Result<(), Exc> {
        let addr = self.a[s].wrapping_add(((r as i32 - 16) * 4) as u32);
        if store {
            self.store(bus, addr, 4, self.a[t])
        } else {
            self.a[t] = self.load(bus, addr, 4)?;
            Ok(())
        }
    }
}
