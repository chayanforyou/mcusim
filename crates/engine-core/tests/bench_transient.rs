//! Solver benchmarks (ignored by default). Run with
//! `cargo test -p engine-core --release --test bench_transient -- --ignored --nocapture`.
//! Each prints the best wall time of several runs and a checksum of every
//! accepted point, so a change can be checked for bit-identical results.
//! `BENCH=<name>` runs one benchmark only.

use std::time::{Duration, Instant};

use engine_core::analysis::transient::{Method, TranParams, Transient};
use engine_core::digital::Mixed;
use engine_core::{Circuit, ElementSpec, ModelParams, Netlist, Source, Waveform};

const RUNS: usize = 5;

fn params(tstop: f64, tstep: f64) -> TranParams {
    TranParams {
        tstop,
        tstep,
        max_step: None,
        method: Method::Trapezoidal,
        tolerances: Default::default(),
        start: Default::default(),
    }
}

fn model(given: &[(&str, f64)]) -> ModelParams {
    given.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect()
}

fn mos(id: String, [d, g, s, b]: [&str; 4], pmos: bool) -> ElementSpec {
    let (vto, kp, w) = if pmos {
        (-0.9, 25e-6, 40e-6)
    } else {
        (0.8, 60e-6, 20e-6)
    };
    ElementSpec::Mosfet {
        id,
        d: d.into(),
        g: g.into(),
        s: s.into(),
        b: b.into(),
        pmos,
        model: model(&[
            ("VTO", vto),
            ("KP", kp),
            ("LAMBDA", 0.03),
            ("TOX", 20e-9),
            ("CGSO", 2e-10),
            ("CGDO", 2e-10),
            ("CBD", 20e-15),
            ("CBS", 20e-15),
            ("W", w),
            ("L", 2e-6),
        ]),
    }
}

fn dc(id: &str, pos: &str, volts: f64) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: pos.into(),
        neg: "0".into(),
        volts: Source::Dc(volts),
    }
}

fn cap(id: String, a: &str, farads: f64) -> ElementSpec {
    ElementSpec::Capacitor {
        id,
        a: a.into(),
        b: "0".into(),
        farads,
    }
}

fn res(id: String, a: &str, b: &str, ohms: f64) -> ElementSpec {
    ElementSpec::Resistor {
        id,
        a: a.into(),
        b: b.into(),
        ohms,
    }
}

/// Pulse-driven CMOS inverter chains: `chains` x `stages` inverters
/// (2 MOSFETs and a load each), each chain ending in a diode clamp.
fn chains(chains: usize, stages: usize) -> Netlist {
    let mut e = vec![
        dc("VDD", "vdd", 5.0),
        ElementSpec::VoltageSource {
            id: "VIN".into(),
            pos: "in".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Pulse {
                v1: 0.0,
                v2: 5.0,
                delay: 1e-9,
                rise: 1e-9,
                fall: 1e-9,
                width: 10e-9,
                period: 25e-9,
            }),
        },
    ];
    for c in 0..chains {
        let node = |k: usize| match k {
            0 => "in".to_owned(),
            k => format!("n{c}_{k}"),
        };
        for k in 0..stages {
            let (i, o) = (node(k), node(k + 1));
            e.push(mos(format!("MN{c}_{k}"), [&o, &i, "0", "0"], false));
            e.push(mos(format!("MP{c}_{k}"), [&o, &i, "vdd", "vdd"], true));
            e.push(cap(format!("C{c}_{k}"), &o, (50 + 20 * c) as f64 * 1e-15));
            e.push(res(format!("R{c}_{k}"), &o, "0", 1e6));
        }
        let clamp = format!("clamp{c}");
        e.push(res(format!("RO{c}"), &node(stages), &clamp, 1e3));
        e.push(ElementSpec::Diode {
            id: format!("D{c}"),
            anode: clamp,
            cathode: "0".into(),
            model: model(&[("IS", 1e-14), ("N", 1.0), ("CJO", 1e-12)]),
        });
    }
    Netlist { elements: e }
}

/// `copies` behavioural-source stages (the golden `tran_behavioral` circuit)
/// on one sine source.
fn behavioral(copies: usize) -> Netlist {
    let mut e = vec![
        ElementSpec::VoltageSource {
            id: "V1".into(),
            pos: "in".into(),
            neg: "0".into(),
            volts: Source::Wave(Waveform::Sine {
                offset: 0.0,
                amplitude: 2.0,
                freq: 1e3,
                delay: 0.0,
                damping: 0.0,
                phase: 0.0,
            }),
        },
        res("RIN".into(), "in", "0", 1e3),
    ];
    for k in 0..copies {
        let (out, x) = (format!("out{k}"), format!("x{k}"));
        e.push(ElementSpec::BehavioralVoltage {
            id: format!("B{k}"),
            pos: out.clone(),
            neg: "0".into(),
            expr: format!("2*tanh(V(in)) + 0.5*sin(2*pi*{}k*time)", 3 + k),
        });
        e.push(res(format!("R{k}"), &out, &x, 1e3));
        e.push(ElementSpec::BehavioralCurrent {
            id: format!("BI{k}"),
            pos: x.clone(),
            neg: "0".into(),
            expr: format!("1m*V({x})^2 + 0.5*I(V1)"),
        });
        e.push(cap(format!("C{k}"), &x, 1e-6));
    }
    Netlist { elements: e }
}

fn logic(id: &str, chip: &str, pins: &[&str], m: &[(&str, f64)]) -> ElementSpec {
    ElementSpec::Logic {
        id: id.into(),
        chip: chip.into(),
        pins: pins.iter().map(|p| (*p).to_owned()).collect(),
        model: model(m),
        firmware: None,
        power: Default::default(),
        tolerant: None,
    }
}

/// 10 MHz clock → 74HC161 → DAC, the clock also driving a CMOS inverter.
fn counter() -> Netlist {
    let mut e = vec![
        logic("CK", "clock", &["clk"], &[("FREQ", 10e6)]),
        dc("VH", "hi", 5.0),
        logic(
            "U1",
            "74hc161",
            &[
                "hi", "clk", "0", "0", "0", "0", "hi", "hi", "hi", "q0", "q1", "q2", "q3", "rco",
            ],
            &[],
        ),
        logic(
            "U2",
            "dac",
            &["q0", "q1", "q2", "q3", "out"],
            &[("BITS", 4.0)],
        ),
        res("RL".into(), "out", "0", 10e3),
        cap("CL".into(), "out", 1e-12),
        mos("MN".into(), ["inv", "clk", "0", "0"], false),
        mos("MP".into(), ["inv", "clk", "hi", "hi"], true),
        cap("CI".into(), "inv", 100e-15),
    ];
    for (k, q) in ["q0", "q1", "q2", "q3"].iter().enumerate() {
        e.push(res(format!("RQ{k}"), q, "0", 10e3));
    }
    Netlist { elements: e }
}

/// FNV-1a over the bits of every sample.
#[derive(Default)]
struct Sum(u64, usize);

impl Sum {
    fn add(&mut self, t: f64, x: &[f64]) {
        if self.0 == 0 {
            self.0 = 0xcbf2_9ce4_8422_2325;
        }
        for v in std::iter::once(t).chain(x.iter().copied()) {
            self.0 = (self.0 ^ v.to_bits()).wrapping_mul(0x100_0000_01b3);
        }
        self.1 += 1;
    }
}

/// Time `run`; with `BENCH=<name>` set, only that benchmark runs (for profiling).
fn bench(name: &str, mut run: impl FnMut() -> Sum) {
    if std::env::var("BENCH").is_ok_and(|b| b != name) {
        return;
    }
    let mut best = Duration::MAX;
    let mut sum = Sum::default();
    for _ in 0..RUNS {
        let start = Instant::now();
        sum = run();
        best = best.min(start.elapsed());
    }
    println!(
        "{name:<10} best {:>9.2} ms  points {:>7}  checksum {:016x}",
        best.as_secs_f64() * 1e3,
        sum.1,
        sum.0
    );
}

#[test]
#[ignore = "benchmark"]
fn transient_benchmarks() {
    let net = chains(3, 6);
    let circuit = Circuit::compile(&net).unwrap();
    bench("chain", || {
        let p = params(100e-9, 0.1e-9);
        let mut tran = Transient::new(&circuit, &p).unwrap();
        let mut sum = Sum::default();
        tran.advance(&circuit, p.tstop, usize::MAX, &[], |t, x, _| {
            sum.add(t, x);
            true
        })
        .unwrap();
        sum
    });
    bench("chain-live", || {
        // A live run: many short `advance` calls, currents read after each.
        let p = params(100e-9, 0.1e-9);
        let mut tran = Transient::new(&circuit, &p).unwrap();
        let mut sum = Sum::default();
        let mut until = 0.0;
        while !tran.finished() {
            until += 0.2e-9;
            tran.advance(&circuit, until, usize::MAX, &[], |t, x, _| {
                sum.add(t, x);
                true
            })
            .unwrap();
            let i = tran.device_currents();
            sum.add(i.len() as f64, &i[1]);
        }
        sum
    });
    let net = behavioral(10);
    let circuit = Circuit::compile(&net).unwrap();
    bench("behavioral", || {
        let p = params(3e-3, 1e-6);
        let mut tran = Transient::new(&circuit, &p).unwrap();
        let mut sum = Sum::default();
        tran.advance(&circuit, p.tstop, usize::MAX, &[], |t, x, _| {
            sum.add(t, x);
            true
        })
        .unwrap();
        sum
    });
    let net = counter();
    bench("counter", || {
        let p = params(20e-6, 10e-9);
        let mut m = Mixed::new(&net, &p).unwrap();
        let mut sum = Sum::default();
        m.advance(p.tstop, usize::MAX, &[], |t, x, _| {
            sum.add(t, x);
            true
        })
        .unwrap();
        sum
    });
    let blink = Netlist {
        elements: vec![
            blink_mcu(),
            res("R1".into(), "led", "0", 1e3),
            res("R2".into(), "pwm", "0", 10e3),
        ],
    };
    bench("mcu-blink", || {
        let p = params(30e-3, 1e-6);
        let mut m = Mixed::new(&blink, &p).unwrap();
        let mut sum = Sum::default();
        m.advance(p.tstop, usize::MAX, &[], |t, x, _| {
            sum.add(t, x);
            true
        })
        .unwrap();
        sum
    });
}

/// ATmega328P running `blink` (PB5 toggles each ms, PD6 fast PWM).
fn blink_mcu() -> ElementSpec {
    const PINS: [&str; 23] = [
        "PB0", "PB1", "PB2", "PB3", "PB4", "PB5", "PB6", "PB7", "PC0", "PC1", "PC2", "PC3", "PC4",
        "PC5", "PD0", "PD1", "PD2", "PD3", "PD4", "PD5", "PD6", "PD7", "AREF",
    ];
    let path = format!(
        "{}/../avr/tests/firmware/blink.hex",
        env!("CARGO_MANIFEST_DIR")
    );
    let net = |p: &str| match p {
        "PB5" => "led",
        "PD6" => "pwm",
        _ => "",
    };
    ElementSpec::Logic {
        id: "U1".into(),
        chip: "atmega328p".into(),
        pins: PINS.iter().map(|p| net(p).to_owned()).collect(),
        model: Default::default(),
        firmware: Some(std::fs::read_to_string(path).unwrap()),
        power: Default::default(),
        tolerant: None,
    }
}
