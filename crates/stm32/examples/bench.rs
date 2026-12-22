//! Simulation speed of an STM32F103 program: simulated seconds per wall
//! second, and a fingerprint of the pin events and serial output.
//!
//! `cargo run --release -p stm32 --example bench -- program.elf [seconds]`,
//! e.g. with `crates/stm32/tests/firmware/chip-f103.elf`. The run is cloned
//! every 1 ms window, as the host does; compare the hash before and after a
//! change to check that the pin events and serial output stay the same.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::Instant;

use stm32::{by_name, Image, Stm32};

fn main() {
    let mut args = std::env::args().skip(1);
    let path = args.next().expect("usage: bench program.elf [seconds]");
    let secs: f64 = args.next().map_or(0.1, |s| s.parse().unwrap());
    let image = Image::parse(&std::fs::read(&path).unwrap(), 0x0800_0000).unwrap();
    let v = by_name("STM32F103C8").unwrap();
    let mut chip = Stm32::new(v, &image, v.hse).unwrap();
    let mut h = DefaultHasher::new();
    let mut events = 0;
    let start = Instant::now();
    // 1 ms windows, like the host.
    let steps = (secs * 1e3).round() as u32;
    for k in 1..=steps {
        let mut c = chip.clone();
        c.run_until(f64::from(k) * 1e-3);
        chip = c;
        for e in chip.take_events() {
            (e.time.to_bits(), e.pin, e.drive as u8).hash(&mut h);
            events += 1;
        }
    }
    let wall = start.elapsed().as_secs_f64();
    chip.serial_log()
        .iter()
        .for_each(|&(t, b)| (t.to_bits(), b).hash(&mut h));
    println!(
        "{path}: {:.4} sim-s/s ({secs} s in {wall:.3} s), {events} events, halted {:?}, hash {:016x}",
        secs / wall,
        chip.halted(),
        h.finish()
    );
}
