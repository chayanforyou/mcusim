//! A minimal assembler for the 14-bit midrange instruction set, for tests
//! and examples: one instruction per line, `label:` definitions, `org N`,
//! `dw N`, `NAME equ N`, numbers in decimal, `0x..` or `b'..'`, `;` comments.
//! Operands: `f`, `f, d` (d = `w`/`f`/0/1), `f, b`, `k`. SFR names of the
//! chosen device may be used as file addresses (low 7 bits are encoded).

use crate::device::Device;
use std::collections::HashMap;

/// Assemble `src` for `dev`; returns program words by address.
pub fn assemble(dev: &Device, src: &str) -> Result<Vec<(u16, u16)>, String> {
    let mut syms: HashMap<String, i64> = HashMap::new();
    for &(a, name, ..) in dev.data.sfrs {
        syms.insert(name.to_ascii_uppercase(), i64::from(a));
    }
    for (name, _, bit, w) in dev.data.fields {
        if *w == 1 {
            syms.entry(name.to_ascii_uppercase())
                .or_insert(i64::from(*bit));
        }
    }
    for (name, v) in [("RP0", 5), ("RP1", 6), ("W", 0), ("F", 1)] {
        syms.entry(name.into()).or_insert(v);
    }
    // Alternative spellings used across the device headers.
    for (a, b) in [
        ("T0IF", "TMR0IF"),
        ("T0IE", "TMR0IE"),
        ("EEDATA", "EEDAT"),
        ("GO", "GO_NDONE"),
        ("GO", "GO_DONE"),
    ] {
        if let Some(v) = syms.get(a).or_else(|| syms.get(b)).copied() {
            syms.entry(a.into()).or_insert(v);
            syms.entry(b.into()).or_insert(v);
        }
    }
    // Pass 1: labels and equates.
    let lines: Vec<(usize, String)> = src
        .lines()
        .enumerate()
        .map(|(n, l)| (n + 1, l.split(';').next().unwrap_or("").trim().to_string()))
        .collect();
    let mut pc: i64 = 0;
    for (n, line) in &lines {
        let mut rest = line.as_str();
        if let Some((label, r)) = rest.split_once(':') {
            syms.insert(label.trim().to_ascii_uppercase(), pc);
            rest = r.trim();
        }
        let mut it = rest.split_whitespace();
        let Some(m) = it.next() else { continue };
        if it
            .clone()
            .next()
            .is_some_and(|w| w.eq_ignore_ascii_case("equ"))
        {
            let v = rest[m.len()..].trim_start()[3..].trim();
            syms.insert(
                m.to_ascii_uppercase(),
                value(v.trim(), &syms).map_err(|e| format!("line {n}: {e}"))?,
            );
            continue;
        }
        if m.eq_ignore_ascii_case("org") {
            pc = value(rest[3..].trim(), &syms).map_err(|e| format!("line {n}: {e}"))?;
            continue;
        }
        pc += if m.eq_ignore_ascii_case("banksel") {
            2
        } else {
            1
        };
    }
    // Pass 2: encode.
    let mut out = Vec::new();
    pc = 0;
    for (n, line) in &lines {
        let rest = line
            .split_once(':')
            .map_or(line.as_str(), |(_, r)| r.trim());
        let (m, ops) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
        if m.is_empty() || ops.trim_start().to_ascii_lowercase().starts_with("equ") {
            continue;
        }
        let err = |e: String| format!("line {n}: {e}");
        if m.eq_ignore_ascii_case("org") {
            pc = value(ops.trim(), &syms).map_err(err)?;
            continue;
        }
        if m.eq_ignore_ascii_case("banksel") {
            // Two words: RP0 and RP1 from address bits 7 and 8.
            let a = value(ops.trim(), &syms).map_err(err)?;
            for (bit, rp) in [(7, 5), (8, 6)] {
                let op = if a >> bit & 1 == 1 { 0x1400 } else { 0x1000 };
                out.push((pc as u16, op | rp << 7 | 0x03));
                pc += 1;
            }
            continue;
        }
        let ops: Vec<i64> = if ops.trim().is_empty() {
            Vec::new()
        } else {
            ops.split(',')
                .map(|o| operand(o.trim(), &syms))
                .collect::<Result<_, _>>()
                .map_err(err)?
        };
        let w = encode(&m.to_ascii_lowercase(), &ops).map_err(err)?;
        out.push((pc as u16, w));
        pc += 1;
    }
    Ok(out)
}

fn operand(o: &str, syms: &HashMap<String, i64>) -> Result<i64, String> {
    match o.to_ascii_lowercase().as_str() {
        "w" => Ok(0),
        "f" => Ok(1),
        _ => value(o, syms),
    }
}

fn value(s: &str, syms: &HashMap<String, i64>) -> Result<i64, String> {
    let s = s.trim();
    if let Some((a, b)) = s.split_once('+') {
        return Ok(value(a, syms)? + value(b, syms)?);
    }
    let l = s.to_ascii_lowercase();
    let r = if let Some(h) = l.strip_prefix("0x") {
        i64::from_str_radix(h, 16).ok()
    } else if let Some(b) = l.strip_prefix("b'").and_then(|b| b.strip_suffix('\'')) {
        i64::from_str_radix(b, 2).ok()
    } else if l.starts_with(|c: char| c.is_ascii_digit() || c == '-') {
        l.parse().ok()
    } else {
        syms.get(&s.to_ascii_uppercase()).copied()
    };
    r.ok_or_else(|| format!("unknown value '{s}'"))
}

fn encode(m: &str, o: &[i64]) -> Result<u16, String> {
    let n = |k: usize| -> Result<u16, String> {
        o.get(k)
            .map(|v| *v as u16)
            .ok_or(format!("{m}: missing operand"))
    };
    let f = |k: usize| -> Result<u16, String> { Ok(n(k)? & 0x7F) };
    let fd = |op: u16| -> Result<u16, String> { Ok(op << 8 | (n(1)? & 1) << 7 | f(0)?) };
    let fb = |op: u16| -> Result<u16, String> { Ok(op << 10 | (n(1)? & 7) << 7 | f(0)?) };
    let k8 = |op: u16| -> Result<u16, String> { Ok(op << 8 | (n(0)? & 0xFF)) };
    Ok(match m {
        "nop" => 0x0000,
        "return" => 0x0008,
        "retfie" => 0x0009,
        "option" => 0x0062,
        "sleep" => 0x0063,
        "clrwdt" => 0x0064,
        "tris" => 0x0060 | (n(0)? & 7),
        "movwf" => 0x0080 | f(0)?,
        "clrw" => 0x0100,
        "clrf" => 0x0180 | f(0)?,
        "subwf" => fd(0x02)?,
        "decf" => fd(0x03)?,
        "iorwf" => fd(0x04)?,
        "andwf" => fd(0x05)?,
        "xorwf" => fd(0x06)?,
        "addwf" => fd(0x07)?,
        "movf" => fd(0x08)?,
        "comf" => fd(0x09)?,
        "incf" => fd(0x0A)?,
        "decfsz" => fd(0x0B)?,
        "rrf" => fd(0x0C)?,
        "rlf" => fd(0x0D)?,
        "swapf" => fd(0x0E)?,
        "incfsz" => fd(0x0F)?,
        "bcf" => fb(0x4)?,
        "bsf" => fb(0x5)?,
        "btfsc" => fb(0x6)?,
        "btfss" => fb(0x7)?,
        "call" => 0x2000 | (n(0)? & 0x7FF),
        "goto" => 0x2800 | (n(0)? & 0x7FF),
        "movlw" => k8(0x30)?,
        "retlw" => k8(0x34)?,
        "iorlw" => k8(0x38)?,
        "andlw" => k8(0x39)?,
        "xorlw" => k8(0x3A)?,
        "sublw" => k8(0x3C)?,
        "addlw" => k8(0x3E)?,
        "dw" => n(0)? & 0x3FFF,
        _ => return Err(format!("unknown instruction '{m}'")),
    })
}

/// Intel HEX text (INHX32, byte address = 2 × word address) for `words`.
pub fn to_hex(words: &[(u16, u16)]) -> String {
    let mut out = String::from(":020000040000FA\n");
    for &(a, w) in words {
        let addr = u32::from(a) * 2;
        let rec = [2, (addr >> 8) as u8, addr as u8, 0, w as u8, (w >> 8) as u8];
        let sum = rec
            .iter()
            .fold(0u8, |s, b| s.wrapping_add(*b))
            .wrapping_neg();
        out.push(':');
        for b in rec.iter().chain([sum].iter()) {
            out.push_str(&format!("{b:02X}"));
        }
        out.push('\n');
    }
    out + ":00000001FF\n"
}
