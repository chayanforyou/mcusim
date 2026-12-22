//! Run a dsPIC30F HEX and print what it did.
//!
//!     cargo run -p dspic --release --example dspicrun -- FILE.hex [--cycles N]
//!         [--device 2010|4013] [--an K=CODE]... [--in RD0=1]... [--dump]
//!
//! `--dump` prints every pin change, PWM state, interrupt and EEPROM write,
//! the final state and the PWM edges of the last 100 000 cycles, one record
//! per line (the format of the differential test against the Python model).

use dspic::{trace::Kind, Analog, Dspic, DSPIC30F2010, DSPIC30F4013};
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut path = None;
    let (mut cycles, mut dump, mut dev) = (24_576_000u64, false, &DSPIC30F2010);
    let mut an = Vec::new();
    let mut inputs = Vec::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--cycles" => cycles = it.next().expect("N").parse().expect("cycles"),
            "--dump" => dump = true,
            "--device" => {
                dev = if it.next().map(String::as_str) == Some("4013") {
                    &DSPIC30F4013
                } else {
                    &DSPIC30F2010
                }
            }
            "--an" => {
                let (k, v) = it.next().expect("K=CODE").split_once('=').expect("K=CODE");
                an.push((
                    k.parse::<usize>().expect("K"),
                    v.parse::<u16>().expect("CODE"),
                ));
            }
            "--in" => {
                let (p, v) = it.next().expect("RXn=L").split_once('=').expect("RXn=L");
                let port = p.chars().nth(1).expect("port");
                inputs.push((port, p[2..].parse::<u8>().expect("bit"), v == "1"));
            }
            _ => path = Some(a.clone()),
        }
    }
    let text = std::fs::read_to_string(path.expect("HEX file")).expect("read HEX");
    let words = dspic::hex::parse(&text).expect("parse HEX");
    let mut d = Dspic::new(dev, &words, None);
    for (k, v) in an {
        d.analog[k] = Analog::Code(v);
    }
    for (p, b, l) in inputs {
        d.set_input(p, b, l).expect("input");
    }
    d.set_trace(dump);
    d.trace_sfr_unchanged = false;
    let t = Instant::now();
    let res = d.run(cycles);
    let secs = t.elapsed().as_secs_f64();
    if dump {
        for r in d.trace.as_ref().expect("trace") {
            match &r.kind {
                Kind::Pin(p, b, l) => {
                    let l = l.map_or("None".to_string(), |l| u8::from(l).to_string());
                    println!("pin {} R{p}{b} {l}", r.cycle);
                }
                Kind::Int(v, pc) => println!("int {} {v} {pc:x}", r.cycle),
                Kind::Eeprom(k, a, v) => println!("ee {} {k} {a:x} {v:x}", r.cycle),
                _ => {}
            }
        }
        for (c, s) in &d.pwm_log {
            println!(
                "pwm {c} {} {} {} {} {} {} {:x} {:x} {:x} {:x} {}",
                s.period_start,
                s.period,
                s.ptper,
                s.pdc[0],
                s.pdc[1],
                s.pdc[2],
                s.ovdcon,
                s.pwmcon1,
                s.dtcon1,
                s.ptcon,
                u8::from(s.running)
            );
        }
        println!("final {} {:x}", d.cycle(), d.pc());
        let ram: Vec<String> = (0..0xA00 / 2)
            .map(|i| format!("{:x}", d.memory[i]))
            .collect();
        println!("mem {}", ram.join(" "));
        let ee: Vec<String> = d.eeprom.iter().map(|w| format!("{w:x}")).collect();
        println!("eeprom {}", ee.join(" "));
        let c = d.cycle();
        for (k, e) in d.pwm_edges(c.saturating_sub(100_000), c).iter().enumerate() {
            let s: Vec<String> = e
                .iter()
                .map(|(t, v)| format!("{t}:{}", u8::from(*v)))
                .collect();
            println!("edges {k} {}", s.join(" "));
        }
    }
    let (ni, nint) = d.stats();
    eprintln!(
        "{}: {} cycles ({:.3} s simulated) in {secs:.3} s = {:.1} M cycles/s, {ni} instructions, {nint} interrupts, {} warnings",
        match res { Ok(_) => "ok".to_string(), Err(e) => format!("stopped: {e}") },
        d.cycle(),
        d.cycle() as f64 / 24_576_000.0,
        d.cycle() as f64 / secs / 1e6,
        d.warnings.len()
    );
}
