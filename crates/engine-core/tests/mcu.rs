//! Microcontrollers in mixed-signal runs, with hand-encoded programs.
//! Expected timings come from instruction cycle counts (AVR Instruction Set
//! Manual) at 16 MHz and the ATmega328P datasheet.

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

#[path = "common/uart.rs"]
mod uart;

use uart::uart;

/// Intel HEX text for program `words`.
fn hex(words: &[u16]) -> String {
    let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
    let mut out = String::new();
    for (k, chunk) in bytes.chunks(16).enumerate() {
        let addr = (k * 16) as u16;
        let mut rec = vec![chunk.len() as u8, (addr >> 8) as u8, addr as u8, 0];
        rec.extend_from_slice(chunk);
        let sum = rec
            .iter()
            .fold(0u8, |s, b| s.wrapping_add(*b))
            .wrapping_neg();
        rec.push(sum);
        out.push(':');
        out.extend(rec.iter().map(|b| format!("{b:02X}")));
        out.push('\n');
    }
    out + ":00000001FF\n"
}

const PINS: [&str; 23] = [
    "PB0", "PB1", "PB2", "PB3", "PB4", "PB5", "PB6", "PB7", "PC0", "PC1", "PC2", "PC3", "PC4",
    "PC5", "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "AREF",
];

/// An ATmega328P with `nets` on the named pins; the rest are not connected.
fn mcu(id: &str, words: &[u16], nets: &[(&str, &str)]) -> ElementSpec {
    ElementSpec::Logic {
        id: id.into(),
        chip: "atmega328p".into(),
        pins: PINS
            .iter()
            .map(|p| {
                nets.iter()
                    .find(|n| n.0 == *p)
                    .map_or(String::new(), |n| n.1.to_owned())
            })
            .collect(),
        model: Default::default(),
        firmware: Some(hex(words)),
        power: Default::default(),
        tolerant: None,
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

fn params(tstop: f64) -> TranParams {
    TranParams {
        tstop,
        tstep: 1e-7,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    }
}

type Wave = Vec<(f64, Vec<f64>)>;

fn run(m: &mut Mixed, tstop: f64, nodes: &[&str]) -> Wave {
    let idx: Vec<usize> = nodes
        .iter()
        .map(|n| m.circuit().node_names.iter().position(|x| x == n).unwrap())
        .collect();
    let mut out = Vec::new();
    m.advance(tstop, usize::MAX, &[], |t, x, _| {
        out.push((t, idx.iter().map(|&i| x[i]).collect()));
        true
    })
    .unwrap();
    out
}

/// Times signal `k` crosses `level` (either direction).
fn crossings(w: &Wave, k: usize, level: f64) -> Vec<f64> {
    w.windows(2)
        .filter(|p| (p[0].1[k] - level) * (p[1].1[k] - level) < 0.0)
        .map(|p| {
            let (a, b) = (p[0].1[k], p[1].1[k]);
            p[0].0 + (level - a) / (b - a) * (p[1].0 - p[0].0)
        })
        .collect()
}

// Encoders for the instructions used here.
fn ldi(d: u16, k: u8) -> u16 {
    0xE000 | u16::from(k & 0xF0) << 4 | (d - 16) << 4 | u16::from(k & 0x0F)
}
fn out(a: u16, r: u16) -> u16 {
    0xB800 | (a & 0x30) << 5 | r << 4 | (a & 0x0F)
}
fn sbis(a: u16, b: u16) -> u16 {
    0x9B00 | a << 3 | b
}
fn sbi(a: u16, b: u16) -> u16 {
    0x9A00 | a << 3 | b
}
fn cbi(a: u16, b: u16) -> u16 {
    0x9800 | a << 3 | b
}
fn rjmp(k: i16) -> u16 {
    0xC000 | (k as u16 & 0x0FFF)
}
fn sts(addr: u16, r: u16) -> [u16; 2] {
    [0x9200 | r << 4, addr]
}
fn lds(r: u16, addr: u16) -> [u16; 2] {
    [0x9000 | r << 4, addr]
}
fn sbrs(r: u16, b: u16) -> u16 {
    0xFE00 | r << 4 | b
}

#[test]
fn output_follows_a_pulled_up_input() {
    // PB5 = !PB0, PB0 with its pull-up. The loop is 4–5 cycles.
    let prog = [
        ldi(16, 0x20),
        out(0x04, 16), // DDRB: PB5 output
        ldi(16, 0x01),
        out(0x05, 16), // PORTB: PB0 pull-up
        sbis(0x03, 0), // loop: skip if PB0 high
        rjmp(2),
        cbi(0x05, 5),
        rjmp(-4),
        sbi(0x05, 5),
        rjmp(-6),
    ];
    let pulse = Source::Wave(Waveform::Pulse {
        v1: 0.0,
        v2: 5.0,
        delay: 10e-6,
        rise: 10e-9,
        fall: 10e-9,
        width: 20e-6,
        period: 40e-6,
    });
    let elements = vec![
        mcu("U1", &prog, &[("PB0", "in"), ("PB5", "led")]),
        ElementSpec::VoltageSource {
            id: "V1".into(),
            pos: "drv".into(),
            neg: "0".into(),
            volts: pulse,
        },
        r("R1", "drv", "in", 1e3),
        r("RL", "led", "0", 1e3),
    ];
    let mut m = Mixed::new(&Netlist { elements }, &params(50e-6)).unwrap();
    let w = run(&mut m, 50e-6, &["in", "led"]);
    // Driven High behind ~30 Ω into 1 kΩ.
    let high = w.iter().find(|p| p.0 > 5e-6).unwrap().1[1];
    assert!((4.7..4.95).contains(&high), "{high}");
    let edges = crossings(&w, 1, 2.5);
    let ins = crossings(&w, 0, 3.0);
    assert_eq!(edges.len(), 3, "{edges:?}");
    // The input crosses VIH (3 V); the output changes within a loop pass
    // plus the next test and write (≤ 11 cycles, 0.69 µs).
    for (e, i) in edges[1..].iter().zip(&ins) {
        let lag = e - i;
        assert!((0.0..0.7e-6).contains(&lag), "lag {lag}");
    }
}

#[test]
fn usart_sends_bytes_on_the_pin_and_to_the_console() {
    // 500 kbaud (UBRR = 1): 2 µs per bit. Send "Hi" polling UDRE.
    let mut prog = vec![ldi(16, 1)];
    prog.extend(sts(0xC4, 16)); // UBRR0L
    prog.push(ldi(16, 0x08));
    prog.extend(sts(0xC1, 16)); // UCSR0B = TXEN
    for c in *b"Hi" {
        prog.push(ldi(17, c));
        prog.extend(lds(16, 0xC0)); // UCSR0A
        prog.push(sbrs(16, 5)); // UDRE
        prog.push(rjmp(-4));
        prog.extend(sts(0xC6, 17)); // UDR0
    }
    prog.push(rjmp(-1));
    let elements = vec![mcu("U1", &prog, &[("PD1", "tx")]), r("RL", "tx", "0", 10e3)];
    let mut m = Mixed::new(&Netlist { elements }, &params(60e-6)).unwrap();
    let w = run(&mut m, 30e-6, &["tx"]);
    // 'H' ends 10 bit times after its start (~21 µs), 'i' at ~41 µs.
    assert_eq!(m.serial_output(), vec![("U1".to_owned(), b"H".to_vec())]);
    let mut w2 = run(&mut m, 60e-6, &["tx"]);
    assert_eq!(m.serial_output(), vec![("U1".to_owned(), b"i".to_vec())]);
    assert!(m.serial_output().is_empty());
    let mut w = w;
    w.append(&mut w2);
    // 'H' = 0x48, LSB first: start 0, data 0 0 0 1 0 0 1 0, stop 1, so the
    // line changes 4, 5, 7, 8 and 9 bit times after the start bit.
    let e = crossings(&w, 0, 2.5);
    let start = e[1]; // e[0]: idle High when TXEN is set
    let bit = 2e-6;
    let expect = [4.0, 5.0, 7.0, 8.0, 9.0];
    for (k, x) in expect.iter().enumerate() {
        let got = (e[2 + k] - start) / bit;
        assert!((got - x).abs() < 0.01, "edge {k}: {got} bit times");
    }
}

// Programs compiled with avr-gcc: crates/avr/tests/firmware (see build.sh).

fn firmware(name: &str) -> String {
    let path = format!(
        "{}/../avr/tests/firmware/{name}.hex",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

fn mcu_running(id: &str, program: &str, nets: &[(&str, &str)]) -> ElementSpec {
    let ElementSpec::Logic {
        id,
        chip,
        pins,
        model,
        ..
    } = mcu(id, &[], nets)
    else {
        unreachable!()
    };
    ElementSpec::Logic {
        id,
        chip,
        pins,
        model,
        firmware: Some(firmware(program)),
        power: Default::default(),
        tolerant: None,
    }
}

fn supply(id: &str, node: &str, volts: f64) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: node.into(),
        neg: "0".into(),
        volts: Source::Dc(volts),
    }
}

/// All console output of each MCU after running to `tstop`.
fn console(m: &mut Mixed, tstop: f64) -> std::collections::BTreeMap<String, String> {
    let mut out = std::collections::BTreeMap::<String, String>::new();
    let mut t = 0.0;
    while t < tstop {
        t = (t + 100e-6).min(tstop);
        m.advance(t, usize::MAX, &[], |_, _, _| true).unwrap();
        for (id, bytes) in m.serial_output() {
            out.entry(id)
                .or_default()
                .push_str(&String::from_utf8_lossy(&bytes));
        }
    }
    out
}

#[test]
fn timer_interrupt_blinks_and_timer0_makes_pwm() {
    let elements = vec![
        mcu_running("U1", "blink", &[("PB5", "led"), ("PD6", "pwm")]),
        r("R1", "led", "0", 1e3),
        r("R2", "pwm", "0", 10e3),
    ];
    let mut m = Mixed::new(&Netlist { elements }, &params(12e-3)).unwrap();
    let w = run(&mut m, 12e-3, &["led", "pwm"]);
    // PB5 toggles every 2000 · 8 cycles = 1 ms.
    let led = crossings(&w, 0, 2.5);
    let gaps: Vec<f64> = led.windows(2).map(|p| p[1] - p[0]).collect();
    assert!(gaps.len() >= 10, "{led:?}");
    assert!(gaps.iter().all(|g| (g - 1e-3).abs() < 1e-7), "{gaps:?}");
    // Fast PWM: period 64 · 256 cycles = 1.024 ms, high for 64 · 64 cycles.
    let pwm = crossings(&w, 1, 2.5);
    let rise = |k: usize| pwm[k];
    let (p0, p1, p2) = (rise(2), rise(3), rise(4));
    let (period, high) = if w.iter().find(|x| x.0 > p0).unwrap().1[1] > 2.5 {
        (p2 - p0, p1 - p0)
    } else {
        (p2 - p0, p2 - p1)
    };
    assert!((period - 1.024e-3).abs() < 1e-7, "{period}");
    assert!((high / period - 0.25).abs() < 1e-3, "{}", high / period);
}

#[test]
fn two_mcus_talk_over_the_usart() {
    // U1 echoes what the console sends it; its TX feeds U2's RX, and U2
    // (kept quiet at start by PD2 low) echoes that again.
    let elements = vec![
        mcu_running("U1", "echo", &[("PD1", "line")]),
        mcu_running("U2", "echo", &[("PD0", "line"), ("PD2", "0")]),
    ];
    let mut m = Mixed::new(&Netlist { elements }, &params(2e-3)).unwrap();
    m.advance(0.2e-3, usize::MAX, &[], |_, _, _| true).unwrap();
    assert!(m.serial_input("U1", b"abc"));
    let out = console(&mut m, 2e-3);
    let mut first = String::from("ready\n");
    first += "ABC";
    assert_eq!(out.get("U1").map(String::as_str), Some(first.as_str()));
    assert_eq!(out.get("U2").map(String::as_str), Some("READY\nABC"));
}

#[test]
fn spi_master_and_slave_exchange_bytes() {
    let bus = [
        ("PB2", "ss"),
        ("PB3", "mosi"),
        ("PB4", "miso"),
        ("PB5", "sck"),
    ];
    let elements = vec![
        mcu_running("M", "spi_master", &bus),
        mcu_running("S", "spi_slave", &bus),
    ];
    let mut m = Mixed::new(&Netlist { elements }, &params(4e-3)).unwrap();
    let out = console(&mut m, 4e-3);
    assert_eq!(
        (out["M"].as_str(), out["S"].as_str()),
        (
            "got a5\ngot 1a\ngot 2a\ngot 3a\n",
            "rx 01\nrx 02\nrx 03\nrx 04\n"
        )
    );
}

/// The SPI master prints between bytes that interrupt its run-ahead at any cycle: each edge of
/// its serial line must still reach the pin.
#[test]
fn usart_pin_carries_every_byte_while_spi_interrupts_the_forecast() {
    let pins = |tx| {
        let mut p = vec![
            ("PB2", "ss"),
            ("PB3", "mosi"),
            ("PB4", "miso"),
            ("PB5", "sck"),
        ];
        p.extend(tx);
        p
    };
    let elements = vec![
        mcu_running("M", "spi_master", &pins(Some(("PD1", "tx")))),
        mcu_running("S", "spi_slave", &pins(None)),
    ];
    let mut m = Mixed::new(&Netlist { elements }, &params(4e-3)).unwrap();
    let w = run(&mut m, 4e-3, &["tx"]);
    // The first crossing is the line going idle high.
    assert_eq!(
        uart(&crossings(&w, 0, 2.5)[1..], 2e-6),
        "got a5\ngot 1a\ngot 2a\ngot 3a\n"
    );
}

#[test]
fn twi_master_writes_and_reads_a_slave() {
    let bus = [("PC4", "sda"), ("PC5", "scl")];
    let elements = vec![
        mcu_running("M", "twi_master", &bus),
        mcu_running("S", "twi_slave", &bus),
        supply("V1", "vcc", 5.0),
        r("R1", "vcc", "sda", 4.7e3),
        r("R2", "vcc", "scl", 4.7e3),
    ];
    let mut m = Mixed::new(&Netlist { elements }, &params(4e-3)).unwrap();
    let out = console(&mut m, 4e-3);
    assert_eq!(
        (out["M"].as_str(), out["S"].as_str()),
        (
            "w 08 18 28 28\nr 10 40 50 58 data ee dd\nstop\n",
            "60 80 80 a0 a8 b8 c0 \nslave 11 22\n"
        )
    );
}

#[test]
fn adc_reads_a_divider() {
    // 5 V · 1 k / 3.9 k = 1.282 V: code floor(1.282 / 5 · 1024) = 262.
    let elements = vec![
        mcu_running("U1", "adc", &[("PC0", "mid")]),
        supply("V1", "vcc", 5.0),
        r("R1", "vcc", "mid", 2.9e3),
        r("R2", "mid", "0", 1e3),
    ];
    // 8 lines of 8 bytes at 500 kbaud: 1.3 ms.
    let mut m = Mixed::new(&Netlist { elements }, &params(3e-3)).unwrap();
    let out = console(&mut m, 3e-3);
    assert_eq!(out["U1"], "adc 262\n".repeat(8));
}

/// SPI master at clk/2 (SCK edge every cycle): every edge reaches the pin, also
/// those inside multi-cycle instructions (tft4.c: the first byte, SWRESET).
#[test]
fn spi_at_clk_over_2_keeps_every_sck_edge() {
    let pins = [
        ("PB0", "dc"),
        ("PB1", "rst"),
        ("PB2", "cs"),
        ("PB3", "sda"),
        ("PB5", "sck"),
    ];
    let elements = vec![mcu_running("M", "tft4", &pins), r("R1", "sck", "0", 100e3)];
    let mut m = Mixed::new(&Netlist { elements }, &params(0.3e-3)).unwrap();
    let w = run(&mut m, 0.3e-3, &["sck"]);
    let c = crossings(&w, 0, 2.5);
    assert_eq!(c.len(), 16, "8 clock pulses");
    for p in c.windows(2) {
        assert!((p[1] - p[0] - 62.5e-9).abs() < 1e-9, "{:?}", p);
    }
}

/// An Uno reads, then sets, a DS1307 and a DS3231 over TWI (rtc.c); the
/// time runs with the simulation and rolls over into the new year.
#[test]
fn rtc_keeps_time_over_twi() {
    for (chip, r11) in [("ds1307", "00"), ("ds3231", "19")] {
        let elements = vec![
            mcu_running("M", "rtc", &[("PC4", "sda"), ("PC5", "scl")]),
            ElementSpec::Logic {
                id: "RTC".into(),
                chip: chip.into(),
                pins: ["scl", "sda", "", ""][..if chip == "ds3231" { 4 } else { 3 }]
                    .iter()
                    .map(|p| (*p).to_owned())
                    .collect(),
                // 2026-12-31 23:59:59.97 (days since 1970: 20818).
                model: [("START".to_owned(), 20_818.0 * 86_400.0 + 86_399.97)]
                    .into_iter()
                    .collect(),
                firmware: None,
                power: Default::default(),
                tolerant: None,
            },
            supply("V1", "vcc", 5.0),
            r("R1", "vcc", "sda", 4.7e3),
            r("R2", "vcc", "scl", 4.7e3),
        ];
        // 100 kHz I2C: a 2 µs step limit is plenty (edges are breakpoints anyway).
        let p = TranParams {
            tstep: 2e-6,
            ..params(0.1)
        };
        let mut m = Mixed::new(&Netlist { elements }, &p).unwrap();
        let out = console(&mut m, 0.1);
        assert_eq!(
            out["M"],
            format!("23:59:59 5 31/12/26\n00:00:00 6 01/01/27\n12:34:56 1 15/06/25\nr11 {r11}\n"),
            "{chip}"
        );
    }
}
