//! The FPv4-SP floating-point unit of the Cortex-M4F: S0–S31 (D0–D15 for
//! transfers), FPSCR and the VFP instructions (Architecture Reference
//! Manual, A6 and A7.7). Arithmetic rounds to nearest; the FPSCR rounding
//! mode applies to float-to-integer conversions only, and exception flags,
//! flush-to-zero and default-NaN mode are not modelled.

use crate::bus::Bus;
use crate::cpu::{Cpu, Fault, NOCP, UNDEFINSTR};

/// FPU registers.
#[derive(Debug, Clone, Default)]
pub(crate) struct Fpu {
    pub s: [u32; 32],
    pub fpscr: u32,
}

type R = Result<(), Fault>;

const UNDEF: Fault = Fault::Usage(UNDEFINSTR);

fn to_f32(v: u32) -> f32 {
    f32::from_bits(v)
}

impl Cpu {
    /// A coprocessor instruction: CP10/CP11 are the FPU, others fault.
    pub(crate) fn coprocessor<B: Bus>(&mut self, b: &mut B, h1: u32, h2: u32) -> R {
        let cp = h2 >> 8 & 15;
        if !self.is_m4 || cp & 0xe != 0xa || h1 >> 12 != 0xe || self.scs.cpacr >> 20 & 0xf != 0xf {
            return Err(Fault::Usage(NOCP));
        }
        if self.scs.fpccr >> 31 != 0 {
            self.control |= 4;
        }
        let dbl = cp == 11;
        if h1 >> 9 & 7 == 0b110 {
            self.vfp_load_store(b, h1, h2, dbl)
        } else if h1 >> 8 & 15 == 0b1110 {
            if h2 & 0x10 == 0 {
                if dbl {
                    return Err(UNDEF);
                }
                self.vfp_data(h1, h2)
            } else {
                self.vfp_transfer(h1, h2, dbl)
            }
        } else {
            Err(UNDEF)
        }
    }

    fn vfp_load_store<B: Bus>(&mut self, bus: &mut B, h1: u32, h2: u32, double: bool) -> R {
        let opc = h1 >> 4 & 31;
        let base_reg = h1 & 15;
        let dbit = h1 >> 6 & 1;
        let vd = h2 >> 12 & 15;
        let first = if double {
            2 * (dbit << 4 | vd)
        } else {
            vd << 1 | dbit
        } as usize;
        let imm8 = h2 & 0xff;
        if opc & 0b11110 == 0b00100 {
            // VMOV between two core registers and two singles / a double.
            let t = h2 >> 12;
            let t2 = h1 & 15;
            let m = if double {
                2 * ((h2 >> 5 & 1) << 4 | h2 & 15)
            } else {
                (h2 & 15) << 1 | h2 >> 5 & 1
            } as usize;
            if m + 1 >= 32 {
                return Err(UNDEF);
            }
            if h1 & 0x10 != 0 {
                self.set(t, self.fpu.s[m]);
                self.set(t2, self.fpu.s[m + 1]);
            } else {
                self.fpu.s[m] = self.reg(t);
                self.fpu.s[m + 1] = self.reg(t2);
            }
            return Ok(());
        }
        let pre_indexed = h1 & 0x100 != 0;
        let add_offset = h1 & 0x80 != 0;
        let write_back = h1 & 0x20 != 0;
        let load = h1 & 0x10 != 0;
        let (addr, words, wb) = if pre_indexed && !write_back {
            // VLDR / VSTR.
            let base = if base_reg == 15 {
                self.reg(15) & !3
            } else {
                self.reg(base_reg)
            };
            let off = imm8 * 4;
            let addr = if add_offset {
                base.wrapping_add(off)
            } else {
                base.wrapping_sub(off)
            };
            (addr, if double { 2 } else { 1 }, None)
        } else if !pre_indexed && add_offset || pre_indexed && !add_offset && write_back {
            let base = self.reg(base_reg);
            let size = imm8 * 4;
            let (addr, end) = if pre_indexed {
                (base.wrapping_sub(size), base.wrapping_sub(size))
            } else {
                (base, base.wrapping_add(size))
            };
            (addr, imm8 as usize, write_back.then_some(end))
        } else {
            return Err(UNDEF);
        };
        if first + words > 32 {
            return Err(UNDEF);
        }
        for k in 0..words {
            let a = addr.wrapping_add(4 * k as u32);
            if load {
                self.fpu.s[first + k] = self.read_aligned(bus, a)?;
            } else {
                self.write_aligned(bus, a, self.fpu.s[first + k])?;
            }
        }
        if let Some(end) = wb {
            self.set(base_reg, end);
        }
        self.extra += words as u32;
        Ok(())
    }

    fn vfp_transfer(&mut self, h1: u32, h2: u32, dbl: bool) -> R {
        let t = h2 >> 12;
        let to_core = h1 & 0x10 != 0;
        if dbl {
            // VMOV.32 Dd[x], Rt / Rt, Dn[x].
            let d = ((h2 >> 7 & 1) << 4 | h1 & 15) as usize;
            let k = 2 * d + (h1 >> 5 & 1) as usize;
            if h1 >> 6 & 3 != 0 || h2 >> 5 & 3 != 0 || k >= 32 {
                return Err(UNDEF);
            }
            if to_core {
                self.set(t, self.fpu.s[k]);
            } else {
                self.fpu.s[k] = self.reg(t);
            }
            return Ok(());
        }
        match h1 >> 5 & 7 {
            0 => {
                let n = ((h1 & 15) << 1 | h2 >> 7 & 1) as usize;
                if to_core {
                    self.set(t, self.fpu.s[n]);
                } else {
                    self.fpu.s[n] = self.reg(t);
                }
                Ok(())
            }
            7 if h1 & 15 == 1 => {
                if to_core {
                    if t == 15 {
                        let v = self.fpu.fpscr;
                        self.set_apsr(v, true, false);
                        self.q = self.q && v >> 27 & 1 != 0;
                    } else {
                        self.set(t, self.fpu.fpscr);
                    }
                } else {
                    self.fpu.fpscr = self.reg(t) & 0xf7c0_009f;
                }
                Ok(())
            }
            _ => Err(UNDEF),
        }
    }

    fn vfp_data(&mut self, h1: u32, h2: u32) -> R {
        let d = ((h2 >> 12 & 15) << 1 | h1 >> 6 & 1) as usize;
        let n = ((h1 & 15) << 1 | h2 >> 7 & 1) as usize;
        let m = ((h2 & 15) << 1 | h2 >> 5 & 1) as usize;
        let op = h2 & 0x40 != 0;
        let (fd, fnn, fm) = (
            to_f32(self.fpu.s[d]),
            to_f32(self.fpu.s[n]),
            to_f32(self.fpu.s[m]),
        );
        let r = match h1 >> 4 & 0xb {
            0b0000 => {
                self.extra += 2;
                let p = fnn * fm;
                if op {
                    fd - p
                } else {
                    fd + p
                }
            }
            0b0001 => {
                self.extra += 2;
                let p = fnn * fm;
                if op {
                    -fd - p
                } else {
                    -fd + p
                }
            }
            0b0010 => {
                if op {
                    -(fnn * fm)
                } else {
                    fnn * fm
                }
            }
            0b0011 => {
                if op {
                    fnn - fm
                } else {
                    fnn + fm
                }
            }
            0b1000 if !op => {
                self.extra += 13;
                fnn / fm
            }
            0b1001 => {
                self.extra += 2;
                if op {
                    (-fnn).mul_add(fm, -fd)
                } else {
                    fnn.mul_add(fm, -fd)
                }
            }
            0b1010 => {
                self.extra += 2;
                if op {
                    (-fnn).mul_add(fm, fd)
                } else {
                    fnn.mul_add(fm, fd)
                }
            }
            0b1011 => return self.vfp_other(h1, h2, d, m),
            _ => return Err(UNDEF),
        };
        self.fpu.s[d] = r.to_bits();
        Ok(())
    }

    fn vfp_other(&mut self, h1: u32, h2: u32, d: usize, m: usize) -> R {
        let opc2 = h1 & 15;
        let opc3 = h2 >> 6 & 3;
        let sm = self.fpu.s[m];
        if opc3 & 1 == 0 {
            // VMOV immediate (VFPExpandImm).
            let imm8 = opc2 << 4 | h2 & 15;
            let b6 = imm8 >> 6 & 1;
            self.fpu.s[d] = (imm8 >> 7) << 31
                | (b6 ^ 1) << 30
                | if b6 != 0 { 0x1f << 25 } else { 0 }
                | (imm8 >> 4 & 3) << 23
                | (imm8 & 15) << 19;
            return Ok(());
        }
        let top = opc3 & 2 != 0;
        match opc2 {
            0b0000 => self.fpu.s[d] = if top { sm & 0x7fff_ffff } else { sm },
            0b0001 => {
                if top {
                    self.extra += 13;
                    self.fpu.s[d] = to_f32(sm).sqrt().to_bits();
                } else {
                    self.fpu.s[d] = sm ^ 0x8000_0000;
                }
            }
            0b0010 => {
                // VCVTB / VCVTT half to single.
                let h = if top {
                    self.fpu.s[m] >> 16
                } else {
                    self.fpu.s[m]
                } & 0xffff;
                self.fpu.s[d] = half_to_single(h);
            }
            0b0011 => {
                let h = single_to_half(sm);
                let shift = if top { 16 } else { 0 };
                self.fpu.s[d] = self.fpu.s[d] & !(0xffff << shift) | h << shift;
            }
            0b0100 | 0b0101 => {
                let a = to_f32(self.fpu.s[d]);
                let b = if opc2 & 1 != 0 { 0.0 } else { to_f32(sm) };
                let nzcv = if a.is_nan() || b.is_nan() {
                    0b0011
                } else if a == b {
                    0b0110
                } else if a < b {
                    0b1000
                } else {
                    0b0010
                };
                self.fpu.fpscr = self.fpu.fpscr & 0x0fff_ffff | nzcv << 28;
            }
            0b1000 => {
                let v = if top { sm as i32 as f32 } else { sm as f32 };
                self.fpu.s[d] = v.to_bits();
            }
            0b1010 | 0b1011 | 0b1110 | 0b1111 => {
                // Fixed point: the operand is Sd itself.
                let to_fixed = opc2 & 4 != 0;
                let unsigned = opc2 & 1 != 0;
                let size = if h2 & 0x80 != 0 { 32 } else { 16 };
                let imm = (h2 & 15) << 1 | h2 >> 5 & 1;
                let frac = size - imm as i32;
                let scale = 2f64.powi(frac);
                let x = self.fpu.s[d];
                self.fpu.s[d] = if to_fixed {
                    let v = (f64::from(to_f32(x)) * scale).trunc();
                    match (unsigned, size) {
                        (true, 32) => v as u32,
                        (false, 32) => v as i32 as u32,
                        (true, _) => v.clamp(0.0, 65535.0) as u32,
                        (false, _) => v.clamp(-32768.0, 32767.0) as i32 as u32 & 0xffff,
                    }
                } else {
                    let raw = match (unsigned, size) {
                        (true, 32) => f64::from(x),
                        (false, 32) => f64::from(x as i32),
                        (true, _) => f64::from(x & 0xffff),
                        (false, _) => f64::from(x as i16),
                    };
                    ((raw / scale) as f32).to_bits()
                };
            }
            0b1100 | 0b1101 => {
                let x = f64::from(to_f32(sm));
                let x = if top {
                    x.trunc()
                } else {
                    match self.fpu.fpscr >> 22 & 3 {
                        0 => x.round_ties_even(),
                        1 => x.ceil(),
                        2 => x.floor(),
                        _ => x.trunc(),
                    }
                };
                self.fpu.s[d] = if opc2 & 1 != 0 {
                    x as i32 as u32
                } else {
                    x as u32
                };
            }
            _ => return Err(UNDEF),
        }
        Ok(())
    }
}

/// IEEE half (binary16) to single.
fn half_to_single(h: u32) -> u32 {
    let sign = (h >> 15) << 31;
    let exp = h >> 10 & 0x1f;
    let man = h & 0x3ff;
    let v = match exp {
        0 => (man as f32) * 2f32.powi(-24),
        0x1f if man == 0 => f32::INFINITY,
        0x1f => f32::NAN,
        _ => (1.0 + man as f32 / 1024.0) * 2f32.powi(exp as i32 - 15),
    };
    sign | v.to_bits() & 0x7fff_ffff
}

/// Single to IEEE half, rounding to nearest even.
fn single_to_half(s: u32) -> u32 {
    let sign = (s >> 31) << 15;
    let v = to_f32(s & 0x7fff_ffff);
    if v.is_nan() {
        return sign | 0x7e00;
    }
    if v >= 65520.0 {
        return sign | 0x7c00;
    }
    if v < 2f32.powi(-14) {
        // Subnormal: units of 2^-24.
        return sign | (v * 2f32.powi(24)).round_ties_even() as u32;
    }
    let e = v.log2().floor() as i32;
    let e = if 2f32.powi(e) > v { e - 1 } else { e };
    let man = (v / 2f32.powi(e) - 1.0) * 1024.0;
    let man = man.round_ties_even() as u32;
    let (e, man) = if man == 1024 { (e + 1, 0) } else { (e, man) };
    if e > 15 {
        return sign | 0x7c00;
    }
    sign | ((e + 15) as u32) << 10 | man
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_precision_round_trips() {
        for v in [
            0.0f32,
            1.0,
            -2.5,
            65504.0,
            6.1035156e-5,
            5.9604645e-8,
            0.333,
        ] {
            let h = single_to_half(v.to_bits());
            let back = to_f32(half_to_single(h));
            assert!(
                (back - v).abs() <= v.abs() * 1e-3 + 1e-7,
                "{v} -> {h:04x} -> {back}"
            );
        }
        assert_eq!(single_to_half(1.0f32.to_bits()), 0x3c00);
        assert_eq!(single_to_half((-2.0f32).to_bits()), 0xc000);
    }
}
