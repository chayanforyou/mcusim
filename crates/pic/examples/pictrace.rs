//! Run a program and print its instruction trace in the format of
//! tools/mdb/MdbStep ("S <cycle> <pc>" per step, "D <step> <bytes> W <w>",
//! "E <cycle> <pc>"), to compare against the MPLAB simulator.
//!
//! pictrace --device PIC16F877A (--asm prog.asm | --hex prog.hex) [--hex-out out.hex]
//!          [--steps N] [--ee-cycles N] [--dump N] [--fosc MHz] [--pin NAME=0|1|volts]...

use pic::{asm, by_name, parse_hex, Pic};
use std::{env, fs, process};

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let get = |k: &str| {
        args.iter()
            .position(|a| a == k)
            .map(|i| args[i + 1].clone())
    };
    let fail = |m: String| -> ! {
        eprintln!("{m}");
        process::exit(2)
    };
    let data = by_name(&get("--device").unwrap_or_else(|| fail("--device needed".into())))
        .unwrap_or_else(|| fail("unknown device".into()));
    let dev = pic::Device::new(data);
    let hex = if let Some(a) = get("--asm") {
        let src = fs::read_to_string(&a).unwrap_or_else(|e| fail(format!("{a}: {e}")));
        let words = asm::assemble(&dev, &src).unwrap_or_else(|e| fail(e));
        asm::to_hex(&words)
    } else {
        let h = get("--hex").unwrap_or_else(|| fail("--asm or --hex needed".into()));
        fs::read_to_string(&h).unwrap_or_else(|e| fail(format!("{h}: {e}")))
    };
    if let Some(out) = get("--hex-out") {
        fs::write(out, &hex).unwrap();
    }
    let image = parse_hex(&hex).unwrap_or_else(|e| fail(e));
    let fosc = get("--fosc").map_or(4.0, |f| f.parse().unwrap()) * 1e6;
    let mut m = Pic::new(data, &image, fosc);
    if let Some(c) = get("--ee-cycles") {
        // The MPLAB simulator times an EEPROM write as a fixed cycle count.
        m.params.eeprom_write = c.parse::<f64>().unwrap() * 4.0 / fosc;
    }
    let names = m.device().pin_names();
    for (i, a) in args.iter().enumerate() {
        if a == "--pin" {
            let (n, v) = args[i + 1].split_once('=').unwrap();
            let pins = m.device().pins();
            let k = names
                .iter()
                .position(|x| x == n)
                .or_else(|| {
                    m.device()
                        .pin_of(n)
                        .and_then(|pb| pins.iter().position(|&q| q == pb))
                })
                .unwrap_or_else(|| fail(format!("no pin {n}")));
            match v {
                "0" | "1" => m.set_input(k, Some(v == "1")),
                _ => m.set_analog(k, v.parse().unwrap()),
            }
        }
    }
    let steps: usize = get("--steps").map_or(1000, |s| s.parse().unwrap());
    let dump: u16 = get("--dump").map_or(0, |s| s.parse().unwrap());
    let mut log = Vec::new();
    m.run_steps(u64::MAX, Some(&mut log), steps).unwrap();
    let mut out = String::new();
    for (c, pc) in &log {
        out.push_str(&format!("S {c} {pc:x}\n"));
    }
    if dump > 0 {
        out.push_str(&format!("D {steps}"));
        for a in 0..dump {
            out.push_str(&format!(" {:02x}", m.peek(a)));
        }
        out.push_str(&format!(" W {:02x}\n", m.w()));
    }
    out.push_str(&format!("E {} {:x}\n", m.cycle(), m.pc()));
    print!("{out}");
}
