//! ARM pseudo-code helpers: shifts with carry, add with carry, Thumb
//! modified immediates and saturation (ARMv7-M Architecture Reference Manual,
//! A2.2 and A5.3.2).

/// Shift kind of an operand.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Shift {
    Lsl,
    Lsr,
    Asr,
    Ror,
    Rrx,
}

/// `DecodeImmShift`: the 2-bit type and 5-bit amount of an immediate shift.
pub(crate) fn decode_imm_shift(ty: u32, imm5: u32) -> (Shift, u32) {
    match ty & 3 {
        0 => (Shift::Lsl, imm5),
        1 => (Shift::Lsr, if imm5 == 0 { 32 } else { imm5 }),
        2 => (Shift::Asr, if imm5 == 0 { 32 } else { imm5 }),
        _ if imm5 == 0 => (Shift::Rrx, 1),
        _ => (Shift::Ror, imm5),
    }
}

/// The shift type of a register-controlled shift (`LSL`, `LSR`, `ASR`, `ROR`).
pub(crate) fn reg_shift(ty: u32) -> Shift {
    match ty & 3 {
        0 => Shift::Lsl,
        1 => Shift::Lsr,
        2 => Shift::Asr,
        _ => Shift::Ror,
    }
}

/// `Shift_C`: shift `v` by `n` (0–255), with the carry out. A zero amount
/// leaves the value and the carry as they are.
pub(crate) fn shift_c(v: u32, ty: Shift, n: u32, carry: bool) -> (u32, bool) {
    if n == 0 && ty != Shift::Rrx {
        return (v, carry);
    }
    match ty {
        Shift::Lsl => match n {
            1..=31 => (v << n, v >> (32 - n) & 1 != 0),
            32 => (0, v & 1 != 0),
            _ => (0, false),
        },
        Shift::Lsr => match n {
            1..=31 => (v >> n, v >> (n - 1) & 1 != 0),
            32 => (0, v >> 31 != 0),
            _ => (0, false),
        },
        Shift::Asr => {
            if n < 32 {
                (((v as i32) >> n) as u32, v >> (n - 1) & 1 != 0)
            } else {
                let s = ((v as i32) >> 31) as u32;
                (s, s != 0)
            }
        }
        Shift::Ror => {
            let r = v.rotate_right(n % 32);
            (r, r >> 31 != 0)
        }
        Shift::Rrx => (v >> 1 | u32::from(carry) << 31, v & 1 != 0),
    }
}

/// `AddWithCarry`: result, carry out, overflow.
pub(crate) fn add_with_carry(x: u32, y: u32, carry: bool) -> (u32, bool, bool) {
    let u = u64::from(x) + u64::from(y) + u64::from(carry);
    let s = i64::from(x as i32) + i64::from(y as i32) + i64::from(carry);
    let r = u as u32;
    (r, u >> 32 != 0, s != i64::from(r as i32))
}

/// `ThumbExpandImm_C`: the 12-bit modified immediate, with the carry out.
pub(crate) fn expand_imm_c(imm12: u32, carry: bool) -> (u32, bool) {
    if imm12 >> 10 == 0 {
        let b = imm12 & 0xff;
        let v = match imm12 >> 8 & 3 {
            0 => b,
            1 => b << 16 | b,
            2 => b << 24 | b << 8,
            _ => b * 0x0101_0101,
        };
        (v, carry)
    } else {
        let v = (0x80 | imm12 & 0x7f).rotate_right(imm12 >> 7);
        (v, v >> 31 != 0)
    }
}

/// `SignedSatQ`: `i` saturated to `n` bits (1–32), and whether it saturated.
pub(crate) fn signed_sat(i: i64, n: u32) -> (u32, bool) {
    let max = (1i64 << (n - 1)) - 1;
    let min = -(1i64 << (n - 1));
    if i > max {
        (max as u32, true)
    } else if i < min {
        (min as u32, true)
    } else {
        (i as u32, false)
    }
}

/// `UnsignedSatQ`: `i` saturated to `n` bits (0–31), and whether it saturated.
pub(crate) fn unsigned_sat(i: i64, n: u32) -> (u32, bool) {
    let max = (1i64 << n) - 1;
    if i > max {
        (max as u32, true)
    } else if i < 0 {
        (0, true)
    } else {
        (i as u32, false)
    }
}

/// Sign-extend the low `bits` bits of `v`.
pub(crate) fn sign_extend(v: u32, bits: u32) -> u32 {
    let s = 32 - bits;
    (((v << s) as i32) >> s) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modified_immediates() {
        assert_eq!(expand_imm_c(0x0ab, false), (0xab, false));
        assert_eq!(expand_imm_c(0x1ab, false).0, 0x00ab_00ab);
        assert_eq!(expand_imm_c(0x2ab, false).0, 0xab00_ab00);
        assert_eq!(expand_imm_c(0x3ab, false).0, 0xabab_abab);
        // 0x4ff: rotate 0xff right by 9 -> 0x7f800000, carry 0.
        assert_eq!(expand_imm_c(0x4ff, true), (0x7f80_0000, false));
        assert_eq!(expand_imm_c(0x400, false), (0x8000_0000, true));
    }

    #[test]
    fn shifts_and_flags() {
        assert_eq!(shift_c(0x8000_0001, Shift::Lsl, 1, false), (2, true));
        assert_eq!(shift_c(1, Shift::Lsl, 32, false), (0, true));
        assert_eq!(
            shift_c(0x8000_0000, Shift::Asr, 40, false),
            (u32::MAX, true)
        );
        assert_eq!(shift_c(3, Shift::Rrx, 1, true), (0x8000_0001, true));
        assert_eq!(
            shift_c(0x8000_0000, Shift::Ror, 32, false),
            (0x8000_0000, true)
        );
        assert_eq!(
            add_with_carry(0x7fff_ffff, 1, false),
            (0x8000_0000, false, true)
        );
        assert_eq!(add_with_carry(5, !5, true), (0, true, false));
        assert_eq!(signed_sat(200, 8), (127, true));
        assert_eq!(unsigned_sat(-3, 8), (0, true));
        assert_eq!(sign_extend(0x80, 8), 0xffff_ff80);
    }
}
