//! Run an Intel HEX program on a bare ATmega328P (pins read back what they
//! drive, RXD idle) and print its serial output:
//! `cargo run --release -p avr --example run -- program.hex [cycles] [--trace]`
//! (`--trace` also prints every pin change).

use avr::{hex, Atmega328p, Stop};
use std::io::Write;

fn main() {
    let mut args = std::env::args().skip(1);
    let path = args.next().expect("usage: run <program.hex> [cycles]");
    let rest: Vec<String> = args.collect();
    let trace = rest.iter().any(|a| a == "--trace");
    let cycles: u64 = rest
        .iter()
        .find(|a| !a.starts_with("--"))
        .map_or(16_000_000, |c| c.parse().expect("cycles"));
    let text = std::fs::read_to_string(&path).expect("read the program");
    let mut m = Atmega328p::new(&hex::parse(&text).expect("Intel HEX"), 16e6).expect("device");
    m.set_rx_unconnected(true);
    let mut out = std::io::stdout();
    while m.cycle() < cycles {
        if let Stop::Pins = m.run(cycles) {
            for e in m.take_events() {
                if trace {
                    let (port, bit) = (b'B' + e.pin / 8, e.pin % 8);
                    eprintln!("{:>10} P{}{} {:?}", e.cycle, port as char, bit, e.drive);
                }
            }
            m.loopback();
        }
        out.write_all(&m.take_serial()).unwrap();
        if m.halted() {
            break;
        }
    }
    eprintln!("[{} cycles]", m.cycle());
}
