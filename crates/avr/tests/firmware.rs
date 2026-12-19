//! Programs compiled with avr-gcc (`tests/firmware`, rebuilt by `build.sh`)
//! on the bare device, pins reading back what they drive. The self-test's
//! expected output was produced by simavr running the same program.

use avr::{hex, Atmega328p, Stop};

fn load(name: &str) -> Atmega328p {
    let path = format!("{}/tests/firmware/{name}.hex", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let mut m = Atmega328p::new(&hex::parse(&text).unwrap(), 16e6).unwrap();
    m.set_rx_unconnected(true);
    m
}

/// Run for `cycles`, pins looped back; returns the serial output.
fn run(m: &mut Atmega328p, cycles: u64) -> String {
    let until = m.cycle() + cycles;
    let mut out = Vec::new();
    while m.cycle() < until {
        match m.run(until) {
            Stop::Pins => {
                m.take_events();
                m.loopback();
            }
            Stop::Break => break,
            _ => {}
        }
        out.extend(m.take_serial());
    }
    out.extend(m.take_serial());
    String::from_utf8_lossy(&out).into_owned()
}

#[test]
fn selftest_matches_simavr() {
    let mut m = load("selftest");
    let out = run(&mut m, 2_000_000);
    let path = format!(
        "{}/tests/firmware/selftest.expected",
        env!("CARGO_MANIFEST_DIR")
    );
    let expected = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    assert_eq!(out, expected, "ours:\n{out}");
    assert_eq!(m.eeprom(17), 0x5A);
}

#[test]
fn echo_answers_in_upper_case() {
    let mut m = load("echo");
    let mut out = run(&mut m, 200_000);
    m.send_serial(b"hello, avr\n");
    out += &run(&mut m, 200_000);
    assert_eq!(out, "ready\nHELLO, AVR\n");
}

#[test]
fn adc_reads_the_input_voltage() {
    let mut m = load("adc");
    m.vcc = 5.0;
    m.analog[0] = 1.25; // a quarter of AVCC: code 256
    let out = run(&mut m, 500_000);
    let codes: Vec<&str> = out.lines().collect();
    assert_eq!(codes.len(), 8, "{out}");
    assert!(codes.iter().all(|l| *l == "adc 256"), "{out}");
}

/// Two devices stepped together, `wires` joining (from, to) pins: the
/// receiving pin reads the driving pin's level one cycle later.
fn pair(
    a: &mut Atmega328p,
    b: &mut Atmega328p,
    wires: &[(bool, u8, u8)],
    cycles: u64,
) -> (String, String) {
    let level = |m: &Atmega328p, p: u8| match m.drives()[p as usize] {
        avr::Drive::High | avr::Drive::PullUp => Some(true),
        avr::Drive::Low => Some(false),
        avr::Drive::Float => None,
    };
    let (mut oa, mut ob) = (Vec::new(), Vec::new());
    for c in 1..=cycles {
        a.run(c);
        b.run(c);
        a.take_events();
        b.take_events();
        for &(a_drives, pa, pb) in wires {
            if a_drives {
                if let Some(v) = level(a, pa) {
                    b.set_pin(pb, v);
                }
            } else if let Some(v) = level(b, pb) {
                a.set_pin(pa, v);
            }
        }
        oa.extend(a.take_serial());
        ob.extend(b.take_serial());
    }
    (
        String::from_utf8_lossy(&oa).into(),
        String::from_utf8_lossy(&ob).into(),
    )
}

#[test]
fn spi_master_and_slave_on_the_bare_devices() {
    let (mut m, mut s) = (load("spi_master"), load("spi_slave"));
    let b = |k| avr::pin(0, k);
    let wires = [
        (true, b(2), b(2)),
        (true, b(3), b(3)),
        (true, b(5), b(5)),
        (false, b(4), b(4)),
    ];
    let out = pair(&mut m, &mut s, &wires, 64_000);
    assert_eq!(
        (out.0.as_str(), out.1.as_str()),
        (
            "got a5\ngot 1a\ngot 2a\ngot 3a\n",
            "rx 01\nrx 02\nrx 03\nrx 04\n"
        )
    );
}

#[test]
fn twi_master_and_slave_on_the_bare_devices() {
    // Open-drain bus with pull-ups: a line is low while either device pulls it low.
    let (mut m, mut s) = (load("twi_master"), load("twi_slave"));
    let (sda, scl) = (avr::pin(1, 4), avr::pin(1, 5));
    let (mut om, mut os) = (Vec::new(), Vec::new());
    for c in 1..=64_000 {
        m.run(c);
        s.run(c);
        m.take_events();
        s.take_events();
        for p in [sda, scl] {
            let low = |d: &Atmega328p| d.drives()[p as usize] == avr::Drive::Low;
            let high = !low(&m) && !low(&s);
            m.set_pin(p, high);
            s.set_pin(p, high);
        }
        om.extend(m.take_serial());
        os.extend(s.take_serial());
    }
    assert_eq!(
        (
            String::from_utf8_lossy(&om).as_ref(),
            String::from_utf8_lossy(&os).as_ref()
        ),
        (
            "w 08 18 28 28\nr 10 40 50 58 data ee dd\nstop\n",
            "60 80 80 a0 a8 b8 c0 \nslave 11 22\n"
        )
    );
}
