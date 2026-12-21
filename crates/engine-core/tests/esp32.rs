//! The ESP32 in a mixed-signal run, with the chip test program of the
//! `esp32` crate (`crates/esp32/tests/firmware/chip.c`, as its esptool app
//! image in base64).

use engine_core::analysis::transient::TranParams;
use engine_core::digital::{Mixed, Screen};
use engine_core::{ElementSpec, Netlist, Source, Waveform};

mod common;
#[path = "common/uart.rs"]
mod uart;

use common::{chip, dc, firmware, r};
use uart::uart;

#[test]
fn esp32_runs_its_program_in_a_circuit() {
    let el = vec![
        chip(
            "ESP32",
            firmware("esp32/tests/firmware/chip.bin"),
            &[
                ("GPIO1", "tx"),
                ("GPIO2", "led"),
                ("GPIO4", "tim"),
                ("GPIO5", "btn"),
                ("GPIO25", "dac"),
                ("GPIO34", "adc"),
            ],
        ),
        dc("V1", "vdd", 3.3),
        r("RL", "led", "0", 1e3),
        // GPIO34: 22 kΩ / 10 kΩ divider, 1.031 V (code 1104 at 11 dB).
        // GPIO25: DAC1 into 10 kΩ, 1.643 V, which ADC2 reads as 1875.
        r("RA", "vdd", "adc", 22e3),
        r("RB", "adc", "0", 10e3),
        r("RD", "dac", "0", 10e3),
        r("RF", "tim", "0", 10e3),
        r("RT", "tx", "0", 100e3),
        // GPIO5 held high, then pulled low at 23 ms (the button).
        ElementSpec::VoltageSource {
            id: "VB".into(),
            pos: "btn".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Pulse {
                v1: 3.3,
                v2: 0.0,
                delay: 23e-3,
                rise: 1e-6,
                fall: 1e-6,
                width: 1.0,
                period: 2.0,
            }),
        },
    ];
    let p = TranParams {
        tstop: 30e-3,
        tstep: 1e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let node = |n: &str| m.circuit().node_names.iter().position(|x| x == n).unwrap();
    let (tim, led, dac) = (node("tim"), node("led"), node("dac"));
    let tx = node("tx");
    let (mut tx_edges, mut tx_high) = (Vec::new(), false);
    let (mut edges, mut last) = (Vec::new(), false);
    let mut led_high = 0.0f64;
    let mut dac_v = 0.0;
    m.advance(21e-3, usize::MAX, &[], |t, x, _| {
        let hi = x[tim] > 1.65;
        if hi != last {
            edges.push(t);
        }
        last = hi;
        led_high = led_high.max(x[led]);
        dac_v = x[dac];
        if (x[tx] > 1.65) != tx_high {
            tx_high = !tx_high;
            tx_edges.push(t);
        }
        true
    })
    .unwrap();
    // GPIO1 carries what the program printed, from the first bit on and across the change of the
    // CPU clock (the first edge is the line going idle high; the console has UART1's "U" too).
    assert_eq!(
        uart(&tx_edges[1..], 1.0 / 115_200.0),
        "hello esp32 80 MHz\n240 MHz, delay 240\nfrom flash 42\ndiv -123456789\ntimer 4\ni2c ack_err 1\nspi3 00563412 done 1\nledc 256 raw 101\nadc 1104 1875\nready\n"
    );
    // DAC1 at 128 / 256 of 3.3 V behind ROUT (40 Ω) into 10 kΩ.
    let want = 1.65 * 10e3 / (10e3 + 40.0);
    assert!((dac_v - want).abs() < 1e-4, "{dac_v} {want}");
    assert!(m.serial_input("U1", b"x"));
    m.advance(26e-3, usize::MAX, &[], |_, _, _| true).unwrap();
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    assert_eq!(
        out,
        "hello esp32 80 MHz\n240 MHz, delay 240\nfrom flash 42\ndiv -123456789\ntimer 4\ni2c ack_err 1\nspi3 00563412 done 1\nledc 256 raw 101\nadc 1104 1875\nUready\ngot x\nbutton\n"
    );
    // The timer-group alarm toggles GPIO4 every 500 µs, four times.
    assert_eq!(edges.len(), 4, "{edges:?}");
    for w in edges.windows(2) {
        assert!((w[1] - w[0] - 500e-6).abs() < 0.5e-6, "{edges:?}");
    }
    // 3.3 V through ~40 Ω into 1 kΩ.
    assert!(led_high > 3.1 && led_high < 3.3, "{led_high}");
}

/// A real Arduino-ESP32 sketch (`esp32/tests/firmware/arduino/blink`, built
/// by its `build.sh`; skipped when missing) in a circuit: GPIO2 lights an
/// LED, GPIO3 is held high as the DevKit's USB-UART bridge does, and the
/// serial console talks to the sketch.
#[test]
fn esp32_runs_an_arduino_sketch_in_a_circuit() {
    let path = format!(
        "{}/../../target/arduino-esp32/blink.ino.merged.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run esp32/tests/firmware/arduino/build.sh first");
        return;
    };
    let fw = format!("base64:{}", common::base64(&data));
    let el = vec![
        chip("ESP32", fw, &[("GPIO2", "led"), ("GPIO3", "rx")]),
        dc("V1", "vdd", 3.3),
        r("RL", "led", "0", 1e3),
        r("RX", "vdd", "rx", 10e3),
    ];
    let p = TranParams {
        tstop: 0.5,
        tstep: 10e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let led = m
        .circuit()
        .node_names
        .iter()
        .position(|x| x == "led")
        .unwrap();
    let mut on = Vec::new();
    let mut last = false;
    m.advance(0.3, usize::MAX, &[], |t, x, _| {
        let hi = x[led] > 1.65;
        if hi && !last {
            on.push(t);
        }
        last = hi;
        true
    })
    .unwrap();
    assert!(m.serial_input("U1", b"x"));
    m.advance(0.5, usize::MAX, &[], |_, _, _| true).unwrap();
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    assert!(out.starts_with("hello from arduino\r\ntick 0\r\n"), "{out}");
    assert!(out.contains("got x\r\n"), "{out}");
    // The LED turns on every 200 ms.
    assert!(on.len() >= 2, "{on:?}");
    for w in on.windows(2) {
        assert!((w[1] - w[0] - 0.2).abs() < 1e-3, "{on:?}");
    }
}

/// The timing sketch (`esp32/tests/firmware/arduino/timing`, skipped when
/// not built) in a circuit: GPIO4, toggled every 10 ms of `millis()`
/// (esp_timer on TIMG0's LACT), drives a 10 kΩ load; the node is high and
/// low for 10 ms each, on the simulator's clock, with no drift.
#[test]
fn esp32_millis_square_wave_in_a_circuit() {
    let path = format!(
        "{}/../../target/arduino-esp32/timing.ino.merged.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run esp32/tests/firmware/arduino/build.sh timing first");
        return;
    };
    let fw = format!("base64:{}", common::base64(&data));
    let el = vec![
        chip("ESP32", fw, &[("GPIO3", "vdd"), ("GPIO4", "sq")]),
        dc("V1", "vdd", 3.3),
        r("RL", "sq", "0", 10e3),
    ];
    let p = TranParams {
        tstop: 0.2,
        tstep: 10e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let sq = m
        .circuit()
        .node_names
        .iter()
        .position(|x| x == "sq")
        .unwrap();
    let (mut edges, mut last) = (Vec::new(), false);
    m.advance(0.2, usize::MAX, &[], |t, x, _| {
        let hi = x[sq] > 1.65;
        if hi != last {
            edges.push(t);
        }
        last = hi;
        true
    })
    .unwrap();
    // The first edge is the first `loop`; then one every 10 ms.
    assert!(edges.len() >= 14, "{edges:?}");
    for w in edges[1..].windows(2) {
        assert!((w[1] - w[0] - 10e-3).abs() < 15e-6, "{edges:?}");
    }
    let n = (edges.len() - 2) as f64;
    let mean = (edges[edges.len() - 1] - edges[1]) / n;
    assert!((mean - 10e-3).abs() < 1e-6, "{mean}");
}

/// Wire on the ESP32 (I2C0: SDA GPIO21, SCL GPIO22; sketch
/// `esp32/tests/firmware/arduino/rtc`, skipped when not built) sets the
/// engine's DS1307 and reads it back a second later, over a bus with
/// 4.7 kΩ pull-ups to 3.3 V and 100 pF on each line.
#[test]
fn esp32_wire_sets_and_reads_a_ds1307() {
    let path = format!(
        "{}/../../target/arduino-esp32/rtc.ino.merged.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run esp32/tests/firmware/arduino/build.sh rtc first");
        return;
    };
    let fw = format!("base64:{}", common::base64(&data));
    let cap = |id: &str, a: &str| ElementSpec::Capacitor {
        id: id.into(),
        a: a.into(),
        b: "0".into(),
        farads: 100e-12,
    };
    let el = vec![
        chip("ESP32", fw, &[("GPIO21", "sda"), ("GPIO22", "scl")]),
        ElementSpec::Logic {
            id: "RTC".into(),
            chip: "ds1307".into(),
            pins: vec!["scl".into(), "sda".into(), String::new()],
            // Input thresholds of the 3.3 V bus.
            model: [("VCC".to_owned(), 3.3)].into_iter().collect(),
            firmware: None,
            power: Default::default(),
            tolerant: None,
        },
        dc("V1", "vdd", 3.3),
        r("R1", "vdd", "sda", 4.7e3),
        r("R2", "vdd", "scl", 4.7e3),
        cap("C1", "sda"),
        cap("C2", "scl"),
    ];
    let p = TranParams {
        tstop: 1.1,
        tstep: 1e-5,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let scl = m
        .circuit()
        .node_names
        .iter()
        .position(|x| x == "scl")
        .unwrap();
    // SCL: rising crossings of half VDD, and the 10–90 % rise times.
    let (mut ups, mut rises) = (Vec::new(), Vec::new());
    let (mut last, mut low_at) = ((0.0, 3.3), None);
    m.advance(0.1, usize::MAX, &[], |t, x, _| {
        let (t0, v0) = last;
        let v = x[scl];
        let cross = |th: f64| t0 + (th - v0) / (v - v0) * (t - t0);
        if v0 < 1.65 && v >= 1.65 {
            ups.push(cross(1.65));
        }
        if v0 < 0.33 && v >= 0.33 {
            low_at = Some(cross(0.33));
        }
        if v0 < 2.97 && v >= 2.97 {
            rises.extend(low_at.take().map(|l| cross(2.97) - l));
        }
        last = (t, v);
        true
    })
    .unwrap();
    m.advance(1.1, usize::MAX, &[], |_, _, _| true).unwrap();
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    assert_eq!(
        out,
        "set 0\n0 7 2025-12-31 23:59:59\n0 7 2026-01-01 00:00:00\n"
    );
    // 10–90 %: 2.2 RC with the 4.7 kΩ and the chip's 45 kΩ pull-up.
    let rc = 4.7e3 * 45e3 / (4.7e3 + 45e3) * 100e-12;
    assert!(rises.len() > 100, "{rises:?}");
    for r in &rises {
        assert!((r / (2.2 * rc) - 1.0).abs() < 0.05, "rise time {r}");
    }
    // The controller counts SCL high from when it reads high (VIH 0.75
    // VDD, as on the chip), so the 10 µs period grows by RC ln 4.
    let periods: Vec<f64> = ups
        .windows(2)
        .map(|w| w[1] - w[0])
        .filter(|&p| p < 12e-6)
        .collect();
    assert!(periods.len() > 100, "{periods:?}");
    for p in periods {
        assert!(
            (p - 10e-6 - rc * 4f64.ln()).abs() < 0.1e-6,
            "SCL period {p}"
        );
    }
}

/// The SPI library on VSPI (SPI3) shifts bytes into the engine's 74HC595
/// at 4 MHz (SCK GPIO18 → SRCLK, MOSI GPIO23 → SER), latched by GPIO4
/// (sketch `esp32/tests/firmware/arduino/shift595`, skipped when not
/// built): QA..QH show 0xA5, then 0x3C.
#[test]
fn esp32_spi_drives_a_74hc595() {
    let path = format!(
        "{}/../../target/arduino-esp32/shift595.ino.merged.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run esp32/tests/firmware/arduino/build.sh shift595 first");
        return;
    };
    let fw = format!("base64:{}", common::base64(&data));
    let q: Vec<String> = (0..8).map(|k| format!("q{k}")).collect();
    let mut pins = vec!["mosi", "sck", "vdd", "latch", "0"];
    pins.extend(q.iter().map(String::as_str));
    pins.push("");
    let el = vec![
        chip(
            "ESP32",
            fw,
            &[("GPIO23", "mosi"), ("GPIO18", "sck"), ("GPIO4", "latch")],
        ),
        ElementSpec::Logic {
            id: "U2".into(),
            chip: "74hc595".into(),
            pins: pins.into_iter().map(String::from).collect(),
            model: [("VCC".to_owned(), 3.3)].into_iter().collect(),
            firmware: None,
            power: Default::default(),
            tolerant: None,
        },
        dc("V1", "vdd", 3.3),
    ];
    let p = TranParams {
        tstop: 0.05,
        tstep: 1e-5,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let nodes: Vec<usize> = q
        .iter()
        .map(|n| m.circuit().node_names.iter().position(|x| x == n).unwrap())
        .collect();
    let mut shown = vec![0u8];
    m.advance(0.05, usize::MAX, &[], |_, x, _| {
        let v = (0..8).fold(0u8, |v, k| v | u8::from(x[nodes[k]] > 1.65) << k);
        if *shown.last().unwrap() != v {
            shown.push(v);
        }
        true
    })
    .unwrap();
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    assert!(out.contains("out a5\nout 3c\n"), "{out:?}");
    assert_eq!(shown, [0, 0xa5, 0x3c]);
}

/// A MAX7219 8×8 module on VSPI with the controller's hardware chip select
/// CS0 on GPIO5 as LOAD (sketch `esp32/tests/firmware/arduino/max7219`,
/// skipped when not built): every 16-bit transfer is latched as one
/// register write, and the module shows the sketch's rows.
#[test]
fn esp32_spi_hardware_cs_drives_a_max7219() {
    let path = format!(
        "{}/../../target/arduino-esp32/max7219.ino.merged.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run esp32/tests/firmware/arduino/build.sh max7219 first");
        return;
    };
    let fw = format!("base64:{}", common::base64(&data));
    let el = vec![
        chip(
            "ESP32",
            fw,
            &[("GPIO23", "din"), ("GPIO5", "load"), ("GPIO18", "clk")],
        ),
        ElementSpec::Logic {
            id: "DS1".into(),
            chip: "max7219".into(),
            pins: ["din", "load", "clk", ""].map(String::from).to_vec(),
            model: [("VCC".to_owned(), 3.3)].into_iter().collect(),
            firmware: None,
            power: Default::default(),
            tolerant: None,
        },
    ];
    let p = TranParams {
        tstop: 0.04,
        tstep: 1e-5,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    m.advance(0.04, usize::MAX, &[], |_, _, _| true).unwrap();
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    assert!(out.contains("drawn\n"), "{out:?}");
    let screen = m
        .screens()
        .into_iter()
        .find(|(id, _)| id == "DS1")
        .unwrap()
        .1;
    let Screen::Dots(s) = screen else {
        panic!("dots")
    };
    assert!(s.on);
    assert_eq!(s.pixels, [0x3c, 0x42, 0xa5, 0x81, 0xa5, 0x99, 0x42, 0x3c]);
}

/// Arduino's LEDC (sketch `esp32/tests/firmware/arduino/pwm`, skipped when
/// not built) in a circuit: GPIO16 at 1 kHz into an RC low-pass (10 kΩ,
/// 100 nF; τ = 1 ms) whose mean is duty × 3.3 V (25 %, 75 %, then 0 %),
/// and GPIO18 dimming a red LED through 330 Ω, whose mean current is duty ×
/// its on-current (50 %, then 12.5 %).
#[test]
fn esp32_ledc_pwm_through_an_rc_filter_and_an_led() {
    let path = format!(
        "{}/../../target/arduino-esp32/pwm.ino.merged.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run esp32/tests/firmware/arduino/build.sh pwm first");
        return;
    };
    let fw = format!("base64:{}", common::base64(&data));
    let el = vec![
        chip(
            "ESP32",
            fw,
            &[("GPIO16", "pwm"), ("GPIO18", "drv"), ("GPIO3", "rx")],
        ),
        dc("V1", "vdd", 3.3),
        r("RX", "vdd", "rx", 10e3),
        r("R1", "pwm", "rc", 10e3),
        ElementSpec::Capacitor {
            id: "C1".into(),
            a: "rc".into(),
            b: "0".into(),
            farads: 100e-9,
        },
        r("R2", "drv", "led", 330.0),
        // The web app's red LED preset.
        ElementSpec::Diode {
            id: "D1".into(),
            anode: "led".into(),
            cathode: "0".into(),
            model: [("IS", 1.05e-16), ("N", 2.0), ("RS", 10.0)]
                .map(|(k, v)| (k.to_owned(), v))
                .into_iter()
                .collect(),
        },
    ];
    let tstop = 0.13;
    let p = TranParams {
        tstop,
        tstep: 1e-5,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let node = |n: &str| m.circuit().node_names.iter().position(|x| x == n).unwrap();
    let (rc, drv, led) = (node("rc"), node("drv"), node("led"));
    // (time, RC voltage, LED current), and when each line had arrived
    // (checked every millisecond).
    let mut wave = Vec::new();
    let (mut out, mut lines) = (String::new(), Vec::new());
    let mut t = 0.0;
    while t < tstop {
        t += 1e-3;
        m.advance(t, usize::MAX, &[], |t, x, _| {
            wave.push((t, x[rc], (x[drv] - x[led]) / 330.0));
            true
        })
        .unwrap();
        for (_, b) in m.serial_output() {
            out.extend(b.into_iter().map(char::from));
        }
        while lines.len() < out.matches('\n').count() {
            lines.push(t);
        }
    }
    assert!(
        out.starts_with("start\r\nduty\r\nfreq\r\ngot 2500 440\nlevels\r\n"),
        "{out:?}"
    );
    // Whole milliseconds (periods) from 5 ms after a line to before the next.
    let window = |k: usize| {
        let from = lines[k] + 5e-3;
        (
            from,
            from + ((lines[k + 1] - 2e-3 - from) * 1e3).floor() * 1e-3,
        )
    };
    let pick = |a: f64, b: f64| -> Vec<&(f64, f64, f64)> {
        wave.iter().filter(|w| (a..=b).contains(&w.0)).collect()
    };
    let span = |w: &[&(f64, f64, f64)]| w.last().unwrap().0 - w[0].0;
    // Lines: start, duty, freq, got, levels.
    for (k, duty) in [(0, 0.25), (1, 0.75), (4, 0.0)] {
        let (a, b) = if k == 4 {
            (lines[4] + 5e-3, lines[4] + 15e-3)
        } else {
            window(k)
        };
        let w = pick(a, b);
        let area: f64 = w
            .windows(2)
            .map(|p| (p[1].0 - p[0].0) * (p[0].1 + p[1].1) / 2.0)
            .sum();
        let v = area / span(&w);
        eprintln!("RC mean {v:.4} V, want {:.4} V", duty * 3.3);
        assert!((v - duty * 3.3).abs() < 0.01 * 3.3, "{v}");
    }
    for (k, duty) in [(0, 0.5), (1, 0.125)] {
        let (a, b) = window(k);
        let w = pick(a, b);
        // The current is a square wave: hold each sample to the next.
        let charge: f64 = w.windows(2).map(|p| (p[1].0 - p[0].0) * p[0].2).sum();
        let on = w.iter().map(|p| p.2).fold(0.0, f64::max);
        let mean = charge / span(&w);
        eprintln!(
            "LED on {:.3} mA, mean {:.4} mA = {:.2} % (want {:.1} %)",
            on * 1e3,
            mean * 1e3,
            mean / on * 100.0,
            duty * 100.0
        );
        assert!(on > 3e-3 && on < 6e-3, "{on}");
        assert!((mean / on - duty).abs() < 0.01, "{mean} {on}");
    }
}

/// Run the ADC / DAC sketch (`esp32/tests/firmware/arduino/adc`) to its
/// last reading: GPIO34 on a 10 kΩ / 10 kΩ divider whose top steps from
/// 2 V to 5 V at 23 ms (1.0 V, then 2.5 V: `loop`'s first reading, at
/// about 18 ms, is before the step, the other three, 10 ms apart, after),
/// GPIO4 on a 13 kΩ / 20 kΩ divider from 3.3 V (2.0 V), GPIO25 (DAC1)
/// wired to GPIO32, with `load` ohms to ground. Returns the serial output
/// and the DAC node's levels (those held for over 0.5 ms: each
/// `dacWrite` is followed by `delay(1)`, which here lasts about a full
/// tick, 1 ms), or `None` when the sketch is not built.
fn adc_sketch(load: Option<f64>) -> Option<(String, Vec<f64>)> {
    let path = format!(
        "{}/../../target/arduino-esp32/adc.ino.merged.bin",
        env!("CARGO_MANIFEST_DIR")
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run esp32/tests/firmware/arduino/build.sh adc first");
        return None;
    };
    let fw = format!("base64:{}", common::base64(&data));
    let mut el = vec![
        chip(
            "ESP32",
            fw,
            &[
                ("GPIO3", "vdd"),
                ("GPIO4", "a2"),
                ("GPIO25", "dac"),
                ("GPIO32", "dac"),
                ("GPIO34", "a1"),
            ],
        ),
        dc("V1", "vdd", 3.3),
        ElementSpec::VoltageSource {
            id: "VS".into(),
            pos: "top".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Pulse {
                v1: 2.0,
                v2: 5.0,
                delay: 23e-3,
                rise: 1e-6,
                fall: 1e-6,
                width: 1.0,
                period: 2.0,
            }),
        },
        r("R1", "top", "a1", 10e3),
        r("R2", "a1", "0", 10e3),
        r("R3", "vdd", "a2", 13e3),
        r("R4", "a2", "0", 20e3),
    ];
    if let Some(ohms) = load {
        el.push(r("RL", "dac", "0", ohms));
    }
    let p = TranParams {
        tstop: 70e-3,
        tstep: 10e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements: el }, &p).unwrap();
    let dac = m
        .circuit()
        .node_names
        .iter()
        .position(|x| x == "dac")
        .unwrap();
    // (start, volts) of each level of the DAC node.
    let mut levels: Vec<(f64, f64)> = Vec::new();
    m.advance(70e-3, usize::MAX, &[], |t, x, _| {
        match levels.last_mut() {
            Some(l) if (x[dac] - l.1).abs() < 1e-3 => l.1 = x[dac],
            _ => levels.push((t, x[dac])),
        }
        true
    })
    .unwrap();
    levels.push((70e-3, 0.0));
    let out = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    let held = levels
        .windows(2)
        .filter(|w| w[1].0 - w[0].0 > 0.5e-3)
        .map(|w| w[0].1)
        .collect();
    Some((out, held))
}

/// The SAR ADCs and DAC1 through the Arduino core in a circuit: each
/// conversion takes the node voltage of its instant (dividers, a stepping
/// source), and DAC1 drives its node, which ADC1 reads back, unloaded and
/// into 1 kΩ.
#[test]
fn esp32_adc_and_dac_in_a_circuit() {
    let Some((out, levels)) = adc_sketch(None) else {
        return;
    };
    let codes = [0.0, 64.0, 128.0, 200.0, 255.0];
    let want: Vec<f64> = codes.iter().map(|c| 3.3 * c / 256.0).collect();
    assert_eq!(levels.len(), 5, "{levels:?}");
    for (v, w) in levels.iter().zip(&want) {
        assert!((v - w).abs() < 1e-5, "{levels:?}");
    }
    assert_eq!(
        out,
        "start\r\n\
         a1 1065 1000\n\
         a2 2317 2000\n\
         0db 3929\n\
         10bit 266 579\n\
         dac 0 0 142\n\
         dac 64 848 825\n\
         dac 128 1872 1650\n\
         dac 200 3051 2578\n\
         dac 255 4095 3134\n\
         loop\r\n\
         a1 1065 1000\n\
         a1 2940 2500\n\
         a1 2940 2500\n\
         a1 2940 2500\n"
    );
    // Into 1 kΩ the DAC's level drops by ROUT (40 Ω), and the readings
    // with it (3.16 V is past the 11 dB full scale, 3134 mV).
    let (out, levels) = adc_sketch(Some(1e3)).unwrap();
    for (v, w) in levels.iter().zip(&want) {
        assert!((v - w * 1e3 / 1040.0).abs() < 1e-5, "{levels:?}");
    }
    let dac: Vec<&str> = out.lines().filter(|l| l.starts_with("dac")).collect();
    assert_eq!(
        dac,
        [
            "dac 0 0 142",
            "dac 64 808 793",
            "dac 128 1793 1587",
            "dac 200 2906 2479",
            "dac 255 4095 3134"
        ]
    );
}
