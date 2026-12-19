//! Reset and supply pins of microcontrollers (`PowerPins`): a chip held in
//! reset stops and its pins float; released, it runs its program from the
//! start. Pins under test sit on 10 kΩ to a 2.5 V (1.65 V) rail, so a
//! floating pin reads half the supply, a driven one the rail it drives.

mod common;

use common::{chip, dc, firmware, r};
use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::netlist::PowerPins;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

type Wave = Vec<(f64, Vec<f64>)>;

/// `e` (a `logic` element) with `power` wired.
fn powered(mut e: ElementSpec, power: PowerPins) -> ElementSpec {
    if let ElementSpec::Logic { power: p, .. } = &mut e {
        *p = power;
    }
    e
}

fn reset_on(net: &str) -> PowerPins {
    PowerPins {
        reset: Some(net.into()),
        ..Default::default()
    }
}

/// `high` V, pulled to 0 V from `from` for `width` s (100 ns edges).
fn low_pulse(id: &str, net: &str, high: f64, from: f64, width: f64) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: net.into(),
        neg: "0".into(),
        volts: Source::Wave(Waveform::Pulse {
            v1: high,
            v2: 0.0,
            delay: from,
            rise: 1e-7,
            fall: 1e-7,
            width,
            period: 1.0,
        }),
    }
}

fn mixed(elements: Vec<ElementSpec>, tstop: f64, tstep: f64) -> Mixed {
    let p = TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    Mixed::new(&Netlist { elements }, &p).unwrap()
}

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

/// Voltage of probe `k` at the last point at or before `t`.
fn at(w: &Wave, k: usize, t: f64) -> f64 {
    w.iter().rev().find(|p| p.0 <= t).unwrap().1[k]
}

/// Times probe `k` crosses `level` (rising: true).
fn crossings(w: &Wave, k: usize, level: f64) -> Vec<(f64, bool)> {
    w.windows(2)
        .filter(|p| (p[0].1[k] < level) != (p[1].1[k] < level))
        .map(|p| (p[1].0, p[1].1[k] >= level))
        .collect()
}

/// ATmega328P: PB5 high, about 48 µs of delay loop, PB5 low, stop.
const AVR_PULSE: [u16; 7] = [
    0x9A25, // sbi DDRB, 5
    0x9A2D, // sbi PORTB, 5
    0xEF0F, // ldi r16, 255
    0x950A, // loop: dec r16
    0xF7F1, // brne loop
    0x982D, // cbi PORTB, 5
    0xCFFF, // rjmp .
];

fn avr_hex(words: &[u16]) -> String {
    let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
    let mut rec = vec![bytes.len() as u8, 0, 0, 0];
    rec.extend_from_slice(&bytes);
    let sum = rec
        .iter()
        .fold(0u8, |s, b| s.wrapping_add(*b))
        .wrapping_neg();
    rec.push(sum);
    let data: String = rec.iter().map(|b| format!("{b:02X}")).collect();
    format!(":{data}\n:00000001FF\n")
}

/// The high pulses of probe `k` (rise, width), with 4 V / 1 V thresholds.
fn pulses(w: &Wave, k: usize) -> Vec<(f64, f64)> {
    let ups = crossings(w, k, 4.0);
    let downs = crossings(w, k, 1.0);
    ups.iter()
        .filter(|c| c.1)
        .filter_map(|&(t, _)| {
            let end = ups.iter().find(|c| !c.1 && c.0 > t)?.0;
            // A real low, not the float level.
            downs.iter().find(|c| !c.1 && c.0 >= end)?;
            Some((t, end - t))
        })
        .collect()
}

#[test]
fn avr_held_in_reset_floats_its_pins_and_restarts_on_release() {
    let el = vec![
        powered(
            chip("atmega328p", avr_hex(&AVR_PULSE), &[("PB5", "led")]),
            reset_on("rst"),
        ),
        low_pulse("VR", "rst", 5.0, 100e-6, 50e-6),
        dc("VH", "half", 2.5),
        r("RL", "led", "half", 10e3),
    ];
    let mut m = mixed(el, 300e-6, 1e-7);
    let w = run(&mut m, 300e-6, &["led"]);
    let p = pulses(&w, 0);
    assert_eq!(p.len(), 2, "{p:?}");
    // The program's own pulse, from power-on and again from the release
    // (RESET crosses VIH = 3 V about 60 ns after 150.1 µs).
    assert!(p[0].0 < 1e-6, "{p:?}");
    assert!((p[1].0 - 150.2e-6).abs() < 1e-6, "{p:?}");
    assert!((p[0].1 - 48e-6).abs() < 2e-6, "{p:?}");
    assert!((p[1].1 - p[0].1).abs() < 0.1e-6, "{p:?}");
    // Low before the reset, floating while held, low again after the pulse.
    assert!(at(&w, 0, 99e-6) < 0.1);
    assert!((at(&w, 0, 120e-6) - 2.5).abs() < 0.01);
    assert!(at(&w, 0, 290e-6) < 0.1);
}

#[test]
fn pic_held_in_reset_by_mclr_restarts_on_release() {
    let dev = pic::Device::new(pic::by_name("PIC16F877A").unwrap());
    let src = "        org 0
        banksel TRISB
        bcf TRISB, 0
        banksel PORTB
        bsf PORTB, 0
        movlw 50
        movwf 0x20
wait:   decfsz 0x20, f
        goto wait
        bcf PORTB, 0
done:   goto done
        org 0x2007
        dw 0x3F39
";
    let fw = pic::asm::to_hex(&pic::asm::assemble(&dev, src).unwrap());
    let el = vec![
        powered(chip("PIC16F877A", fw, &[("RB0", "led")]), reset_on("mclr")),
        low_pulse("VR", "mclr", 5.0, 400e-6, 150e-6),
        dc("VH", "half", 2.5),
        r("RL", "led", "half", 10e3),
    ];
    let mut m = mixed(el, 1e-3, 1e-6);
    let w = run(&mut m, 1e-3, &["led"]);
    let p = pulses(&w, 0);
    assert_eq!(p.len(), 2, "{p:?}");
    // 1 Tcy = 1 µs: about 150 µs high, from power-on and from the release
    // (MCLR crosses VIH = 4 V about 80 ns after 550.1 µs).
    assert!(p[0].0 < 10e-6, "{p:?}");
    assert!((p[1].0 - p[0].0 - 550.2e-6).abs() < 2e-6, "{p:?}");
    assert!((p[0].1 - 150e-6).abs() < 5e-6, "{p:?}");
    assert!((p[1].1 - p[0].1).abs() < 1.1e-6, "{p:?}");
    assert!((at(&w, 0, 500e-6) - 2.5).abs() < 0.01);
}

#[test]
fn dspic_held_in_reset_stops_driving_and_runs_again_on_release() {
    // RD1 = !RB0 with RB0 held low: RD1 high whenever the program runs.
    let el = vec![
        powered(
            chip(
                "dsPIC30F2010",
                std::fs::read_to_string(format!(
                    "{}/tests/firmware/dspic/follow.hex",
                    env!("CARGO_MANIFEST_DIR")
                ))
                .unwrap(),
                &[("RB0", "in"), ("RD1", "out")],
            ),
            reset_on("mclr"),
        ),
        r("RI", "in", "0", 1e3),
        low_pulse("VR", "mclr", 5.0, 20e-6, 20e-6),
        dc("VH", "half", 2.5),
        r("RL", "out", "half", 10e3),
    ];
    let mut m = mixed(el, 60e-6, 1e-7);
    let w = run(&mut m, 60e-6, &["out"]);
    assert!(at(&w, 0, 19e-6) > 4.9);
    assert!((at(&w, 0, 30e-6) - 2.5).abs() < 0.01);
    // A few instructions after the release (40.1 µs) the output is set again.
    let up = crossings(&w, 0, 4.0)
        .into_iter()
        .find(|c| c.1 && c.0 > 30e-6)
        .unwrap()
        .0;
    assert!(up > 40.1e-6 && up < 41e-6, "{up}");
}

#[test]
fn stm32_held_in_reset_boots_again_on_release() {
    let el = vec![
        powered(
            chip(
                "STM32F103C8",
                firmware("stm32/tests/firmware/chip-f103.elf"),
                &[("PA0", "pwm"), ("PA9", "tx")],
            ),
            reset_on("nrst"),
        ),
        low_pulse("VR", "nrst", 3.3, 5e-3, 1e-3),
        dc("VH", "half", 1.65),
        r("RL", "pwm", "half", 10e3),
        r("RT", "tx", "0", 100e3),
    ];
    let mut m = mixed(el, 12e-3, 1e-6);
    let w = run(&mut m, 12e-3, &["pwm"]);
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    assert_eq!(out.matches("boot 72000000\n").count(), 2, "{out:?}");
    // The 1 kHz PWM on PA0 floats while held and runs again after the release.
    assert!((at(&w, 0, 5.5e-3) - 1.65).abs() < 0.01);
    let rises: Vec<f64> = crossings(&w, 0, 3.0)
        .into_iter()
        .filter(|c| c.1)
        .map(|c| c.0)
        .collect();
    assert!(rises.iter().any(|&t| t < 5e-3), "{rises:?}");
    assert!(
        rises.iter().filter(|&&t| t > 6e-3).count() >= 4,
        "{rises:?}"
    );
}

#[test]
fn outputs_swing_to_the_vdd_pin() {
    // VDD at 3.3 V: the pulse is 3.3 V high and the reset threshold scales.
    let el = vec![
        powered(
            chip("atmega328p", avr_hex(&AVR_PULSE), &[("PB5", "led")]),
            PowerPins {
                vdd: Some("vdd".into()),
                vss: Some("0".into()),
                reset: Some("vdd".into()),
                enable: None,
                osc: None,
            },
        ),
        dc("VDD", "vdd", 3.3),
        r("RL", "led", "0", 10e3),
    ];
    let mut m = mixed(el, 60e-6, 1e-7);
    let w = run(&mut m, 60e-6, &["led"]);
    let v = at(&w, 0, 20e-6);
    // 30 Ω output resistance into 10 kΩ.
    assert!((v - 3.3 * 10e3 / 10_030.0).abs() < 1e-3, "{v}");
    assert!(at(&w, 0, 55e-6) < 0.01);
}

#[test]
fn below_the_brown_out_level_the_chip_is_held_in_reset() {
    // VDD ramps from 0 to 3.3 V over 100 µs from 50 µs: the chip starts when
    // VDD passes 1.8 V + 0.1 V hysteresis (at about 107.6 µs).
    let el = vec![
        powered(
            chip("atmega328p", avr_hex(&AVR_PULSE), &[("PB5", "led")]),
            PowerPins {
                vdd: Some("vdd".into()),
                ..Default::default()
            },
        ),
        ElementSpec::VoltageSource {
            id: "VDD".into(),
            pos: "vdd".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Pulse {
                v1: 0.0,
                v2: 3.3,
                delay: 50e-6,
                rise: 100e-6,
                fall: 1e-7,
                width: 1.0,
                period: 2.0,
            }),
        },
        r("RL", "led", "0", 10e3),
        r("RH", "led", "half", 10e3),
        dc("VH", "half", 1.0),
    ];
    let mut m = mixed(el, 200e-6, 1e-7);
    let w = run(&mut m, 200e-6, &["led"]);
    // Unpowered: floating at the divider's 0.5 V.
    assert!((at(&w, 0, 40e-6) - 0.5).abs() < 0.01);
    let up = crossings(&w, 0, 1.5)
        .into_iter()
        .find(|c| c.1)
        .expect("runs once powered")
        .0;
    assert!((up - 107.6e-6).abs() < 1e-6, "{up}");
}

#[test]
fn a_chip_with_vdd_at_zero_never_runs() {
    let el = vec![
        powered(
            chip("atmega328p", avr_hex(&AVR_PULSE), &[("PB5", "led")]),
            PowerPins {
                vdd: Some("vdd".into()),
                vss: Some("0".into()),
                reset: None,
                enable: None,
                osc: None,
            },
        ),
        dc("VDD", "vdd", 0.0),
        dc("VH", "half", 2.5),
        r("RL", "led", "half", 10e3),
    ];
    let mut m = mixed(el, 100e-6, 1e-7);
    let w = run(&mut m, 100e-6, &["led"]);
    assert!(w.iter().all(|p| (p.1[0] - 2.5).abs() < 0.01));
}

#[test]
fn absent_power_pins_change_nothing() {
    // Old JSON (no `power`) loads, and saves without it.
    let json = r#"{"kind":"logic","id":"U1","chip":"atmega328p","pins":[]}"#;
    let e: ElementSpec = serde_json::from_str(json).unwrap();
    assert!(matches!(&e, ElementSpec::Logic { power, .. } if power.is_empty()));
    assert!(!serde_json::to_string(&e).unwrap().contains("power"));
    // A RESET pin tied high: the same run, point for point, as none.
    let circuit = |power: PowerPins| {
        vec![
            powered(
                chip("atmega328p", avr_hex(&AVR_PULSE), &[("PB5", "led")]),
                power,
            ),
            dc("V5", "v5", 5.0),
            r("RL", "led", "0", 10e3),
        ]
    };
    let none = run(
        &mut mixed(circuit(PowerPins::default()), 80e-6, 1e-7),
        80e-6,
        &["led"],
    );
    let tied = run(
        &mut mixed(circuit(reset_on("v5")), 80e-6, 1e-7),
        80e-6,
        &["led"],
    );
    assert_eq!(none.len(), tied.len());
    for (a, b) in none.iter().zip(&tied) {
        assert_eq!(a.0, b.0);
        assert!((a.1[0] - b.1[0]).abs() < 1e-9, "{a:?} {b:?}");
    }
}

#[test]
fn power_pins_on_a_chip_without_them_are_an_error() {
    let e = chip("74hc04", String::new(), &[]);
    let p = TranParams {
        tstop: 1e-6,
        tstep: 1e-7,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let el = vec![powered(e, reset_on("rst")), dc("V", "rst", 5.0)];
    let err = Mixed::new(&Netlist { elements: el }, &p).unwrap_err();
    assert!(err.to_string().contains("no reset"), "{err}");
}

#[test]
fn pin_current_flows_through_the_vdd_and_vss_pins() {
    // PB5 sources 2.5 V / 1030 Ω into a 2.5 V rail while high (to 48 µs),
    // then sinks the same from it. VDD and VSS sit on their own sources.
    let el = vec![
        powered(
            chip("atmega328p", avr_hex(&AVR_PULSE), &[("PB5", "pin")]),
            PowerPins {
                vdd: Some("vdd".into()),
                vss: Some("vss".into()),
                reset: None,
                enable: None,
                osc: None,
            },
        ),
        dc("VDD", "vdd", 5.0),
        dc("VSS", "vss", 0.0),
        dc("VM", "mid", 2.5),
        r("RL", "pin", "mid", 1e3),
    ];
    let mut m = mixed(el, 80e-6, 1e-7);
    let index = |id: &str| {
        m.circuit()
            .devices
            .iter()
            .position(|p| p.device.id() == id)
            .unwrap()
    };
    let probes = [index("VDD"), index("VSS"), index("RL")];
    let bridges: Vec<usize> = (0..m.circuit().devices.len())
        .filter(|&k| m.circuit().devices[k].device.id().starts_with("U1:"))
        .collect();
    let all: Vec<usize> = probes.iter().chain(&bridges).copied().collect();
    let mut seen = Vec::new();
    m.advance(80e-6, usize::MAX, &all, |t, _, c| {
        // Current out of each source's + terminal; into RL at `pin`.
        let (vdd, vss, load) = (-c[0][0], -c[1][0], c[2][0]);
        // KCL over the chip: every bridge terminal on the port pin, VDD and VSS.
        let chip: f64 = c[3..].iter().flatten().sum();
        seen.push((t, vdd, vss, load, chip));
        true
    })
    .unwrap();
    let at = |t: f64| *seen.iter().rev().find(|p| p.0 <= t).unwrap();
    let expect = 2.5 / 1030.0;
    // Sourcing: from VDD, nothing through VSS.
    let (_, vdd, vss, load, chip) = at(20e-6);
    assert!((load - expect).abs() < 1e-6, "{load}");
    assert!((vdd - load).abs() < 1e-8, "{vdd} {load}");
    assert!(vss.abs() < 1e-8, "{vss}");
    assert!(chip.abs() < 1e-12, "{chip}");
    // Sinking: back to VSS (into its source), nothing from VDD.
    let (_, vdd, vss, load, chip) = at(70e-6);
    assert!((load + expect).abs() < 1e-6, "{load}");
    assert!((vss - load).abs() < 1e-8, "{vss} {load}");
    assert!(vdd.abs() < 1e-8, "{vdd}");
    assert!(chip.abs() < 1e-12, "{chip}");
}

/// PB5's high pulses with RESET pulled low from 20 µs for `width` s.
fn avr_with_reset_pulse(width: f64, power: PowerPins) -> Vec<(f64, f64)> {
    let el = vec![
        powered(
            chip("atmega328p", avr_hex(&AVR_PULSE), &[("PB5", "led")]),
            power,
        ),
        low_pulse("VR", "rst", 5.0, 20e-6, width),
        dc("VH", "half", 2.5),
        r("RL", "led", "half", 10e3),
    ];
    let mut m = mixed(el, 150e-6, 1e-7);
    pulses(&run(&mut m, 150e-6, &["led"]), 0)
}

#[test]
fn a_reset_pulse_shorter_than_the_minimum_is_ignored() {
    // ATmega328P tRST 2.5 µs: 2.2 µs below 1.5 V does nothing, 2.8 µs resets.
    let short = avr_with_reset_pulse(2.2e-6, reset_on("rst"));
    assert_eq!(short.len(), 1, "{short:?}");
    assert!((short[0].1 - 48e-6).abs() < 2e-6, "{short:?}");
    let long = avr_with_reset_pulse(2.8e-6, reset_on("rst"));
    assert_eq!(long.len(), 2, "{long:?}");
    // Cut short once the Low has lasted 2.5 µs (at 22.57 µs), then the
    // whole pulse again from the release.
    assert!(
        (long[0].0 + long[0].1 - 22.57e-6).abs() < 0.1e-6 && (long[1].1 - 48e-6).abs() < 2e-6,
        "{long:?}"
    );
}

#[test]
fn a_low_enable_pin_holds_the_chip_off() {
    let enable = PowerPins {
        enable: Some("rst".into()),
        ..Default::default()
    };
    let p = avr_with_reset_pulse(10e-6, enable);
    assert_eq!(p.len(), 2, "{p:?}");
    assert!((p[1].0 - 30.2e-6).abs() < 1e-6, "{p:?}");
}

#[test]
fn a_crystal_on_the_oscillator_pins_sets_the_clock() {
    // An 8 MHz crystal (motional 0.026386 H, 15 fF) on XTAL1 / XTAL2 of a
    // part set to 16 MHz: the 48 µs pulse takes 96 µs. Without the crystal
    // (or with it elsewhere) the setting holds.
    let run_with = |osc: Option<[&str; 2]>| {
        let el = vec![
            powered(
                chip(
                    "atmega328p",
                    avr_hex(&AVR_PULSE),
                    &[("PB5", "led"), ("PB6", "x1"), ("PB7", "x2")],
                ),
                PowerPins {
                    osc: osc.map(|o| o.map(String::from)),
                    ..Default::default()
                },
            ),
            ElementSpec::Crystal {
                id: "Y1".into(),
                a: "x1".into(),
                b: "x2".into(),
                rm: 30.0,
                lm: 0.026386,
                cm: 15e-15,
                c0: 5e-12,
            },
            r("RX", "x1", "0", 1e6),
            dc("VH", "half", 2.5),
            r("RL", "led", "half", 10e3),
        ];
        let mut m = mixed(el, 150e-6, 1e-7);
        pulses(&run(&mut m, 150e-6, &["led"]), 0)
    };
    let slow = run_with(Some(["x2", "x1"]));
    assert_eq!(slow.len(), 1, "{slow:?}");
    assert!((slow[0].1 - 96e-6).abs() < 4e-6, "{slow:?}");
    for osc in [None, Some(["x1", "led"])] {
        let fast = run_with(osc);
        assert!((fast[0].1 - 48e-6).abs() < 2e-6, "{fast:?}");
    }
}

/// A crystal element `id` of `hz` (motional 15 fF) between `a` and `b`.
fn crystal(id: &str, a: &str, b: &str, hz: f64) -> ElementSpec {
    let cm = 15e-15;
    let lm = 1.0 / ((2.0 * std::f64::consts::PI * hz).powi(2) * cm);
    ElementSpec::Crystal {
        id: id.into(),
        a: a.into(),
        b: b.into(),
        rm: 30.0,
        lm,
        cm,
        c0: 5e-12,
    }
}

/// Mean period (s) of the rising crossings of `level` on node `k` after `from`.
fn period(w: &Wave, k: usize, level: f64, from: f64) -> f64 {
    let rises: Vec<f64> = crossings(w, k, level)
        .into_iter()
        .filter(|c| c.1 && c.0 > from)
        .map(|c| c.0)
        .collect();
    assert!(rises.len() > 2, "{rises:?}");
    (rises[rises.len() - 1] - rises[0]) / (rises.len() - 1) as f64
}

/// The oscillator nets `osc` of a chip, with an `hz` crystal across "x1"
/// and "x2" (each on 1 MΩ to ground).
fn with_crystal(osc: Option<[&str; 2]>, hz: f64) -> (PowerPins, Vec<ElementSpec>) {
    let power = PowerPins {
        osc: osc.map(|o| o.map(String::from)),
        ..Default::default()
    };
    let parts = vec![
        crystal("Y1", "x1", "x2", hz),
        r("RX1", "x1", "0", 1e6),
        r("RX2", "x2", "0", 1e6),
    ];
    (power, parts)
}

#[test]
fn a_dspic_crystal_sets_fcy_through_the_fosc_word() {
    // pwm.hex: PWM period 100 Tcy, no FOSC word (erased: EC w/PLL 16x), so an
    // 8 MHz crystal gives FCY 32 MHz (3.125 µs); the setting is 24.576 MIPS.
    let pwm = |osc| {
        let (power, mut el) = with_crystal(osc, 8e6);
        el.extend([
            powered(
                chip(
                    "dsPIC30F2010",
                    std::fs::read_to_string(format!(
                        "{}/tests/firmware/dspic/pwm.hex",
                        env!("CARGO_MANIFEST_DIR")
                    ))
                    .unwrap(),
                    &[("RE0", "pwm")],
                ),
                power,
            ),
            r("RL", "pwm", "0", 10e3),
        ]);
        let mut m = mixed(el, 40e-6, 2e-8);
        period(&run(&mut m, 40e-6, &["pwm"]), 0, 2.5, 5e-6)
    };
    let p = pwm(Some(["x1", "x2"]));
    assert!((p - 3.125e-6).abs() < 0.02e-6, "{p}");
    let p = pwm(None);
    assert!((p - 100.0 / 24.576e6).abs() < 0.02e-6, "{p}");
}

#[test]
fn an_stm32_crystal_is_its_hse() {
    // chip-f103: HSE × 9 by the PLL, TIM2 PWM prescaled for 72 MHz (1 kHz).
    // A 12 MHz crystal gives 108 MHz, so the PWM runs at 1.5 kHz.
    let (power, mut el) = with_crystal(Some(["x2", "x1"]), 12e6);
    el.extend([
        powered(
            chip(
                "STM32F103C8",
                firmware("stm32/tests/firmware/chip-f103.elf"),
                &[("PA0", "pwm"), ("PA9", "tx")],
            ),
            power,
        ),
        dc("VH", "half", 1.65),
        r("RL", "pwm", "half", 10e3),
        r("RT", "tx", "0", 100e3),
    ]);
    let mut m = mixed(el, 6e-3, 1e-6);
    let w = run(&mut m, 6e-3, &["pwm"]);
    let p = period(&w, 0, 3.0, 1e-3);
    assert!((p - 1e-3 / 1.5).abs() < 2e-6, "{p}");
    let out: String = m
        .serial_output()
        .into_iter()
        .flat_map(|(_, b)| b)
        .map(char::from)
        .collect();
    // The program prints its compile-time HCLK constant.
    assert!(out.contains("boot 72000000"), "{out:?}");
}

#[test]
fn the_crystal_rule_matches_the_shared_fixture() {
    // `tests/data/crystal_clock.json`, also read by the web's `crystalClock` test.
    let text = std::fs::read_to_string(format!(
        "{}/tests/data/crystal_clock.json",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    let v: serde_json::Value = serde_json::from_str(&text).unwrap();
    let net: Netlist = serde_json::from_value(v["netlist"].clone()).unwrap();
    // The engine looks for the crystal after flattening subcircuits (mixed.rs).
    let flat = engine_core::netlist::flatten(&net.elements).unwrap();
    for e in &net.elements {
        let ElementSpec::Logic { id, power, .. } = e else {
            continue;
        };
        let got = power
            .osc
            .as_ref()
            .and_then(|o| engine_core::netlist::crystal_across(&flat, o));
        let want = &v["expect"][id];
        match got {
            None => assert!(want.is_null(), "{id}: {want}"),
            Some((x, hz)) => {
                assert_eq!(want[0], x, "{id}");
                assert!((want[1].as_f64().unwrap() - hz).abs() < 1e-6, "{id}: {hz}");
            }
        }
    }
}

#[test]
fn esp8266_is_off_while_en_is_low_and_restarts_after_an_rst_pulse() {
    // chip.bin prints "boot 80" first. EN rises at 5 ms; RST is low from 20
    // to 21 ms.
    let power = PowerPins {
        reset: Some("rst".into()),
        enable: Some("en".into()),
        ..Default::default()
    };
    let el = vec![
        powered(
            chip(
                "ESP8266",
                firmware("esp8266/tests/firmware/chip.bin"),
                &[("GPIO1", "tx")],
            ),
            power,
        ),
        r("RT", "tx", "0", 100e3),
        ElementSpec::VoltageSource {
            id: "VEN".into(),
            pos: "en".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Pulse {
                v1: 0.0,
                v2: 3.3,
                delay: 5e-3,
                rise: 1e-6,
                fall: 1e-6,
                width: 1.0,
                period: 2.0,
            }),
        },
        low_pulse("VR", "rst", 3.3, 20e-3, 1e-3),
    ];
    let mut m = mixed(el, 30e-3, 1e-6);
    let mut out = String::new();
    let mut boots = |m: &mut Mixed, until: f64| {
        m.advance(until, usize::MAX, &[], |_, _, _| true).unwrap();
        out.extend(
            m.serial_output()
                .into_iter()
                .flat_map(|(_, b)| b)
                .map(char::from),
        );
        out.matches("boot 80\n").count()
    };
    // Off while EN is low: the TX pin floats (pulled to 0 V) and nothing is sent.
    assert_eq!(boots(&mut m, 4.9e-3), 0);
    assert_eq!(boots(&mut m, 19.9e-3), 1);
    assert_eq!(boots(&mut m, 30e-3), 2);
    // Without the pins it has booted by 4.9 ms.
    let el = vec![
        chip(
            "ESP8266",
            firmware("esp8266/tests/firmware/chip.bin"),
            &[("GPIO1", "tx")],
        ),
        r("RT", "tx", "0", 100e3),
    ];
    let mut m = mixed(el, 5e-3, 1e-6);
    m.advance(4.9e-3, usize::MAX, &[], |_, _, _| true).unwrap();
    let out: Vec<u8> = m.serial_output().into_iter().flat_map(|(_, b)| b).collect();
    assert!(out.starts_with(b"boot 80\n"), "{out:?}");
}

/// `hex` with data records `extra` (byte address, bytes) added before its
/// end-of-file record.
fn with_records(hex: &str, extra: &[(u32, &[u8])]) -> String {
    let record = |kind: u8, addr: u16, data: &[u8]| {
        let mut b = vec![data.len() as u8, (addr >> 8) as u8, addr as u8, kind];
        b.extend_from_slice(data);
        let sum = b.iter().fold(0u8, |s, x| s.wrapping_add(*x)).wrapping_neg();
        b.push(sum);
        format!(
            ":{}\n",
            b.iter().map(|x| format!("{x:02X}")).collect::<String>()
        )
    };
    let mut out: String = hex
        .lines()
        .filter(|l| !l.starts_with(":00000001"))
        .map(|l| format!("{l}\n"))
        .collect();
    for &(a, data) in extra {
        out += &record(4, 0, &[(a >> 24) as u8, (a >> 16) as u8]);
        out += &record(0, a as u16, data);
    }
    out + ":00000001FF\n"
}

/// Whether `chip`, with VDD (and RESET) on a `vdd` V supply, drives `out`
/// above half the supply within `tstop` (it runs) or never does (held).
fn runs_at(chip: ElementSpec, vdd: f64, tstop: f64) -> bool {
    let el = vec![
        powered(
            chip,
            PowerPins {
                vdd: Some("vdd".into()),
                vss: Some("0".into()),
                reset: Some("vdd".into()),
                ..Default::default()
            },
        ),
        dc("VDD", "vdd", vdd),
        r("RL", "out", "0", 10e3),
    ];
    let mut m = mixed(el, tstop, 1e-7);
    let w = run(&mut m, tstop, &["out"]);
    w.iter().any(|(_, v)| v[0] > vdd / 2.0)
}

#[test]
fn avr_brown_out_follows_the_extended_fuse_or_the_setting() {
    let avr = |efuse: Option<u8>, bod: f64| {
        let mut hex = avr_hex(&AVR_PULSE);
        if let Some(e) = efuse {
            hex = with_records(&hex, &[(0x82_0000, &[0xFF, 0xD9, e])]);
        }
        let mut c = chip("atmega328p", hex, &[("PB5", "out")]);
        if let ElementSpec::Logic { model, .. } = &mut c {
            model.insert("BOD".into(), bod);
        }
        c
    };
    // BODLEVEL 100 (4.3 V) holds the chip at 3.3 V; 111 (off) lets it run.
    assert!(!runs_at(avr(Some(0xFC), 0.0), 3.3, 30e-6));
    assert!(
        runs_at(avr(Some(0xFF), 4.3), 3.3, 30e-6),
        "fuses win over the setting"
    );
    // No fuses: the setting (2.7 V) at 2.5 V holds it; off lets it run.
    assert!(!runs_at(avr(None, 2.7), 2.5, 30e-6));
    assert!(runs_at(avr(None, 0.0), 2.5, 30e-6));
}

#[test]
fn pic_brown_out_follows_the_configuration_words() {
    let pic = |name: &str, config: &str| {
        let dev = pic::Device::new(pic::by_name(name).unwrap());
        let src = format!(
            "        org 0
        banksel TRISB
        bcf TRISB, 0
        banksel PORTB
        bsf PORTB, 0
done:   goto done
{config}"
        );
        let fw = pic::asm::to_hex(&pic::asm::assemble(&dev, &src).unwrap());
        chip(name, fw, &[("RB0", "out")])
    };
    // PIC16F877A: BOREN (bit 6) set holds the chip at 3.3 V (VBOR 4.0 V).
    let a = |c: u16| {
        pic(
            "PIC16F877A",
            &format!("        org 0x2007\n        dw {c:#06X}\n"),
        )
    };
    assert!(!runs_at(a(0x3F79), 3.3, 50e-6));
    assert!(runs_at(a(0x3F39), 3.3, 50e-6));
    // No configuration word: the minimum supply only.
    assert!(runs_at(pic("PIC16F877A", ""), 3.3, 50e-6));
    // PIC16F887: BOREN<1:0> = 11 with BOR4V = 0 (2.1 V) holds it at 2.05 V,
    // BOR4V = 1 (4.0 V) at 3.3 V; BOREN = 00 lets it run at 2.05 V.
    let b = |c1: u16, c2: u16| {
        pic(
            "PIC16F887",
            &format!("        org 0x2007\n        dw {c1:#06X}\n        dw {c2:#06X}\n"),
        )
    };
    assert!(!runs_at(b(0x3FF4, 0x3EFF), 2.05, 50e-6));
    assert!(runs_at(b(0x3CF4, 0x3EFF), 2.05, 50e-6));
    assert!(!runs_at(b(0x3FF4, 0x3FFF), 3.3, 50e-6));
    assert!(runs_at(b(0x3FF4, 0x3EFF), 3.3, 50e-6));
}

#[test]
fn dspic_brown_out_follows_fborpor() {
    // follow.hex: RD1 = !RB0, RB0 pulled low, so RD1 goes high when it runs.
    let ds = |fborpor: Option<u16>| {
        let mut hex = std::fs::read_to_string(format!(
            "{}/tests/firmware/dspic/follow.hex",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        if let Some(w) = fborpor {
            hex = with_records(&hex, &[(2 * 0xF8_0004, &[w as u8, (w >> 8) as u8, 0, 0])]);
        }
        let mut el = chip("dsPIC30F2010", hex, &[("RB0", "in"), ("RD1", "out")]);
        if let ElementSpec::Logic { pins, .. } = &mut el {
            // RB0 to ground ("0" is ground).
            let k = pins.iter().position(|p| p == "in").unwrap();
            pins[k] = "0".into();
        }
        el
    };
    // BOREN with BORV = 01 (4.25 V) holds it at 3.3 V; BOREN clear lets it run.
    assert!(!runs_at(ds(Some(0x8093)), 3.3, 20e-6));
    assert!(runs_at(ds(Some(0x8013)), 3.3, 20e-6));
    assert!(runs_at(ds(None), 3.3, 20e-6));
}

#[test]
fn an_stm32_reset_keeps_what_the_program_wrote_to_flash() {
    // flash_keep.bin: PA0 high if 0x08001000 holds 0x1234, else it writes
    // 0x1234 there and leaves PA0 low. NRST low from 200 to 300 µs.
    let el = vec![
        powered(
            chip(
                "STM32F103C8",
                firmware("engine-core/tests/firmware/stm32/flash_keep.bin"),
                &[("PA0", "out")],
            ),
            reset_on("nrst"),
        ),
        low_pulse("VR", "nrst", 3.3, 200e-6, 100e-6),
        r("RL", "out", "0", 10e3),
    ];
    let mut m = mixed(el, 600e-6, 1e-7);
    let w = run(&mut m, 600e-6, &["out"]);
    assert!(at(&w, 0, 190e-6) < 0.1, "first run: flash erased, PA0 low");
    assert!(
        at(&w, 0, 550e-6) > 3.0,
        "after the reset the word is still there"
    );
}

/// Current (A) from a 5 V source through 100 Ω into input 1A of a 74HC04
/// at 3.3 V, with `tolerant` on the element.
fn clamp_current(tolerant: Option<engine_core::netlist::Tolerant>) -> f64 {
    let mut u = chip("74hc04", String::new(), &[("1A", "in"), ("1Y", "out")]);
    if let ElementSpec::Logic {
        model, tolerant: t, ..
    } = &mut u
    {
        model.insert("VCC".into(), 3.3);
        *t = tolerant;
    }
    let el = vec![
        u,
        dc("V5", "src", 5.0),
        r("RS", "src", "in", 100.0),
        r("RL", "out", "0", 1e6),
    ];
    let mut m = mixed(el, 2e-6, 1e-7);
    let w = run(&mut m, 2e-6, &["src", "in"]);
    let (_, v) = w.last().unwrap();
    (v[0] - v[1]) / 100.0
}

#[test]
fn a_5v_signal_into_a_3v3_input_flows_through_its_clamp_unless_tolerant() {
    use engine_core::netlist::Tolerant;
    // Not tolerant: clamps at 3.3 + 0.6 V through 10 Ω: (5 − 3.9) / 110 Ω.
    let i = clamp_current(None);
    assert!((i - 1.1 / 110.0).abs() < 1e-4, "{i}");
    // Tolerant (all, or this pin): only the 1 GΩ input resistance.
    assert!(clamp_current(Some(Tolerant::All(true))).abs() < 1e-8);
    let pins = Some(Tolerant::Pins(vec![true; 14]));
    assert!(clamp_current(pins).abs() < 1e-8);
    let other = Some(Tolerant::Pins(vec![false; 14]));
    assert!((clamp_current(other) - i).abs() < 1e-9);
}
