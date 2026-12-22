//! The 16-bit instructions of the QingKe V2A, as the 32-bit ones they stand
//! for: the standard C extension of RV32E, and WCH's XW, which puts byte and
//! halfword loads and stores where C has floating-point ones.
//!
//! WCH's core manual names the XW instructions but not their encoding. It is
//! taken from LLVM's assembler (its `Xwchc` extension); `tools/gen_rvc.py`
//! compares every 16-bit code with LLVM.

/// The bits `list` of `h`, each moved: (from, to).
fn move_bits(h: u32, list: &[(u32, u32)]) -> u32 {
    list.iter()
        .fold(0, |v, &(from, to)| v | (h >> from & 1) << to)
}

/// `v`, a number of `bits` bits, sign-extended.
fn signed(v: u32, bits: u32) -> u32 {
    ((v << (32 - bits)) as i32 >> (32 - bits)) as u32
}

const LOAD: u32 = 0x03;
const OP_IMM: u32 = 0x13;
const STORE: u32 = 0x23;
const OP: u32 = 0x33;
const LUI: u32 = 0x37;
const BRANCH: u32 = 0x63;
const JALR: u32 = 0x67;
const JAL: u32 = 0x6f;

fn i_type(op: u32, f3: u32, rd: u32, rs1: u32, imm: u32) -> u32 {
    (imm & 0xfff) << 20 | rs1 << 15 | f3 << 12 | rd << 7 | op
}

fn s_type(f3: u32, rs1: u32, rs2: u32, imm: u32) -> u32 {
    (imm >> 5 & 0x7f) << 25 | rs2 << 20 | rs1 << 15 | f3 << 12 | (imm & 31) << 7 | STORE
}

fn r_type(f7: u32, f3: u32, rd: u32, rs1: u32, rs2: u32) -> u32 {
    f7 << 25 | rs2 << 20 | rs1 << 15 | f3 << 12 | rd << 7 | OP
}

fn branch(f3: u32, rs1: u32, imm: u32) -> u32 {
    let at = move_bits(imm, &[(12, 31), (11, 7)]);
    at | (imm >> 5 & 0x3f) << 25 | rs1 << 15 | f3 << 12 | (imm >> 1 & 15) << 8 | BRANCH
}

fn jal(rd: u32, imm: u32) -> u32 {
    let at = move_bits(imm, &[(20, 31), (11, 20)]);
    at | (imm >> 1 & 0x3ff) << 21 | (imm >> 12 & 0xff) << 12 | rd << 7 | JAL
}

/// The 32-bit instruction that the 16-bit one `h` stands for; `None`: `h`
/// is reserved or illegal.
pub(crate) fn expand(h: u16) -> Option<u32> {
    let h = u32::from(h);
    let f3 = h >> 13;
    // Full register fields, and the three-bit ones for x8–x15.
    let (rd, rs2) = (h >> 7 & 31, h >> 2 & 31);
    let (hi, lo) = (8 + (h >> 7 & 7), 8 + (h >> 2 & 7));
    let imm6 = signed(h >> 12 & 1, 1) << 5 | rs2;
    let word = move_bits(h, &[(5, 6), (6, 2), (10, 3), (11, 4), (12, 5)]);
    let byte = move_bits(h, &[(12, 0), (5, 1), (6, 2), (10, 3), (11, 4)]);
    let half = move_bits(h, &[(5, 1), (6, 2), (10, 3), (11, 4), (12, 5)]);
    // RV32E has no x16–x31.
    let e = |r: u32| (r < 16).then_some(r);
    Some(match (h & 3, f3) {
        (0, 0b000) => {
            let imm = (h >> 7 & 15) << 6 | (h >> 11 & 3) << 4 | move_bits(h, &[(5, 3), (6, 2)]);
            if imm == 0 {
                return None;
            }
            i_type(OP_IMM, 0, lo, 2, imm)
        }
        (0, 0b001) => i_type(LOAD, 4, lo, hi, byte),
        (0, 0b010) => i_type(LOAD, 2, lo, hi, word),
        (0, 0b100) => {
            if h >> 11 & 3 != 0 {
                return None;
            }
            let b = h >> 7 & 15;
            let w = move_bits(h, &[(8, 1), (9, 2), (10, 3), (7, 4)]);
            match h >> 5 & 3 {
                0 => i_type(LOAD, 4, lo, 2, b),
                1 => i_type(LOAD, 5, lo, 2, w),
                2 => s_type(0, 2, lo, b),
                _ => s_type(1, 2, lo, w),
            }
        }
        (0, 0b101) => s_type(0, hi, lo, byte),
        (0, 0b110) => s_type(2, hi, lo, word),
        (1, 0b000) => i_type(OP_IMM, 0, e(rd)?, rd, imm6),
        (1, 0b001 | 0b101) => {
            let imm = move_bits(
                h,
                &[
                    (3, 1),
                    (4, 2),
                    (5, 3),
                    (11, 4),
                    (2, 5),
                    (7, 6),
                    (6, 7),
                    (9, 8),
                    (10, 9),
                    (8, 10),
                ],
            );
            jal(u32::from(f3 == 1), imm | signed(h >> 12 & 1, 1) << 11)
        }
        (1, 0b010) => i_type(OP_IMM, 0, e(rd)?, 0, imm6),
        (1, 0b011) if imm6 == 0 => return None,
        (1, 0b011) if rd == 2 => {
            let imm = move_bits(h, &[(6, 4), (2, 5), (5, 6), (3, 7), (4, 8)]);
            i_type(OP_IMM, 0, 2, 2, imm | signed(h >> 12 & 1, 1) << 9)
        }
        (1, 0b011) => imm6 << 12 | e(rd)? << 7 | LUI,
        (1, 0b100) => match (h >> 10 & 3, h >> 12 & 1) {
            // Shifts by 32 and more are not for RV32.
            (0 | 1, 1) => return None,
            (0, _) => i_type(OP_IMM, 5, hi, hi, rs2),
            (1, _) => i_type(OP_IMM, 5, hi, hi, rs2 | 0x400),
            (2, _) => i_type(OP_IMM, 7, hi, hi, imm6),
            (_, 1) => return None,
            _ => match h >> 5 & 3 {
                0 => r_type(0x20, 0, hi, hi, lo),
                1 => r_type(0, 4, hi, hi, lo),
                2 => r_type(0, 6, hi, hi, lo),
                _ => r_type(0, 7, hi, hi, lo),
            },
        },
        (1, _) => {
            let imm = move_bits(
                h,
                &[(3, 1), (4, 2), (10, 3), (11, 4), (2, 5), (5, 6), (6, 7)],
            );
            branch(f3 & 1, hi, imm | signed(h >> 12 & 1, 1) << 8)
        }
        (2, 0b000) if h >> 12 & 1 == 1 => return None,
        (2, 0b000) => i_type(OP_IMM, 1, e(rd)?, rd, rs2),
        (2, 0b001) => i_type(LOAD, 5, lo, hi, half),
        (2, 0b010) if rd == 0 => return None,
        (2, 0b010) => {
            let imm = move_bits(h, &[(4, 2), (5, 3), (6, 4), (12, 5), (2, 6), (3, 7)]);
            i_type(LOAD, 2, e(rd)?, 2, imm)
        }
        (2, 0b100) => match (h >> 12 & 1, rd, rs2) {
            (0, 0, 0) => return None,
            (0, _, 0) => i_type(JALR, 0, 0, e(rd)?, 0),
            (1, 0, 0) => 0x0010_0073,
            (1, _, 0) => i_type(JALR, 0, 1, e(rd)?, 0),
            (0, ..) => r_type(0, 0, e(rd)?, 0, e(rs2)?),
            _ => r_type(0, 0, e(rd)?, rd, e(rs2)?),
        },
        (2, 0b101) => s_type(1, hi, lo, half),
        (2, 0b110) => {
            let imm = move_bits(h, &[(9, 2), (10, 3), (11, 4), (12, 5), (7, 6), (8, 7)]);
            s_type(2, 2, e(rs2)?, imm)
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::expand;

    /// Every 16-bit code against LLVM (`tools/gen_rvc.py`, LLVM 23.1.7).
    #[test]
    fn expansions_match_llvm() {
        let (mut n, mut hash) = (0, 0xcbf2_9ce4_8422_2325_u64);
        for h in (0..=u16::MAX).filter(|h| h & 3 != 3) {
            let Some(x) = expand(h) else { continue };
            n += 1;
            for b in h.to_le_bytes().into_iter().chain(x.to_le_bytes()) {
                hash = (hash ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
            }
        }
        assert_eq!((n, hash), (30375, 0x3886_7652_a050_49a9));
    }
}
