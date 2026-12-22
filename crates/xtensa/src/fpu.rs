//! The single-precision floating-point coprocessor of the ESP32 (LX6,
//! coprocessor 0). Arithmetic rounds to nearest even (FCR's rounding mode
//! and FSR's flags are not modelled).
//!
//! The divide / square-root helper instructions (DIV0, SQRT0, NEXP01,
//! MKDADJ, MKSADJ, ADDEXP, ADDEXPM, DIVN) are used only in fixed sequences
//! (libgcc's `__divsf3` and `__ieee754_sqrtf`). Their bit-level hardware
//! results are not documented to us; they are modelled so that those
//! sequences give the correctly rounded IEEE result (assumed):
//! NEXP01 negates and scales to an exponent of 0 or 1 (keeping its
//! parity), DIV0 / SQRT0 return the exact reciprocal / reciprocal square
//! root of that, MKDADJ / MKSADJ return 2^k (the exponent to put back) or
//! the special result (zero, infinity, NaN), ADDEXP / ADDEXPM scale by it,
//! and DIVN adds the final correction with one rounding. Registers hold
//! f64 so the scaled intermediates keep their range.

use crate::bus::Bus;
use crate::cpu::{Cause, Cpu, Exc};

/// f64 result rounded to single precision.
fn round_to_f32(x: f64) -> f64 {
    f64::from(x as f32)
}

/// Unbiased exponent of a finite non-zero value (f64 holds f32 subnormals
/// as normal numbers).
fn exponent(x: f64) -> i32 {
    ((x.to_bits() >> 52 & 0x7ff) as i32) - 1023
}

fn special(x: f64) -> bool {
    !x.is_finite() || x == 0.0
}

/// The even part of the exponent (so that x / 2^e is in [1, 4)).
fn even_exponent(x: f64) -> i32 {
    let e = exponent(x);
    e - e.rem_euclid(2)
}

/// NEXP01: -x scaled to an exponent of 0 or 1 (-1 for specials).
fn nexp01(x: f64) -> f64 {
    if special(x) {
        -1.0
    } else {
        -x * 2f64.powi(-even_exponent(x))
    }
}

/// Integer value of an `f32` conversion with saturation (NaN: positive).
fn saturate(x: f64, lo: f64, hi: f64) -> i64 {
    if x.is_nan() {
        hi as i64
    } else {
        x.clamp(lo, hi) as i64
    }
}

impl Cpu {
    fn cp0(&self) -> Result<(), Exc> {
        if self.other_sr[224] & 1 == 0 {
            Err(Exc(Cause::Coprocessor0Disabled, 0))
        } else {
            Ok(())
        }
    }

    fn fbits(&self, n: usize) -> u32 {
        (self.f[n] as f32).to_bits()
    }

    fn bool_bit(&self, n: usize) -> bool {
        self.br >> n & 1 != 0
    }

    fn set_b(&mut self, n: usize, v: bool) {
        self.br = self.br & !(1 << n) | u32::from(v) << n;
    }

    /// FP0 (op0 0, op1 10).
    pub(crate) fn fp0(&mut self, op2: u32, r: usize, s: usize, t: usize) -> Result<(), Exc> {
        self.cp0()?;
        let (fs, ft) = (self.f[s], self.f[t]);
        let scale = 2f64.powi(t as i32);
        match op2 {
            0 => self.f[r] = round_to_f32(fs + ft),
            1 => self.f[r] = round_to_f32(fs - ft),
            2 => self.f[r] = round_to_f32(fs * ft),
            4 | 6 => self.f[r] = round_to_f32(fs.mul_add(ft, self.f[r])),
            5 => self.f[r] = round_to_f32((-fs).mul_add(ft, self.f[r])),
            7 => {
                // DIVN: ft = 0 marks a special result already in fr.
                self.f[r] = if ft == 0.0 {
                    round_to_f32(self.f[r])
                } else {
                    round_to_f32(fs.mul_add(ft, self.f[r]))
                };
            }
            8..=11 => {
                let x = fs * scale;
                let v = match op2 {
                    8 => x.round_ties_even(),
                    9 => x.trunc(),
                    10 => x.floor(),
                    _ => x.ceil(),
                };
                self.a[r] = saturate(v, -2_147_483_648.0, 2_147_483_647.0) as u32;
            }
            12 => self.f[r] = round_to_f32(f64::from(self.a[s] as i32) / scale),
            13 => self.f[r] = round_to_f32(f64::from(self.a[s]) / scale),
            14 => self.a[r] = saturate((fs * scale).trunc(), 0.0, 4_294_967_295.0) as u32,
            15 => self.fp1op(t, r, s)?,
            _ => return Err(Exc(Cause::IllegalInstruction, 0)),
        }
        Ok(())
    }

    /// FP0 op2 15: one-operand operations, selected by t.
    fn fp1op(&mut self, t: usize, r: usize, s: usize) -> Result<(), Exc> {
        let fs = self.f[s];
        let adj = |x: f64| 2f64.powi(exponent(x));
        self.f[r] = match t {
            0 => fs,
            1 => fs.abs(),
            3 => [0.0, 1.0, 2.0, 0.5].get(s).copied().unwrap_or(0.0),
            4 => {
                self.a[r] = self.fbits(s);
                return Ok(());
            }
            5 => f64::from(f32::from_bits(self.a[s])),
            6 => -fs,
            7 => {
                if special(fs) {
                    1.0
                } else {
                    round_to_f32(-1.0 / nexp01(fs))
                }
            }
            8 => round_to_f32(1.0 / fs),
            9 => {
                if special(fs) {
                    1.0
                } else {
                    round_to_f32(1.0 / (-nexp01(fs)).abs().sqrt())
                }
            }
            10 => round_to_f32(1.0 / fs.sqrt()),
            11 => nexp01(fs),
            12 => {
                // MKSADJ: square root of fs.
                if fs.is_nan() || fs < 0.0 {
                    f64::NAN
                } else if special(fs) {
                    fs
                } else {
                    2f64.powi(even_exponent(fs) / 2)
                }
            }
            13 => {
                // MKDADJ: fr (divisor) and fs (dividend).
                let (a, b) = (fs, self.f[r]);
                let sign = if (a.is_sign_negative()) != (b.is_sign_negative()) {
                    -1.0
                } else {
                    1.0
                };
                if a.is_nan()
                    || b.is_nan()
                    || (a.is_infinite() && b.is_infinite())
                    || (a == 0.0 && b == 0.0)
                {
                    f64::NAN
                } else if a.is_infinite() || b == 0.0 {
                    sign * f64::INFINITY
                } else if a == 0.0 || b.is_infinite() {
                    sign * 0.0
                } else {
                    2f64.powi(even_exponent(a) - even_exponent(b))
                }
            }
            14 => {
                if special(fs) {
                    0.0
                } else {
                    self.f[r] * adj(fs)
                }
            }
            15 => {
                if special(fs) {
                    fs
                } else {
                    self.f[r] * adj(fs)
                }
            }
            _ => return Err(Exc(Cause::IllegalInstruction, 0)),
        };
        Ok(())
    }

    /// FP1 (op0 0, op1 11): compares into BR, conditional moves.
    pub(crate) fn fp1(&mut self, op2: u32, r: usize, s: usize, t: usize) -> Result<(), Exc> {
        self.cp0()?;
        let (x, y) = (self.f[s], self.f[t]);
        let un = x.is_nan() || y.is_nan();
        let c = match op2 {
            1 => un,
            2 => x == y,
            3 => un || x == y,
            4 => x < y,
            5 => un || x < y,
            6 => x <= y,
            7 => un || x <= y,
            8..=13 => {
                let at = self.a[t];
                let take = match op2 {
                    8 => at == 0,
                    9 => at != 0,
                    10 => (at as i32) < 0,
                    11 => (at as i32) >= 0,
                    12 => !self.bool_bit(t),
                    _ => self.bool_bit(t),
                };
                if take {
                    self.f[r] = x;
                }
                return Ok(());
            }
            _ => return Err(Exc(Cause::IllegalInstruction, 0)),
        };
        self.set_b(r, c);
        Ok(())
    }

    /// LSI / SSI / LSIP / SSIP (op0 3, by r) and LSX / SSX / LSXP / SSXP
    /// (op0 0, op1 8, by op2): `offset` is the immediate or a(t).
    pub(crate) fn fp_mem(
        &mut self,
        bus: &mut dyn Bus,
        store: bool,
        post: bool,
        f: usize,
        s: usize,
        offset: u32,
    ) -> Result<(), Exc> {
        self.cp0()?;
        let addr = if post {
            self.a[s]
        } else {
            self.a[s].wrapping_add(offset)
        };
        if store {
            self.store(bus, addr, 4, self.fbits(f))?;
        } else {
            self.f[f] = f64::from(f32::from_bits(self.load(bus, addr, 4)?));
        }
        if post {
            self.a[s] = self.a[s].wrapping_add(offset);
        }
        Ok(())
    }

    /// Boolean operations: ANDB, ANDBC, ORB, ORBC, XORB (op0 0, op1 2).
    pub(crate) fn bool_op(&mut self, op2: u32, r: usize, s: usize, t: usize) {
        let (x, y) = (self.bool_bit(s), self.bool_bit(t));
        let v = match op2 {
            0 => x && y,
            1 => x && !y,
            2 => x || y,
            3 => x || !y,
            _ => x ^ y,
        };
        self.set_b(r, v);
    }

    /// ANY4 / ALL4 / ANY8 / ALL8 (r 8..11): b(t) from b(s)...
    pub(crate) fn bool_reduce(&mut self, r: usize, s: usize, t: usize) {
        let n = if r < 10 { 4 } else { 8 };
        let bits = self.br >> s & ((1 << n) - 1);
        let v = if r & 1 == 0 {
            bits != 0
        } else {
            bits == (1 << n) - 1
        };
        self.set_b(t, v);
    }

    /// Boolean register `n` (BT / BF, MOVF / MOVT).
    pub(crate) fn boolean(&self, n: usize) -> bool {
        self.bool_bit(n)
    }
}
