//! Step-loop throughput on four workloads (best of 3 runs), plus a state
//! digest so a change can be checked for identical behaviour.
//!
//! cargo run -p pic --release --example picbench [workload name filter]

use pic::{asm, by_name, parse_hex, Pic};
use std::time::Instant;

const TIGHT: &str = "        org 0
loop:   decfsz 0x20, f
        goto loop
        incf 0x21, f
        goto loop";

// TMR0 (1:2) and TMR1 overflow interrupts; the ISR counts and clears them.
const TIMERS: &str = "        org 0
        goto main
        org 4
        btfsc INTCON, T0IF
        incf 0x70, f
        bcf INTCON, T0IF
        banksel PIR1
        btfsc PIR1, TMR1IF
        incf 0x71, f
        bcf PIR1, TMR1IF
        retfie
main:   banksel OPTION_REG
        movlw b'00000000'
        movwf OPTION_REG
        bsf PIE1, TMR1IE
        banksel T1CON
        movlw b'00000001'
        movwf T1CON
        movlw b'11100000'
        movwf INTCON
loop:   incf 0x20, f
        goto loop";

// PORTB all inputs (reset state), RB change interrupt flag polled, WDT on.
const PORTB_WDT: &str = "        org 0
loop:   clrwdt
        movf PORTB, w
        movwf 0x20
        bcf INTCON, RBIF
        goto loop";

// Sleep, woken by the watchdog (about 18 ms each).
const SLEEP: &str = "        org 0
loop:   sleep
        incf 0x20, f
        goto loop";

fn load(device: &str, config: u16, src: &str) -> Pic {
    let data = by_name(device).unwrap();
    let dev = pic::Device::new(data);
    let src = format!("{src}\n        org 0x2007\n        dw {config:#06x}\n");
    let image = parse_hex(&asm::to_hex(&asm::assemble(&dev, &src).unwrap())).unwrap();
    Pic::new(data, &image, 4e6)
}

fn digest(m: &mut Pic) -> u64 {
    let mut h = m.cycle() ^ (u64::from(m.pc()) << 48) ^ m.instructions;
    for a in 0..0x200 {
        h = h.wrapping_mul(0x100_0000_01B3) ^ u64::from(m.peek(a));
    }
    for e in m.take_events() {
        h = h.wrapping_mul(0x100_0000_01B3) ^ e.time ^ (e.pin as u64) << 40;
    }
    h
}

fn main() {
    let cases: [(&str, &str, u16, &str, u64); 4] = [
        ("tight loop", "PIC16F877A", 0x3F39, TIGHT, 3_000_000),
        ("timers + irq", "PIC16F877A", 0x3F39, TIMERS, 3_000_000),
        ("portb + wdt", "PIC16F628A", 0x3F3C, PORTB_WDT, 3_000_000),
        ("sleep (wdt)", "PIC16F877A", 0x3F3D, SLEEP, 30_000_000),
    ];
    let filter = std::env::args().nth(1).unwrap_or_default();
    for (name, dev, config, src, cycles) in cases {
        if !name.contains(&filter) {
            continue;
        }
        let mut best = f64::MAX;
        let mut dg = 0;
        for _ in 0..3 {
            let mut m = load(dev, config, src);
            if dev == "PIC16F628A" {
                // Outside levels on RB0..RB3.
                for k in 0..4 {
                    m.set_input(8 + k, Some(k % 2 == 0));
                }
            }
            let t = Instant::now();
            // Run in 1000-cycle slices, as the engine does.
            let mut c = 0;
            while c < cycles {
                c += 1000;
                m.run(c).unwrap();
            }
            best = best.min(t.elapsed().as_secs_f64());
            dg = digest(&mut m);
        }
        println!(
            "{name:14} {:7.1} ms  {:7.2} Mcyc/s  digest {dg:016x}",
            best * 1e3,
            cycles as f64 / best / 1e6
        );
    }
}
