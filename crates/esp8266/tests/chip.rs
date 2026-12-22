//! Runs `tests/firmware/chip.c` (built by `build.sh` with the Arduino
//! core's xtensa-lx106-elf-gcc) from its ELF file and from the Arduino
//! `.bin` (eboot + program; the program is entered directly).

use esp8266::{Drive, Esp8266, Image, PinEvent};

fn text(chip: &Esp8266) -> String {
    chip.serial_log()
        .iter()
        .map(|&(_, b)| char::from(b))
        .collect()
}

/// Times (s) at which `pin` was driven high / low.
fn edges(events: &[PinEvent], pin: usize, drive: Drive) -> Vec<f64> {
    events
        .iter()
        .filter(|e| e.pin == pin && e.drive == drive)
        .map(|e| e.time)
        .collect()
}

fn run(file: &str) {
    let data = std::fs::read(format!(
        "{}/tests/firmware/{file}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    let mut chip = Esp8266::new(&Image::parse(&data).unwrap()).unwrap();
    chip.set_input(5, Some(false));
    // MISO high: the HSPI byte reads 0xFF.
    chip.set_input(12, Some(true));
    let mut events = Vec::new();
    // Run in slices, as the circuit bridge does.
    let mut t = 0.0;
    while t < 0.06 {
        t += 1e-4;
        chip.run_until(t);
        events.extend(chip.take_events());
        assert_eq!(chip.halted(), None, "{}", text(&chip));
    }
    let out = text(&chip);
    assert_eq!(
        out,
        "boot 80\ndiv -14 -2 333333 4886718\nfloat 337 -75 2500\n\
         mem hello 0 ab  |00be\nflash 55667797 55667788 99aabbcc\nspi 12345678 cafef00d\n\
         hspi ff\ngpio\nfrc1 4\ncpu 160\nready\n"
    );

    // GPIO2: 1 ms pulses at 80 MHz, then one at 160 MHz (ets_delay_us
    // follows ets_update_cpu_frequency).
    let up = edges(&events, 2, Drive::High);
    let down = edges(&events, 2, Drive::Low);
    assert_eq!(up.len(), 3, "{events:?}");
    for (u, d) in up.iter().zip(&down[1..]) {
        assert!((d - u - 1e-3).abs() < 2e-6, "GPIO2 high for {}", d - u);
    }
    // FRC1 every 500 µs (80 × 500 APB cycles).
    let mut t4 = edges(&events, 4, Drive::High);
    t4.extend(edges(&events, 4, Drive::Low));
    t4.sort_by(f64::total_cmp);
    let t4 = &t4[1..]; // the first entry is the output enable (low)
    assert_eq!(t4.len(), 4);
    for w in t4.windows(2) {
        assert!(
            (w[1] - w[0] - 500e-6).abs() < 1e-6,
            "FRC1 period {}",
            w[1] - w[0]
        );
    }
    // HSPI: 8 SCK pulses at 1 MHz with CS low around them, 0xA5 on MOSI.
    let sck = edges(&events, 14, Drive::High);
    assert_eq!(sck.len(), 8, "{events:?}");
    for w in sck.windows(2) {
        assert!(
            (w[1] - w[0] - 1e-6).abs() < 1e-9,
            "SCK period {}",
            w[1] - w[0]
        );
    }
    let cs = edges(&events, 15, Drive::Low);
    assert!(cs.len() == 1 && cs[0] < sck[0], "{cs:?}");
    let mosi_at = |t: f64| {
        events
            .iter()
            .rev()
            .find(|e| e.pin == 13 && e.time <= t)
            .is_some_and(|e| e.drive == Drive::High)
    };
    let byte = sck.iter().fold(0u8, |b, &t| b << 1 | u8::from(mosi_at(t)));
    assert_eq!(byte, 0xa5);
    assert_eq!(chip.drives()[16], Drive::High);
    assert_eq!(chip.cpu_hz(), 160e6);

    // A rising edge on GPIO5, then console input.
    chip.set_input(5, Some(true));
    chip.send_serial(b"ok!");
    chip.run_until(0.0605);
    chip.set_input(5, Some(false));
    // MISO high: the HSPI byte reads 0xFF.
    chip.set_input(12, Some(true));
    chip.run_until(0.061);
    chip.set_input(5, Some(true));
    chip.run_until(0.062);
    let out = text(&chip);
    assert!(out.ends_with("ready\ngpio 1\nOK!gpio 2\n"), "{out:?}");
}

#[test]
fn runs_the_elf() {
    run("chip.elf");
}

#[test]
fn runs_the_arduino_bin() {
    run("chip.bin");
}
