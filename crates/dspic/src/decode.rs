//! Instruction decoder for the dsPIC30F base (non-DSP) instruction set.
//!
//! [`decode`] turns one 24-bit word (and the next, for two-word
//! instructions) into an [`Ins`]. [`Ins::text`] renders it in the syntax of
//! `xc16-objdump -d`; the tests compare the two word by word. DSP
//! accumulator instructions, `fbcl`, `divf`, `do` and `pwrsav` decode but
//! are not executed.

/// Addressing mode of a 3-bit ppp/qqq field.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// `Wn`
    Direct,
    /// `[Wn]`
    Ind,
    /// `[Wn--]`
    PostDec,
    /// `[Wn++]`
    PostInc,
    /// `[--Wn]`
    PreDec,
    /// `[++Wn]`
    PreInc,
    /// `[Wn+Wb]`
    Indexed,
}

impl Mode {
    fn from(v: u32) -> Self {
        [
            Mode::Direct,
            Mode::Ind,
            Mode::PostDec,
            Mode::PostInc,
            Mode::PreDec,
            Mode::PreInc,
            Mode::Indexed,
            Mode::Indexed,
        ][v as usize & 7]
    }
}

/// Instruction mnemonic (without the `.b`/`.w` suffix).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(missing_docs)]
pub enum Op {
    Add,
    Addc,
    Sub,
    Subb,
    And,
    Xor,
    Ior,
    Subr,
    Subbr,
    Mov,
    Sl,
    Lsr,
    Asr,
    Rlnc,
    Rlc,
    Rrnc,
    Rrc,
    Inc,
    Inc2,
    Dec,
    Dec2,
    Neg,
    Com,
    Bset,
    Bclr,
    Btg,
    Btst,
    Btsts,
    Btss,
    Btsc,
    Bsw,
    Cpsgt,
    Cpslt,
    Cpsne,
    Cpseq,
    Cp0,
    Cp,
    Cpb,
    MulUu,
    MulUs,
    MulSu,
    MulSs,
    Mul,
    Tblrdl,
    Tblrdh,
    Tblwtl,
    Tblwth,
    MovD,
    Ff1r,
    Ff1l,
    Fbcl,
    Se,
    Ze,
    DivSw,
    DivSd,
    DivUw,
    DivUd,
    Divf,
    Nop,
    Nopr,
    Call,
    Rcall,
    Goto,
    Bra,
    Retlw,
    Return,
    Retfie,
    Repeat,
    Clr,
    Setm,
    Push,
    Pop,
    Lnk,
    Ulnk,
    Disi,
    Exch,
    Swap,
    Reset,
    Pwrsav,
    Clrwdt,
    PopS,
    PushS,
    Break,
}

impl Op {
    /// The mnemonic as objdump writes it.
    pub fn name(self) -> &'static str {
        use Op::*;
        match self {
            Add => "add",
            Addc => "addc",
            Sub => "sub",
            Subb => "subb",
            And => "and",
            Xor => "xor",
            Ior => "ior",
            Subr => "subr",
            Subbr => "subbr",
            Mov => "mov",
            Sl => "sl",
            Lsr => "lsr",
            Asr => "asr",
            Rlnc => "rlnc",
            Rlc => "rlc",
            Rrnc => "rrnc",
            Rrc => "rrc",
            Inc => "inc",
            Inc2 => "inc2",
            Dec => "dec",
            Dec2 => "dec2",
            Neg => "neg",
            Com => "com",
            Bset => "bset",
            Bclr => "bclr",
            Btg => "btg",
            Btst => "btst",
            Btsts => "btsts",
            Btss => "btss",
            Btsc => "btsc",
            Bsw => "bsw",
            Cpsgt => "cpsgt",
            Cpslt => "cpslt",
            Cpsne => "cpsne",
            Cpseq => "cpseq",
            Cp0 => "cp0",
            Cp => "cp",
            Cpb => "cpb",
            MulUu => "mul.uu",
            MulUs => "mul.us",
            MulSu => "mul.su",
            MulSs => "mul.ss",
            Mul => "mul",
            Tblrdl => "tblrdl",
            Tblrdh => "tblrdh",
            Tblwtl => "tblwtl",
            Tblwth => "tblwth",
            MovD => "mov.d",
            Ff1r => "ff1r",
            Ff1l => "ff1l",
            Fbcl => "fbcl",
            Se => "se",
            Ze => "ze",
            DivSw => "div.sw",
            DivSd => "div.sd",
            DivUw => "div.uw",
            DivUd => "div.ud",
            Divf => "divf",
            Nop => "nop",
            Nopr => "nopr",
            Call => "call",
            Rcall => "rcall",
            Goto => "goto",
            Bra => "bra",
            Retlw => "retlw",
            Return => "return",
            Retfie => "retfie",
            Repeat => "repeat",
            Clr => "clr",
            Setm => "setm",
            Push => "push",
            Pop => "pop",
            Lnk => "lnk",
            Ulnk => "ulnk",
            Disi => "disi",
            Exch => "exch",
            Swap => "swap",
            Reset => "reset",
            Pwrsav => "pwrsav",
            Clrwdt => "clrwdt",
            PopS => "pop.s",
            PushS => "push.s",
            Break => "break",
        }
    }
}

/// Operand layout of an instruction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(missing_docs)]
pub enum Form {
    None,
    /// `op Wb, Ws|#lit5, Wd`
    WbWsWd,
    /// `mov [Ws(+Wb)], [Wd(+Wb)]`
    MovWsWd,
    Lit10Wn,
    /// `op f {,WREG}` (`d` = result to f)
    FWreg,
    F,
    MovFWn,
    MovWnF,
    MovWregF,
    MovF,
    MovLit16,
    MovLit8,
    MovOffRd,
    MovOffWr,
    BitWs,
    BitWsWb,
    BitF,
    BraU,
    BraCond,
    Rel,
    Abs,
    Wn,
    Retlw,
    Lit,
    CpWs,
    CpWbWs,
    Cps,
    WsWd,
    Wd,
    ShiftLit,
    ShiftReg,
    MulW,
    Div,
    Tblrd,
    Tblwt,
    MovdRd,
    MovdWr,
    Exch,
    Swap,
    Pwrsav,
}

/// A decoded instruction. Fields not used by the form are zero.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ins {
    /// Mnemonic.
    pub op: Op,
    /// Operand layout.
    pub form: Form,
    /// Byte operation (`.b`).
    pub byte_mode: bool,
    /// Program words (1 or 2).
    pub word_count: u8,
    /// File register address.
    pub file_addr: u16,
    /// Registers.
    pub wb: u8,
    /// Source register.
    pub ws: u8,
    /// Destination register.
    pub wd: u8,
    /// Source mode; `None` for a literal source.
    pub src_mode: Option<Mode>,
    /// Destination mode.
    pub dst_mode: Mode,
    /// Literal or signed offset.
    pub literal: i32,
    /// Bit number.
    pub bit: u8,
    /// Destination bit (`f` instead of WREG) / double-word DIV.
    pub to_file: bool,
    /// Branch condition code.
    pub cond: u8,
    /// `.z` variant of BTST/BTSTS/BSW.
    pub z_variant: bool,
    /// Extra field (DIV: Wm+1).
    pub ext: u8,
    /// Absolute branch target (set by [`decode_at`] for relative branches).
    pub target: u32,
}

/// The word is not a dsPIC30F instruction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unknown(pub u32);

const COND_NAMES: [&str; 16] = [
    "OV", "C", "Z", "N", "LE", "LT", "LEU", "?", "NOV", "NC", "NZ", "NN", "GT", "GE", "GTU", "?",
];

fn new_ins(op: Op, form: Form) -> Ins {
    Ins {
        op,
        form,
        byte_mode: false,
        word_count: 1,
        file_addr: 0,
        wb: 0,
        ws: 0,
        wd: 0,
        src_mode: Some(Mode::Direct),
        dst_mode: Mode::Direct,
        literal: 0,
        bit: 0,
        to_file: false,
        cond: 0,
        z_variant: false,
        ext: 0,
        target: 0,
    }
}

fn sign_extend(v: u32, bits: u32) -> i32 {
    let m = 1u32 << (bits - 1);
    (v ^ m) as i32 - m as i32
}

fn three_operand_op(op5: u32) -> Option<Op> {
    Some(match op5 {
        0x08 => Op::Add,
        0x09 => Op::Addc,
        0x0A => Op::Sub,
        0x0B => Op::Subb,
        0x0C => Op::And,
        0x0D => Op::Xor,
        0x0E => Op::Ior,
        0x02 => Op::Subr,
        0x03 => Op::Subbr,
        _ => return None,
    })
}

fn lit10(op12: u32) -> Option<Op> {
    Some(match op12 {
        0xB00 => Op::Add,
        0xB08 => Op::Addc,
        0xB10 => Op::Sub,
        0xB18 => Op::Subb,
        0xB20 => Op::And,
        0xB28 => Op::Xor,
        0xB30 => Op::Ior,
        0xB38 => Op::Mov,
        _ => return None,
    })
}

fn file_register_op(op12: u32) -> Option<Op> {
    Some(match op12 {
        0xB40 => Op::Add,
        0xB48 => Op::Addc,
        0xB50 => Op::Sub,
        0xB58 => Op::Subb,
        0xB60 => Op::And,
        0xB68 => Op::Xor,
        0xB70 => Op::Ior,
        0xBD0 => Op::Subr,
        0xBD8 => Op::Subbr,
        0xD40 => Op::Sl,
        0xD50 => Op::Lsr,
        0xD58 => Op::Asr,
        0xD60 => Op::Rlnc,
        0xD68 => Op::Rlc,
        0xD70 => Op::Rrnc,
        0xD78 => Op::Rrc,
        0xEC0 => Op::Inc,
        0xEC8 => Op::Inc2,
        0xED0 => Op::Dec,
        0xED8 => Op::Dec2,
        0xEE0 => Op::Neg,
        0xEE8 => Op::Com,
        _ => return None,
    })
}

fn register_op(op12: u32) -> Option<Op> {
    Some(match op12 {
        0xE80 => Op::Inc,
        0xE88 => Op::Inc2,
        0xE90 => Op::Dec,
        0xE98 => Op::Dec2,
        0xEA0 => Op::Neg,
        0xEA8 => Op::Com,
        0xD00 => Op::Sl,
        0xD10 => Op::Lsr,
        0xD18 => Op::Asr,
        0xD20 => Op::Rlnc,
        0xD28 => Op::Rlc,
        0xD30 => Op::Rrnc,
        0xD38 => Op::Rrc,
        _ => return None,
    })
}

fn bit_op(low: u32) -> Option<Op> {
    Some(match low {
        0 => Op::Bset,
        1 => Op::Bclr,
        2 => Op::Btg,
        3 => Op::Btst,
        4 => Op::Btsts,
        6 => Op::Btss,
        7 => Op::Btsc,
        _ => return None,
    })
}

/// Decode one instruction word; `w2` is the following word (two-word
/// instructions). Relative branch targets are filled in by [`decode_at`].
pub fn decode(w: u32, w2: u32) -> Result<Ins, Unknown> {
    let bad = Err(Unknown(w));
    let op8 = w >> 16;
    let op5 = w >> 19;
    let op12 = (w >> 12) & 0xFF8;
    let lo = w & 0xFFFF;
    let b = (w >> 14) & 1 == 1;
    let r4 = |s: u32| ((w >> s) & 0xF) as u8;
    let m3 = |s: u32| (w >> s) & 7;

    if let Some(op) = three_operand_op(op5) {
        let (qm, pm) = (m3(11), m3(4));
        if qm > 5 {
            return bad;
        }
        let mut i = Ins {
            byte_mode: b,
            wb: r4(15),
            wd: r4(7),
            dst_mode: Mode::from(qm),
            ..new_ins(op, Form::WbWsWd)
        };
        if pm >= 6 {
            i.src_mode = None;
            i.literal = (w & 0x1F) as i32;
        } else {
            i.src_mode = Some(Mode::from(pm));
            i.ws = r4(0);
        }
        return Ok(i);
    }
    if op5 == 0x0F {
        let (qm, pm) = (m3(11), m3(4));
        if qm == 7 || pm == 7 {
            return bad;
        }
        return Ok(Ins {
            byte_mode: b,
            wb: r4(15),
            ws: r4(0),
            src_mode: Some(Mode::from(pm)),
            wd: r4(7),
            dst_mode: Mode::from(qm),
            ..new_ins(Op::Mov, Form::MovWsWd)
        });
    }
    if (0x20..=0x2F).contains(&op8) {
        return Ok(Ins {
            literal: ((w >> 4) & 0xFFFF) as i32,
            wd: r4(0),
            ..new_ins(Op::Mov, Form::MovLit16)
        });
    }
    if (0x30..=0x3F).contains(&op8) {
        if op8 == 0x3F {
            return bad;
        }
        let lit = sign_extend(lo, 16);
        if op8 == 0x37 {
            return Ok(Ins {
                literal: lit,
                ..new_ins(Op::Bra, Form::BraU)
            });
        }
        return Ok(Ins {
            literal: lit,
            cond: (op8 & 0xF) as u8,
            ..new_ins(Op::Bra, Form::BraCond)
        });
    }
    if (0x80..=0x87).contains(&op8) {
        return Ok(Ins {
            file_addr: (((w >> 4) & 0x7FFF) << 1) as u16,
            wd: r4(0),
            ..new_ins(Op::Mov, Form::MovFWn)
        });
    }
    if (0x88..=0x8F).contains(&op8) {
        return Ok(Ins {
            file_addr: (((w >> 4) & 0x7FFF) << 1) as u16,
            ws: r4(0),
            ..new_ins(Op::Mov, Form::MovWnF)
        });
    }
    if (0x90..=0x9F).contains(&op8) {
        let k = ((w >> 15) & 0xF) << 6 | ((w >> 11) & 7) << 3 | ((w >> 4) & 7);
        let lit = sign_extend(k, 10) * if b { 1 } else { 2 };
        let form = if op8 <= 0x97 {
            Form::MovOffRd
        } else {
            Form::MovOffWr
        };
        return Ok(Ins {
            byte_mode: b,
            literal: lit,
            wd: r4(7),
            ws: r4(0),
            ..new_ins(Op::Mov, form)
        });
    }

    match op8 {
        0x00 => return Ok(new_ins(Op::Nop, Form::None)),
        0x01 => {
            if w & 0xFF9FF0 == 0x010000 {
                let op = [Op::Call, Op::Rcall, Op::Goto, Op::Bra][((w >> 13) & 3) as usize];
                return Ok(Ins {
                    ws: r4(0),
                    ..new_ins(op, Form::Wn)
                });
            }
            return bad;
        }
        0x02 | 0x04 => {
            let op = if op8 == 2 { Op::Call } else { Op::Goto };
            return Ok(Ins {
                target: lo | (w2 & 0x7F) << 16,
                word_count: 2,
                ..new_ins(op, Form::Abs)
            });
        }
        0x05 => {
            if lo & 0x8000 != 0 {
                return bad;
            }
            let lit = ((w >> 4) & if b { 0xFF } else { 0x3FF }) as i32;
            return Ok(Ins {
                byte_mode: b,
                literal: lit,
                wd: r4(0),
                ..new_ins(Op::Retlw, Form::Retlw)
            });
        }
        0x06 => {
            return match lo {
                0x0000 => Ok(new_ins(Op::Return, Form::None)),
                0x4000 => Ok(new_ins(Op::Retfie, Form::None)),
                _ => bad,
            }
        }
        0x07 => {
            return Ok(Ins {
                literal: sign_extend(lo, 16),
                ..new_ins(Op::Rcall, Form::Rel)
            })
        }
        0x09 => {
            if lo & 0xC000 == 0 {
                return Ok(Ins {
                    literal: (lo & 0x3FFF) as i32,
                    ..new_ins(Op::Repeat, Form::Lit)
                });
            }
            if lo & 0xFFF0 == 0x8000 {
                return Ok(Ins {
                    ws: r4(0),
                    ..new_ins(Op::Repeat, Form::Wn)
                });
            }
            return bad;
        }
        _ => {}
    }

    if (0xA0..=0xA7).contains(&op8) && op8 != 0xA5 {
        let op = bit_op(op8 - 0xA0).expect("bit op");
        if (w >> 7) & 1 != 0 {
            return bad;
        }
        let bit = ((w >> 12) & 0xF) as u8;
        let pm = m3(4);
        if pm > 5 {
            return bad;
        }
        let base = Ins {
            bit,
            src_mode: Some(Mode::from(pm)),
            ws: r4(0),
            ..new_ins(op, Form::BitWs)
        };
        if matches!(op, Op::Btst | Op::Btsts) {
            if (w >> 8) & 7 != 0 {
                return bad;
            }
            return Ok(Ins {
                z_variant: (w >> 11) & 1 == 1,
                ..base
            });
        }
        if (w >> 8) & 0xB != 0 {
            return bad;
        }
        let bb = (w >> 10) & 1 == 1;
        if bb && bit > 7 || matches!(op, Op::Btss | Op::Btsc) && bb {
            return bad;
        }
        return Ok(Ins {
            byte_mode: bb,
            ..base
        });
    }
    if op8 == 0xA5 || op8 == 0xAD {
        if (w >> 7) & 0xF != 0 {
            return bad;
        }
        let pm = m3(4);
        if pm > 5 {
            return bad;
        }
        let op = if op8 == 0xA5 { Op::Btst } else { Op::Bsw };
        return Ok(Ins {
            z_variant: (w >> 15) & 1 == 1,
            wb: r4(11),
            src_mode: Some(Mode::from(pm)),
            ws: r4(0),
            ..new_ins(op, Form::BitWsWb)
        });
    }
    if (0xA8..=0xAF).contains(&op8) {
        let op = bit_op(op8 - 0xA8).ok_or(Unknown(w))?;
        let f = w & 0x1FFE;
        let bit = (w & 1) << 3 | ((w >> 13) & 7);
        return Ok(Ins {
            file_addr: (f | bit >> 3) as u16,
            bit: (bit & 7) as u8,
            byte_mode: true,
            ..new_ins(op, Form::BitF)
        });
    }

    if let Some(op) = lit10(op12) {
        if op12 == 0xB38 && b {
            if (w >> 12) & 0xF == 0xC {
                return Ok(Ins {
                    literal: ((w >> 4) & 0xFF) as i32,
                    wd: r4(0),
                    byte_mode: true,
                    ..new_ins(Op::Mov, Form::MovLit8)
                });
            }
            return bad;
        }
        let lit = ((w >> 4) & if b { 0xFF } else { 0x3FF }) as i32;
        return Ok(Ins {
            byte_mode: b,
            literal: lit,
            wd: r4(0),
            ..new_ins(op, Form::Lit10Wn)
        });
    }
    if let Some(op) = file_register_op(op12) {
        return Ok(Ins {
            byte_mode: b,
            to_file: (w >> 13) & 1 == 1,
            file_addr: (w & 0x1FFF) as u16,
            ..new_ins(op, Form::FWreg)
        });
    }
    if op12 == 0xB78 {
        if (w >> 13) & 1 == 0 {
            return bad;
        }
        return Ok(Ins {
            byte_mode: b,
            file_addr: (w & 0x1FFF) as u16,
            ..new_ins(Op::Mov, Form::MovWregF)
        });
    }
    if op12 == 0xBF8 {
        return Ok(Ins {
            byte_mode: b,
            to_file: (w >> 13) & 1 == 1,
            file_addr: (w & 0x1FFF) as u16,
            ..new_ins(Op::Mov, Form::MovF)
        });
    }
    if matches!(op12, 0xB80 | 0xB88 | 0xB90 | 0xB98) {
        let op = [Op::MulUu, Op::MulUs, Op::MulSu, Op::MulSs][((op12 - 0xB80) / 8) as usize];
        let (wb, wd, pm) = (r4(11), r4(7), m3(4));
        if wd & 1 != 0 {
            return bad;
        }
        let base = Ins {
            wb,
            wd,
            ..new_ins(op, Form::MulW)
        };
        if pm >= 6 {
            if !matches!(op12, 0xB80 | 0xB90) {
                return bad;
            }
            return Ok(Ins {
                src_mode: None,
                literal: (w & 0x1F) as i32,
                ..base
            });
        }
        return Ok(Ins {
            src_mode: Some(Mode::from(pm)),
            ws: r4(0),
            ..base
        });
    }
    if matches!(op12, 0xBA0 | 0xBA8 | 0xBB0 | 0xBB8) {
        let (qm, pm) = (m3(11), m3(4));
        if qm > 5 || pm > 5 {
            return bad;
        }
        let (op, form) = match op12 {
            0xBA0 => (Op::Tblrdl, Form::Tblrd),
            0xBA8 => (Op::Tblrdh, Form::Tblrd),
            0xBB0 => (Op::Tblwtl, Form::Tblwt),
            _ => (Op::Tblwth, Form::Tblwt),
        };
        return Ok(Ins {
            byte_mode: b,
            src_mode: Some(Mode::from(pm)),
            ws: r4(0),
            dst_mode: Mode::from(qm),
            wd: r4(7),
            ..new_ins(op, form)
        });
    }
    if op12 == 0xBC0 {
        if (w >> 13) & 1 != 0 {
            return bad;
        }
        return Ok(Ins {
            byte_mode: b,
            file_addr: (w & 0x1FFF) as u16,
            ..new_ins(Op::Mul, Form::F)
        });
    }
    if op12 == 0xBE0 {
        if (w >> 11) & 7 != 0 || (w >> 7) & 1 != 0 || m3(4) > 5 {
            return bad;
        }
        return Ok(Ins {
            src_mode: Some(Mode::from(m3(4))),
            ws: r4(0),
            wd: ((w >> 7) & 0xE) as u8,
            ..new_ins(Op::MovD, Form::MovdRd)
        });
    }
    if op12 == 0xBE8 {
        if (w >> 14) & 1 != 0 || m3(4) != 0 || w & 1 != 0 || m3(11) > 5 {
            return bad;
        }
        return Ok(Ins {
            ws: (w & 0xE) as u8,
            dst_mode: Mode::from(m3(11)),
            wd: r4(7),
            ..new_ins(Op::MovD, Form::MovdWr)
        });
    }

    if matches!(op12, 0xCF0 | 0xCF8 | 0xDF0) {
        if op12 != 0xDF0 && (w >> 11) & 0xF != 0 {
            return bad;
        }
        let op = match op12 {
            0xCF0 => Op::Ff1r,
            0xCF8 => Op::Ff1l,
            _ => Op::Fbcl,
        };
        let pm = m3(4);
        if pm > 5 {
            return bad;
        }
        return Ok(Ins {
            src_mode: Some(Mode::from(pm)),
            ws: r4(0),
            wd: r4(7),
            ..new_ins(op, Form::WsWd)
        });
    }
    if let Some(op) = register_op(op12) {
        let (qm, pm) = (m3(11), m3(4));
        if qm > 5 || pm > 5 {
            return bad;
        }
        return Ok(Ins {
            byte_mode: b,
            src_mode: Some(Mode::from(pm)),
            ws: r4(0),
            dst_mode: Mode::from(qm),
            wd: r4(7),
            ..new_ins(op, Form::WsWd)
        });
    }
    if op12 == 0xD80 || op12 == 0xD88 {
        if (w >> 5) & 1 != 0 {
            return bad;
        }
        let dbl = (w >> 6) & 1 == 1;
        let op = match (op12 == 0xD88, dbl) {
            (false, false) => Op::DivSw,
            (false, true) => Op::DivSd,
            (true, false) => Op::DivUw,
            (true, true) => Op::DivUd,
        };
        return Ok(Ins {
            wb: r4(7),
            ws: r4(0),
            to_file: dbl,
            ext: r4(11),
            ..new_ins(op, Form::Div)
        });
    }
    if op12 == 0xD90 {
        if lo & 0x7F0 != 0 {
            return bad;
        }
        return Ok(Ins {
            wb: r4(11),
            ws: r4(0),
            ..new_ins(Op::Divf, Form::Div)
        });
    }
    if op8 == 0xDA && lo & 0xC000 == 0x4000 {
        return Ok(new_ins(Op::Break, Form::None));
    }
    if matches!(op12, 0xDD0 | 0xDE0 | 0xDE8) {
        let op = match op12 {
            0xDD0 => Op::Sl,
            0xDE0 => Op::Lsr,
            _ => Op::Asr,
        };
        let (wb, wd) = (r4(11), r4(7));
        if (w >> 6) & 1 != 0 {
            if (w >> 4) & 3 != 0 {
                return bad;
            }
            return Ok(Ins {
                wb,
                wd,
                literal: (w & 0xF) as i32,
                ..new_ins(op, Form::ShiftLit)
            });
        }
        if m3(4) != 0 {
            return bad;
        }
        return Ok(Ins {
            wb,
            wd,
            ws: r4(0),
            ..new_ins(op, Form::ShiftReg)
        });
    }

    if op12 == 0xE00 {
        if lo & 0xFB80 != 0 {
            return bad;
        }
        let pm = m3(4);
        if pm > 5 {
            return bad;
        }
        return Ok(Ins {
            byte_mode: (w >> 10) & 1 == 1,
            src_mode: Some(Mode::from(pm)),
            ws: r4(0),
            ..new_ins(Op::Cp0, Form::CpWs)
        });
    }
    if op12 == 0xE10 || op12 == 0xE18 {
        if m3(7) != 0 {
            return bad;
        }
        let op = if op12 == 0xE10 { Op::Cp } else { Op::Cpb };
        let pm = m3(4);
        let base = Ins {
            byte_mode: (w >> 10) & 1 == 1,
            wb: r4(11),
            ..new_ins(op, Form::CpWbWs)
        };
        if pm >= 6 {
            return Ok(Ins {
                src_mode: None,
                literal: (w & 0x1F) as i32,
                ..base
            });
        }
        return Ok(Ins {
            src_mode: Some(Mode::from(pm)),
            ws: r4(0),
            ..base
        });
    }
    if matches!(op12, 0xE20 | 0xE30 | 0xE38) {
        if (w >> 13) & 1 != 0 {
            return bad;
        }
        let op = match op12 {
            0xE20 => Op::Cp0,
            0xE30 => Op::Cp,
            _ => Op::Cpb,
        };
        return Ok(Ins {
            byte_mode: b,
            file_addr: (w & 0x1FFF) as u16,
            ..new_ins(op, Form::F)
        });
    }
    if matches!(op12, 0xE60 | 0xE68 | 0xE70 | 0xE78) {
        if (w >> 4) & 0x3F != 0 {
            return bad;
        }
        let op = [Op::Cpsgt, Op::Cpslt, Op::Cpsne, Op::Cpseq][((op12 - 0xE60) / 8) as usize];
        return Ok(Ins {
            byte_mode: (w >> 10) & 1 == 1,
            wb: r4(11),
            ws: r4(0),
            ..new_ins(op, Form::Cps)
        });
    }
    if op12 == 0xEB0 || op12 == 0xEB8 {
        if w & 0x7F != 0 || m3(11) > 5 {
            return bad;
        }
        let op = if op12 == 0xEB0 { Op::Clr } else { Op::Setm };
        return Ok(Ins {
            byte_mode: b,
            dst_mode: Mode::from(m3(11)),
            wd: r4(7),
            ..new_ins(op, Form::Wd)
        });
    }
    if op12 == 0xEF0 || op12 == 0xEF8 {
        if (w >> 13) & 1 == 0 {
            return bad;
        }
        let op = if op12 == 0xEF0 { Op::Clr } else { Op::Setm };
        return Ok(Ins {
            byte_mode: b,
            file_addr: (w & 0x1FFF) as u16,
            ..new_ins(op, Form::F)
        });
    }

    match op8 {
        0xF8 => {
            return Ok(Ins {
                file_addr: lo as u16,
                ..new_ins(Op::Push, Form::F)
            })
        }
        0xF9 => {
            return Ok(Ins {
                file_addr: lo as u16,
                ..new_ins(Op::Pop, Form::F)
            })
        }
        _ => {}
    }
    if op12 == 0xFA0 {
        if lo & 0xC000 != 0 {
            return bad;
        }
        return Ok(Ins {
            literal: (lo & 0x3FFF) as i32,
            ..new_ins(Op::Lnk, Form::Lit)
        });
    }
    if w == 0xFA8000 {
        return Ok(new_ins(Op::Ulnk, Form::None));
    }
    if op12 == 0xFB0 || op12 == 0xFB8 {
        if (w >> 11) & 0xF != 0 || m3(4) > 5 {
            return bad;
        }
        let op = if op12 == 0xFB0 { Op::Se } else { Op::Ze };
        return Ok(Ins {
            src_mode: Some(Mode::from(m3(4))),
            ws: r4(0),
            wd: r4(7),
            ..new_ins(op, Form::WsWd)
        });
    }
    if op8 == 0xFC {
        if lo & 0xC000 != 0 {
            return bad;
        }
        return Ok(Ins {
            literal: (lo & 0x3FFF) as i32,
            ..new_ins(Op::Disi, Form::Lit)
        });
    }
    if op12 == 0xFD0 && lo & 0x7870 == 0 {
        return Ok(Ins {
            ws: r4(0),
            wd: r4(7),
            ..new_ins(Op::Exch, Form::Exch)
        });
    }
    if op12 == 0xFD8 && lo & 0x3FF0 == 0 {
        return Ok(Ins {
            byte_mode: (w >> 14) & 1 == 1,
            ws: r4(0),
            ..new_ins(Op::Swap, Form::Swap)
        });
    }
    match w {
        0xFE0000 => return Ok(new_ins(Op::Reset, Form::None)),
        0xFE6000 => return Ok(new_ins(Op::Clrwdt, Form::None)),
        0xFE8000 => return Ok(new_ins(Op::PopS, Form::None)),
        0xFEA000 => return Ok(new_ins(Op::PushS, Form::None)),
        _ => {}
    }
    if w >> 12 == 0xFE4 && lo & 0xFFE == 0 {
        return Ok(Ins {
            literal: (lo & 1) as i32,
            ..new_ins(Op::Pwrsav, Form::Pwrsav)
        });
    }
    if op8 == 0xFF {
        return Ok(new_ins(Op::Nopr, Form::None));
    }
    bad
}

/// Decode the instruction at `pc` given a word reader; relative branch
/// targets become absolute.
pub fn decode_at(word: impl Fn(u32) -> u32, pc: u32) -> Result<Ins, Unknown> {
    let mut i = decode(word(pc), word(pc + 2))?;
    if matches!(i.form, Form::BraU | Form::BraCond | Form::Rel) {
        i.target = (pc as i64 + 2 + 2 * i.literal as i64) as u32 & 0x7F_FFFE;
    }
    Ok(i)
}

fn operand_text(mode: Mode, reg: u8, idx: u8) -> String {
    match mode {
        Mode::Direct => format!("w{reg}"),
        Mode::Ind => format!("[w{reg}]"),
        Mode::PostDec => format!("[w{reg}--]"),
        Mode::PostInc => format!("[w{reg}++]"),
        Mode::PreDec => format!("[--w{reg}]"),
        Mode::PreInc => format!("[++w{reg}]"),
        Mode::Indexed => format!("[w{reg}+w{idx}]"),
    }
}

impl Ins {
    /// The instruction in `xc16-objdump -d` syntax, at `pc`.
    pub fn text(&self, pc: u32) -> String {
        let o = self.op.name();
        let s = if self.byte_mode { ".b" } else { ".w" };
        let src = |i: &Ins| match i.src_mode {
            None => format!("#0x{:x}", i.literal),
            Some(m) => operand_text(m, i.ws, 0),
        };
        let off = |k: i32| format!("{}{}", if k >= 0 { "+" } else { "-" }, k.abs());
        let zc = if self.z_variant { ".z" } else { ".c" };
        match self.form {
            Form::None => o.into(),
            Form::WbWsWd => format!(
                "{o}{s} w{}, {}, {}",
                self.wb,
                src(self),
                operand_text(self.dst_mode, self.wd, 0)
            ),
            Form::MovWsWd => format!(
                "{o}{s} {}, {}",
                operand_text(self.src_mode.unwrap_or(Mode::Direct), self.ws, self.wb),
                operand_text(self.dst_mode, self.wd, self.wb)
            ),
            Form::Lit10Wn => format!("{o}{s} #0x{:x}, w{}", self.literal, self.wd),
            Form::FWreg => format!(
                "{o}{s} 0x{:x}{}",
                self.file_addr,
                if self.to_file { "" } else { ", WREG" }
            ),
            Form::F if matches!(self.op, Op::Push | Op::Pop) => {
                format!("{o} 0x{:x}", self.file_addr)
            }
            Form::F => format!("{o}{s} 0x{:x}", self.file_addr),
            Form::MovFWn => format!("mov.w 0x{:x}, w{}", self.file_addr, self.wd),
            Form::MovWnF => format!("mov.w w{}, 0x{:x}", self.ws, self.file_addr),
            Form::MovWregF => format!("mov{s} WREG, 0x{:x}", self.file_addr),
            Form::MovF => format!(
                "mov{s} 0x{:x}{}",
                self.file_addr,
                if self.to_file { "" } else { ", WREG" }
            ),
            Form::MovLit16 => format!("mov.w #0x{:x}, w{}", self.literal, self.wd),
            Form::MovLit8 => format!("mov.b #0x{:x}, w{}", self.literal, self.wd),
            Form::MovOffRd => format!("mov{s} [w{}{}], w{}", self.ws, off(self.literal), self.wd),
            Form::MovOffWr => format!("mov{s} w{}, [w{}{}]", self.ws, self.wd, off(self.literal)),
            Form::BitWs => {
                let sx = if matches!(self.op, Op::Btst | Op::Btsts) {
                    zc
                } else {
                    s
                };
                format!("{o}{sx} {}, #0x{:x}", src(self), self.bit)
            }
            Form::BitWsWb => format!("{o}{zc} {}, w{}", src(self), self.wb),
            Form::BitF => format!("{o}.b 0x{:x}, #0x{:x}", self.file_addr, self.bit),
            Form::BraU if self.target == pc => "bra .".into(),
            Form::BraU => format!("bra 0x{:x}", self.target),
            Form::BraCond => {
                let c = COND_NAMES[self.cond as usize];
                if self.target == pc {
                    format!("bra {c}, .")
                } else {
                    format!("bra {c}, 0x{:x}", self.target)
                }
            }
            Form::Rel | Form::Abs => format!("{o} 0x{:x}", self.target),
            Form::Wn => format!("{o} w{}", self.ws),
            Form::Retlw => format!("retlw{s} #0x{:x}, w{}", self.literal, self.wd),
            Form::Lit => format!("{o} #0x{:x}", self.literal),
            Form::CpWs => format!("cp0{s} {}", src(self)),
            Form::CpWbWs => format!("{o}{s} w{}, {}", self.wb, src(self)),
            Form::Cps => format!("{o}{s} w{}, w{}", self.wb, self.ws),
            Form::WsWd if matches!(self.op, Op::Se | Op::Ze | Op::Ff1l | Op::Ff1r | Op::Fbcl) => {
                format!(
                    "{o} {}, {}",
                    src(self),
                    operand_text(self.dst_mode, self.wd, 0)
                )
            }
            Form::WsWd => format!(
                "{o}{s} {}, {}",
                src(self),
                operand_text(self.dst_mode, self.wd, 0)
            ),
            Form::Wd => format!("{o}{s} {}", operand_text(self.dst_mode, self.wd, 0)),
            Form::ShiftLit => format!("{o}.w w{}, #0x{:x}, w{}", self.wb, self.literal, self.wd),
            Form::ShiftReg => format!("{o}.w w{}, w{}, w{}", self.wb, self.ws, self.wd),
            Form::MulW => format!("{o} w{}, {}, w{}", self.wb, src(self), self.wd),
            Form::Div => format!("{o} w{}, w{}", self.wb, self.ws),
            Form::Tblrd | Form::Tblwt => {
                format!(
                    "{o}{s} {}, {}",
                    src(self),
                    operand_text(self.dst_mode, self.wd, 0)
                )
            }
            Form::MovdRd => format!("mov.d {}, w{}", src(self), self.wd),
            Form::MovdWr => format!(
                "mov.d w{}, {}",
                self.ws,
                operand_text(self.dst_mode, self.wd, 0)
            ),
            Form::Exch => format!("exch w{}, w{}", self.ws, self.wd),
            Form::Swap => format!("swap{s} w{}", self.ws),
            Form::Pwrsav => format!("pwrsav #0x{:x}", self.literal),
        }
    }
}
