//! Cycle-exact comparison with the MPLAB simulator (mdb).
//!
//! Each `tests/golden/<case>.txt` was written by `tools/mdb/pic_golden.py`
//! from an mdb run of `tests/programs/<program>.asm`. This test runs the same
//! program on our model and checks the instruction trace (start cycle and PC
//! of every instruction, as a hash), the end cycle/PC, and the first 128 data
//! bytes. Mirrors of OPTION_REG (0x81/0x181) are not compared: mdb's file
//! memory view does not show them.

use pic::{asm, by_name, parse_hex, Pic};
use std::{fs, path::Path};

const FOSC: f64 = 4e6;

/// mdb times a data EEPROM write as a fixed number of instruction cycles
/// (checked: 16F84A 4000, 16F877A 8000; the others need more than 4500).
fn mdb_ee_cycles(device: &str) -> f64 {
    if device == "PIC16F84A" {
        4000.0
    } else {
        8000.0
    }
}

/// Where we follow the datasheet and mdb does not: (case, address, reason).
const KNOWN: &[(&str, u16, &str)] = &[
    // PCFG = 000 makes RA0 analog; analog inputs read 0. mdb reads the level.
    ("a73", 0x05, "analog pin reads 0"),
];

fn fnv(lines: &str) -> u64 {
    lines.bytes().fold(0xCBF2_9CE4_8422_2325, |h, b| {
        (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01B3)
    })
}

fn check(golden: &Path) -> Result<(), String> {
    let text = fs::read_to_string(golden).unwrap();
    let get = |k: &str| {
        text.lines()
            .find_map(|l| {
                l.strip_prefix(k)
                    .and_then(|r| r.strip_prefix(' ').or(Some("")))
            })
            .map(str::trim)
            .unwrap_or_default()
    };
    let data = by_name(get("device")).ok_or("unknown device")?;
    let dev = pic::Device::new(data);
    let dir = golden.parent().unwrap().parent().unwrap();
    let prog =
        fs::read_to_string(dir.join("programs").join(format!("{}.asm", get("program")))).unwrap();
    let equ = get("equ").replace("\\n", "\n");
    let src = format!(
        "{equ}\n{prog}        org 0x2007\n        dw {}\n",
        get("config")
    );
    let image = parse_hex(&asm::to_hex(&asm::assemble(&dev, &src)?))?;
    let mut m = Pic::new(data, &image, FOSC);
    m.params.eeprom_write = mdb_ee_cycles(get("device")) * 4.0 / FOSC;
    let pins = m.device().pins();
    for p in get("pins").split_whitespace() {
        let (name, v) = p.split_once('=').unwrap();
        let pb = m.device().pin_of(name).ok_or(format!("no pin {name}"))?;
        let k = pins.iter().position(|&q| q == pb).unwrap();
        m.set_analog(k, v.parse().unwrap());
    }
    let steps: usize = get("steps").parse().unwrap();
    let mut log = Vec::new();
    m.run_steps(u64::MAX, Some(&mut log), steps)
        .map_err(|e| format!("{e:?}"))?;
    let trace: String = log.iter().map(|(c, pc)| format!("{c} {pc:x}\n")).collect();
    let mut errors = Vec::new();
    if format!("{:016x}", fnv(&trace)) != get("trace") {
        errors.push("instruction trace differs (rerun tools/mdb and diff the steps)".to_string());
    }
    let end = format!("{} {:x}", m.cycle(), m.pc());
    if end != get("end") {
        errors.push(format!("end {end}, mdb {}", get("end")));
    }
    for (a, want) in get("dump").split_whitespace().enumerate() {
        let a = a as u16;
        let case = golden.file_stem().unwrap().to_string_lossy();
        if a == 0x81 || a == 0x181 || KNOWN.iter().any(|k| k.0 == case && k.1 == a) {
            continue;
        }
        let got = format!("{:02x}", m.peek(a));
        if got != want {
            errors.push(format!("[{a:#04x}] = {got}, mdb {want}"));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

#[test]
fn matches_mdb() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden");
    let mut files: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    files.sort();
    assert!(
        files.len() >= 20,
        "golden files missing: run tools/mdb/pic_golden.py"
    );
    let failed: Vec<String> = files
        .iter()
        .filter_map(|f| {
            check(f)
                .err()
                .map(|e| format!("{}: {e}", f.file_stem().unwrap().to_string_lossy()))
        })
        .collect();
    assert!(failed.is_empty(), "{}", failed.join("\n"));
}
