//! Time the chip alone and show what it sends: `cargo run --release -p stc8 --example stcbench -- <hex> [clock Hz]`.

use std::time::Instant;

fn main() {
    let mut args = std::env::args().skip(1);
    let hex = std::fs::read_to_string(args.next().expect("a HEX file")).expect("readable");
    let clock = args.next().map_or(11.0592e6, |a| a.parse().expect("Hz"));
    let mut chip = stc8::Stc8::new(stc8::parse_hex(&hex).expect("HEX"), clock).expect("chip");
    let start = Instant::now();
    chip.run_until(1.0);
    println!(
        "1 s in {:.0} ms, PC {:04X}, halted: {:?}",
        start.elapsed().as_secs_f64() * 1e3,
        chip.pc(),
        chip.halted()
    );
    let sent: Vec<u8> = chip.serial_log().iter().map(|&(_, b)| b).collect();
    print!("{}", String::from_utf8_lossy(&sent));
}
