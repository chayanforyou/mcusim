//! Simulation speed on a busy loop: `cargo run --release -p avr --example speed`.

use avr::Atmega328p;
use std::time::Instant;

fn main() {
    // loop: inc r16; subi r17, 1; sbci r18, 0; rjmp loop
    let words: [u16; 4] = [0x9503, 0x5011, 0x4020, 0xCFFC];
    let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
    let mut m = Atmega328p::new(&bytes, 16e6).unwrap();
    let cycles = 160_000_000;
    let t = Instant::now();
    m.run(cycles);
    let s = t.elapsed().as_secs_f64();
    println!(
        "{:.1} M cycles/s ({:.2}× real time at 16 MHz)",
        cycles as f64 / s / 1e6,
        cycles as f64 / s / 16e6
    );
}
