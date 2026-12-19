//! Exact comparison with the MPLAB X simulator (mdb) single-step reference
//! traces of the ips-firmware-reconstruct project: start cycle and PC of
//! every instruction, and the SFR writes mdb logged. Local only: skipped when
//! the reference files are not on this machine (they are not ours to ship).
//!
//! The mdb runs injected ADC results with a stimulus file (adc_const.scl);
//! `scl` below returns the same codes at the same cycles. mdb's NVM times are
//! fixed (erase 10 000, write 2 000 cycles) and its ADC sequence takes 48
//! cycles; the parameters are set to match.

use dspic::{trace::Kind, Analog, Dspic, DSPIC30F2010};
use std::{collections::BTreeMap, fs, path::Path};

const ROOT: &str = "/Users/chayan/Desktop/ips-firmware-reconstruct";

fn scl(ch: u8, c: u64) -> Analog {
    let mut v = 100 * (u16::from(ch) + 1);
    if c >= 3001 {
        v += 1;
    }
    if ch == 0 && c >= 3002 {
        v = if c < 3004 { 102 } else { 103 };
    }
    Analog::Code(if ch < 6 { v } else { 0 })
}

type Write = (u64, String, u16);

struct Ref {
    start: u64,
    steps: Vec<(u64, u32)>,
    writes: Vec<Write>,
    sfrs: Vec<String>,
}

fn load(name: &str) -> Ref {
    let dir = format!("{ROOT}/simulation/mdb/ref/");
    let cfg = fs::read_to_string(format!("{dir}{name}.cfg")).unwrap();
    let words: Vec<&str> = cfg.split_whitespace().collect();
    let after = |k: &str| words[words.iter().position(|w| *w == k).unwrap() + 1];
    let sfrs = words
        .windows(2)
        .filter(|w| w[0] == "sfr")
        .map(|w| w[1].to_string())
        .collect();
    let (mut steps, mut writes) = (Vec::new(), Vec::new());
    let mut last: Option<Write> = None;
    for line in fs::read_to_string(format!("{dir}{name}.txt"))
        .unwrap()
        .lines()
    {
        let p: Vec<&str> = line.split_whitespace().collect();
        if p.len() < 5 {
            continue;
        }
        let c: u64 = p[0].parse().unwrap();
        match p[1] {
            "S" => steps.push((c, u32::from_str_radix(p[3], 16).unwrap())),
            "W" => {
                let r = (c, p[2].to_string(), u16::from_str_radix(p[3], 16).unwrap());
                if last.as_ref() != Some(&r) {
                    writes.push(r.clone());
                }
                last = Some(r);
                continue;
            }
            _ => {}
        }
        last = None;
    }
    steps.truncate(after("step").parse().unwrap());
    Ref {
        start: after("cycles").parse().unwrap(),
        steps,
        writes,
        sfrs,
    }
}

/// Last value per (cycle, register), sorted.
fn last_per_cycle(xs: impl Iterator<Item = Write>) -> Vec<Write> {
    let mut d = BTreeMap::new();
    for (c, n, v) in xs {
        d.insert((c, n), v);
    }
    d.into_iter().map(|((c, n), v)| (c, n, v)).collect()
}

fn compare(name: &str) {
    let hex = format!("{ROOT}/source/Pilot.hex");
    if !Path::new(&hex).exists()
        || !Path::new(&format!("{ROOT}/simulation/mdb/ref/{name}.txt")).exists()
    {
        eprintln!("{name}: reference files not present: skipped");
        return;
    }
    let r = load(name);
    let ee: Vec<u16> = fs::read_to_string(format!("{ROOT}/simulation/mdb/ref/ee_zero.txt"))
        .unwrap()
        .split_whitespace()
        .map(|x| u16::from_str_radix(x, 16).unwrap())
        .collect();
    let words = dspic::hex::parse(&fs::read_to_string(&hex).unwrap()).unwrap();
    let mut d = Dspic::new(&DSPIC30F2010, &words, Some(&ee));
    d.params.nvm_write_cycles = 2000;
    d.params.nvm_erase_cycles = 10_000;
    d.params.adc_conv_tad = 3;
    d.analog_fn = Some(scl);
    if r.start > 0 {
        d.run(r.steps[0].0).unwrap();
    }
    d.set_trace(true);
    let mut mine = Vec::new();
    let last_c = r.steps.last().unwrap().0;
    d.run_steps(last_c + 1, Some(&mut mine), r.steps.len())
        .unwrap();

    if let Some(k) = r.steps.iter().zip(&mine).position(|(a, b)| a != b) {
        for j in k.saturating_sub(6)..(k + 4).min(mine.len()) {
            eprintln!(
                "  {j:6} mdb {:9} {:5x}   sim {:9} {:5x}",
                r.steps[j].0, r.steps[j].1, mine[j].0, mine[j].1
            );
        }
        panic!("{name}: first step divergence at step {k}");
    }
    assert_eq!(mine.len(), r.steps.len(), "{name}: step count");

    let skip = |n: &str| n == "NVMKEY" || n.starts_with("ADCBUF");
    let first = r.steps[0].0;
    let ref_w = last_per_cycle(
        r.writes
            .iter()
            .filter(|w| {
                (first..=last_c).contains(&w.0) && !skip(&w.1) && !(w.1 == "ADCON2" && w.2 == 0)
            })
            .cloned(),
    );
    let my_w = last_per_cycle(d.trace.as_ref().unwrap().iter().filter_map(|rec| {
        let (n, v) = match &rec.kind {
            Kind::Sfr(n, _, _, new, _) => (*n, *new),
            Kind::Hw(n, v) => (*n, *v),
            _ => return None,
        };
        (rec.cycle <= last_c && !skip(n) && r.sfrs.iter().any(|s| s == n))
            .then(|| (rec.cycle, n.to_string(), v))
    }));
    if let Some(k) = ref_w.iter().zip(&my_w).position(|(a, b)| a != b) {
        for j in k.saturating_sub(3)..(k + 3).min(ref_w.len()).min(my_w.len()) {
            eprintln!("  mdb {:?}   sim {:?}", ref_w[j], my_w[j]);
        }
        panic!("{name}: first SFR-write divergence at write {k}");
    }
    assert_eq!(ref_w.len(), my_w.len(), "{name}: SFR write count");
    eprintln!(
        "{name}: {} steps and {} SFR writes identical",
        mine.len(),
        ref_w.len()
    );
}

#[test]
fn matches_mdb_from_reset() {
    compare("trace_reset");
}

#[test]
fn matches_mdb_eeprom_save() {
    compare("trace_eeprom");
}
