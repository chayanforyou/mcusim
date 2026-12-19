//! Run a program and print its serial output (development aid):
//! `esp32run <file> [seconds]`. Environment: TRACE=1 prints each ROM call;
//! TIMES=1 the time of each serial byte; HIST=n the last n PCs run; REGS=1
//! both CPUs' registers, and PEEK=<hex address> four words there.
use esp32::{Esp32, Image};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let data = std::fs::read(&a[1]).unwrap();
    let t: f64 = a.get(2).map_or(0.5, |s| s.parse().unwrap());
    let env = |k: &str| std::env::var(k).ok();
    let mut chip = Esp32::new(&Image::parse(&data).unwrap()).unwrap();
    // GPIO3 (U0RXD) idles high, as the board's USB-UART bridge drives it.
    chip.set_input(3, Some(true));
    if let Some(n) = env("HIST") {
        chip.record(n.parse().unwrap_or(200));
    }
    chip.trace_rom(env("TRACE").is_some());
    let mut k = 0.0;
    while k < t && chip.halted().is_none() {
        k += 1e-3;
        chip.run_until(k);
    }
    let mut last = (9, 0);
    for (k, pc) in chip.history() {
        if (k, pc) != last {
            eprintln!("cpu{k} {pc:08x}");
        }
        last = (k, pc);
    }
    if env("TIMES").is_some() {
        for (t, b) in chip.serial_log() {
            eprintln!("{t:.6} {:?}", char::from(b));
        }
    }
    if env("REGS").is_some() {
        for core in 0..2 {
            let r: Vec<String> = (0..16)
                .map(|n| format!("{:08x}", chip.reg(core, n)))
                .collect();
            eprintln!("cpu{core} {}", r.join(" "));
        }
    }
    if let Some(a) = env("PEEK") {
        let a = u32::from_str_radix(a.trim_start_matches("0x"), 16).unwrap_or(0);
        let w: Vec<String> = (0..4)
            .map(|k| format!("{:08x?}", chip.peek(a + 4 * k)))
            .collect();
        eprintln!("{a:08x}: {}", w.join(" "));
    }
    let s: String = chip
        .serial_log()
        .iter()
        .map(|&(_, b)| char::from(b))
        .collect();
    println!(
        "t={:.4} pc={:08x?} halted={:?}\n{s}",
        chip.time(),
        chip.pcs(),
        chip.halted()
    );
}
