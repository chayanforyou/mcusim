//! Run a program and print its serial output (development aid).
use esp8266::{Esp8266, Image};
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let data = std::fs::read(&a[1]).unwrap();
    let t: f64 = a.get(2).map_or(0.5, |s| s.parse().unwrap());
    let mut chip = Esp8266::new(&Image::parse(&data).unwrap()).unwrap();
    chip.trace_rom(std::env::var("TRACE").is_ok());
    let mut k = 0.0;
    while k < t && chip.halted().is_none() {
        k += 1e-3;
        chip.run_until(k);
    }
    let s: String = chip
        .serial_log()
        .iter()
        .map(|&(_, b)| char::from(b))
        .collect();
    println!(
        "t={:.4} pc={:08x} halted={:?}\n{}",
        chip.time(),
        chip.pc(),
        chip.halted(),
        s
    );
}
