//! Mixed-signal timing benchmarks (ignored), run with
//! `cargo test --release -p engine-core --test mixed_bench -- --ignored --nocapture --test-threads=1`.
//! Each prints its run time, the accepted points and a hash of every point
//! and of the serial output, so a change meant to keep results can be checked.

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, Netlist, Source};
use std::hash::{Hash, Hasher};
use std::time::Instant;

fn part(
    id: &str,
    chip: &str,
    firmware: Option<String>,
    nets: &[(&str, &str)],
    model: &[(&str, f64)],
) -> ElementSpec {
    let names = engine_core::digital::build(chip, &Default::default(), firmware.as_deref())
        .unwrap()
        .pins;
    ElementSpec::Logic {
        id: id.into(),
        chip: chip.into(),
        pins: names
            .iter()
            .map(|(p, _)| {
                nets.iter()
                    .find(|n| n.0 == p)
                    .map_or(String::new(), |n| n.1.to_owned())
            })
            .collect(),
        model: model.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect(),
        firmware,
        power: Default::default(),
        tolerant: None,
    }
}

fn uno(firmware: String, nets: &[(&str, &str)]) -> ElementSpec {
    part("M", "atmega328p", Some(firmware), nets, &[])
}

fn supply(id: &str, node: &str, volts: f64) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: node.into(),
        neg: "0".into(),
        volts: Source::Dc(volts),
    }
}

fn r(id: &str, a: &str, b: &str, ohms: f64) -> ElementSpec {
    ElementSpec::Resistor {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        ohms,
    }
}

fn bench(name: &str, elements: Vec<ElementSpec>, tstep: f64, tstop: f64) {
    let p = TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let start = Instant::now();
    let mut m = Mixed::new(&Netlist { elements }, &p).unwrap();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let mut points = 0usize;
    let mut t = 0.0;
    while t < tstop {
        t = (t + 100e-6).min(tstop);
        m.advance(t, usize::MAX, &[], |t, x, _| {
            points += 1;
            t.to_bits().hash(&mut h);
            x.iter().for_each(|v| v.to_bits().hash(&mut h));
            true
        })
        .unwrap();
        m.serial_output().hash(&mut h);
    }
    let dt = start.elapsed().as_secs_f64();
    println!(
        "{name}: {dt:.3} s, {points} points, hash {:016x}",
        h.finish()
    );
}

/// Intel HEX text for AVR program `words`.
fn hex(words: &[u16]) -> String {
    let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
    let mut out = String::new();
    for (k, chunk) in bytes.chunks(16).enumerate() {
        let addr = (k * 16) as u16;
        let mut rec = vec![chunk.len() as u8, (addr >> 8) as u8, addr as u8, 0];
        rec.extend_from_slice(chunk);
        rec.push(
            rec.iter()
                .fold(0u8, |s, b| s.wrapping_add(*b))
                .wrapping_neg(),
        );
        out.push(':');
        out.extend(rec.iter().map(|b| format!("{b:02X}")));
        out.push('\n');
    }
    out + ":00000001FF\n"
}

/// An Uno streams 0x55 over hardware SPI at clk/2 (8 MHz) without a break
/// into an ST7735 (CS tied low): ~21 000 forecast pin events per ms.
#[test]
#[ignore]
fn bench_spi_stream() {
    let ldi = |d: u16, k: u16| 0xE000 | (k & 0xF0) << 4 | (d - 16) << 4 | (k & 0x0F);
    let out = |a: u16, r: u16| 0xB800 | (a & 0x30) << 5 | r << 4 | (a & 0x0F);
    // DDRB = SS, MOSI, SCK; SPCR = SPE | MSTR; SPSR = SPI2X; then
    // `SPDR = 0x55` every 18 cycles (a byte takes 16).
    let mut prog = vec![ldi(16, 0x2C), out(0x04, 16), ldi(16, 0x50), out(0x2C, 16)];
    prog.extend([ldi(16, 1), out(0x2D, 16), ldi(16, 0x55), out(0x2E, 16)]);
    prog.extend([0; 15]); // nop
    prog.push(0xC000 | (-17i16 as u16 & 0xFFF)); // rjmp back to `out SPDR`
    let tft = part(
        "D1",
        "st7735",
        None,
        &[("CS", "0"), ("SCL", "sck"), ("SDA", "sda"), ("DC", "vcc")],
        &[],
    );
    let elements = vec![
        uno(hex(&prog), &[("PB3", "sda"), ("PB5", "sck")]),
        tft,
        supply("V1", "vcc", 5.0),
    ];
    bench("spi_stream", elements, 1e-7, 3e-3);
}

/// An Uno reads and sets a DS1307, then a DS3231 with its 32 kHz output
/// pulled up, over TWI (as `rtc_keeps_time_over_twi` in mcu.rs).
#[test]
#[ignore]
fn bench_rtc_i2c() {
    let path = format!(
        "{}/../avr/tests/firmware/rtc.hex",
        env!("CARGO_MANIFEST_DIR")
    );
    let firmware = std::fs::read_to_string(path).unwrap();
    let bus = [("SCL", "scl"), ("SDA", "sda"), ("32K", "k32")];
    for (chip, pins) in [("ds1307", &bus[..2]), ("ds3231", &bus[..])] {
        let start = [("START", 20_818.0 * 86_400.0 + 86_399.97)];
        let elements = vec![
            uno(firmware.clone(), &[("PC4", "sda"), ("PC5", "scl")]),
            part("RTC", chip, None, pins, &start),
            supply("V1", "vcc", 5.0),
            r("R1", "vcc", "sda", 4.7e3),
            r("R2", "vcc", "scl", 4.7e3),
            r("R3", "vcc", "k32", 10e3),
        ];
        bench(&format!("rtc_{chip}"), elements, 2e-6, 0.1);
    }
}
