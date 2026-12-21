//! A real Arduino-ESP32 sketch (`tests/firmware/arduino/i2c`, built by
//! `arduino/build.sh i2c`; skipped when missing) drives Wire (ESP-IDF's
//! `i2c_master` driver on I2C0, SDA = GPIO21, SCL = GPIO22) against a
//! bit-level memory device at 0x50: a write, a write + repeated-start read,
//! and a probe of an absent address.

mod common;

use common::{Bus, Slave};
use esp32::{Esp32, Image};

#[test]
fn arduino_wire_talks_to_a_memory_device() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/arduino-esp32/i2c.ino.merged.bin"
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run tests/firmware/arduino/build.sh i2c first");
        return;
    };
    let mut chip = Esp32::new(&Image::parse(&data).unwrap()).unwrap();
    chip.set_input(3, Some(true));
    let mut slave = Slave::new(0x50);
    let mut bus = Bus::new(22, 21);
    let text = |c: &Esp32| -> String { c.serial_log().iter().map(|e| char::from(e.1)).collect() };
    let mut t = 0.0;
    while t < 0.2 && !text(&chip).contains("absent") {
        // Small steps, smaller still while the bus is in use: the lines' levels
        // and the slave's answer reach the chip at the end of a step, which
        // must come before the master samples SDA.
        t += if bus.busy(&slave) { 1e-6 } else { 2e-6 };
        bus.run(&mut chip, &mut slave, t);
        assert_eq!(chip.halted(), None);
    }
    chip.run_until(t + 2e-3);
    assert_eq!(text(&chip), "write 0\nread 0 2 a5 3c\nabsent 2\n");

    // What went over the bus: (byte, acknowledged).
    let ack = |b: &[u8]| b.iter().map(|&x| (x, true)).collect::<Vec<_>>();
    let mut read = ack(&[0xa1, 0xa5]);
    read.push((0x3c, false));
    assert_eq!(
        slave.log,
        [
            ack(&[0xa0, 0x10, 0xa5, 0x3c]),
            ack(&[0xa0, 0x10]),
            read,
            vec![(0xa2, false)],
        ]
    );
    assert_eq!(slave.mem[0x10..0x12], [0xa5, 0x3c]);

    // Wire's default 100 kHz: SCL periods within a byte (a repeated START
    // takes 15 µs, gaps between commands more).
    let rises = bus.scl_rises();
    let periods: Vec<f64> = rises
        .windows(2)
        .map(|w| w[1] - w[0])
        .filter(|&p| p < 12e-6)
        .collect();
    assert!(periods.len() > 50, "{periods:?}");
    for p in periods {
        assert!((p - 10e-6).abs() < 0.2e-6, "SCL period {p}");
    }
}
