//! PIC12F/16F parts in mixed-signal runs. Programs are assembled with the
//! `pic` crate's assembler; FOSC 4 MHz unless stated (1 Tcy = 1 µs).

use engine_core::analysis::transient::TranParams;
use engine_core::digital::Mixed;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

const TCY: f64 = 1e-6;

/// Assemble `src` for `device` with configuration word `config`.
fn hex(device: &str, config: u16, src: &str) -> String {
    let dev = pic::Device::new(pic::by_name(device).unwrap());
    let src = format!("{src}\n        org 0x2007\n        dw {config:#06x}\n");
    pic::asm::to_hex(&pic::asm::assemble(&dev, &src).unwrap())
}

fn chip(device: &str, firmware: String, nets: &[(&str, &str)]) -> ElementSpec {
    let dev = pic::Device::new(pic::by_name(device).unwrap());
    ElementSpec::Logic {
        id: "U1".into(),
        chip: device.into(),
        pins: dev
            .pin_names()
            .iter()
            .map(|p| {
                nets.iter()
                    .find(|n| n.0 == p)
                    .map_or(String::new(), |n| n.1.to_owned())
            })
            .collect(),
        model: Default::default(),
        firmware: Some(firmware),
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

fn source(id: &str, net: &str, w: Waveform) -> ElementSpec {
    ElementSpec::VoltageSource {
        id: id.into(),
        pos: net.into(),
        neg: "0".into(),
        volts: Source::Wave(w),
    }
}

type Wave = Vec<(f64, Vec<f64>)>;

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

fn run(elements: Vec<ElementSpec>, tstop: f64, tstep: f64, nodes: &[&str]) -> Wave {
    let mut m = mixed(elements, tstop, tstep);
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

fn crossings(w: &Wave, k: usize, level: f64) -> Vec<(f64, bool)> {
    w.windows(2)
        .filter(|p| (p[0].1[k] - level) * (p[1].1[k] - level) < 0.0)
        .map(|p| {
            let (a, b) = (p[0].1[k], p[1].1[k]);
            (p[0].0 + (level - a) / (b - a) * (p[1].0 - p[0].0), b > a)
        })
        .collect()
}

#[test]
fn ccp_pwm_has_the_programmed_period_and_duty() {
    // PR2 = 49: 50 µs period; CCPR1L:DC1B = 0x19:2 → 102 Tosc = 25.5 µs high.
    let fw = hex(
        "PIC16F877A",
        0x3F39,
        "        org 0
        banksel PR2
        movlw 49
        movwf PR2
        bcf TRISC, 2
        banksel CCPR1L
        movlw 0x19
        movwf CCPR1L
        movlw b'00101100'
        movwf CCP1CON
        movlw b'00000100'
        movwf T2CON
done:   goto done",
    );
    let el = vec![
        chip("PIC16F877A", fw, &[("RC2", "pwm")]),
        r("RL", "pwm", "0", 10e3),
    ];
    let w = run(el, 400e-6, 1e-7, &["pwm"]);
    let c = crossings(&w, 0, 2.5);
    let rises: Vec<f64> = c.iter().filter(|x| x.1).map(|x| x.0).collect();
    assert!(rises.len() >= 5, "{c:?}");
    for p in rises.windows(2).skip(1) {
        assert!(
            (p[1] - p[0] - 50e-6).abs() < 0.05e-6,
            "period {}",
            p[1] - p[0]
        );
    }
    let r0 = rises[2];
    let f0 = c.iter().find(|x| !x.1 && x.0 > r0).unwrap().0;
    assert!((f0 - r0 - 25.5e-6).abs() < 0.05e-6, "high {}", f0 - r0);
}

#[test]
fn input_with_pull_up_follows_a_switch() {
    // RB0 (weak pull-up) is copied to RB1. A switch to ground pulls RB0 low.
    // A loop pass plus the write takes up to 10 Tcy.
    let fw = hex(
        "PIC16F628A",
        0x3F38,
        "        org 0
        banksel OPTION_REG
        bcf OPTION_REG, 7
        bcf TRISB, 1
        banksel PORTB
loop:   btfss PORTB, 0
        goto low
        bsf PORTB, 1
        goto loop
low:    bcf PORTB, 1
        goto loop",
    );
    let sw = Waveform::Pulse {
        v1: 5.0,
        v2: 0.0,
        delay: 50e-6,
        rise: 10e-9,
        fall: 10e-9,
        width: 50e-6,
        period: 100e-6,
    };
    // The source through 100 Ω acts as a switch; at 5 V it adds to the pull-up.
    let el = vec![
        chip("PIC16F628A", fw, &[("RB0", "in"), ("RB1", "out")]),
        source("V1", "sw", sw),
        r("RS", "sw", "in", 100.0),
        r("RL", "out", "0", 10e3),
    ];
    let w = run(el, 300e-6, 1e-7, &["in", "out"]);
    let ins = crossings(&w, 0, 2.5);
    let outs = crossings(&w, 1, 2.5);
    assert!(outs.len() >= 4, "{outs:?}");
    for &(ti, up) in &ins {
        let o = outs.iter().find(|o| o.0 > ti).unwrap();
        assert!(
            o.1 == up && o.0 - ti < 11.0 * TCY,
            "in {ti} {up} -> out {o:?}"
        );
    }
}

#[test]
fn adc_compares_a_ramp_with_half_scale() {
    // 12F675: AN0 is converted repeatedly; GP2 = ADRESH >= 0x80 (left justified).
    let fw = hex(
        "PIC12F675",
        0x31D4,
        "        org 0
        banksel ANSEL
        movlw b'00010001'
        movwf ANSEL
        bcf TRISIO, 2
        banksel ADCON0
        movlw 0x07
        movwf CMCON
        movlw b'00000001'
        movwf ADCON0
loop:   bsf ADCON0, GO
wait:   btfsc ADCON0, GO
        goto wait
        btfss ADRESH, 7
        goto low
        bsf GPIO, 2
        goto loop
low:    bcf GPIO, 2
        goto loop",
    );
    let ramp = Waveform::Pwl {
        points: vec![(0.0, 0.0), (2e-3, 5.0)],
    };
    let el = vec![
        chip("PIC12F675", fw, &[("GP0", "an"), ("GP2", "out")]),
        source("V1", "an", ramp),
        r("RL", "out", "0", 10e3),
    ];
    let w = run(el, 2e-3, 1e-6, &["an", "out"]);
    let up = crossings(&w, 1, 2.5);
    assert_eq!(up.len(), 1, "{up:?}");
    // Half scale = 512/1023 * 5 V = 2.502 V, reached at 1.0 ms; a conversion
    // loop pass takes about 30 µs.
    assert!((up[0].0 - 1.0e-3).abs() < 40e-6, "switched at {}", up[0].0);
}

#[test]
fn usart_bytes_reach_the_console_and_come_back() {
    // Echo: every received byte is sent back incremented.
    let fw = hex(
        "PIC16F877A",
        0x3F39,
        "        org 0
        banksel SPBRG
        movlw 25
        movwf SPBRG
        movlw b'00100100'
        movwf TXSTA
        banksel RCSTA
        movlw b'10010000'
        movwf RCSTA
wait:   btfss PIR1, RCIF
        goto wait
        movf RCREG, w
        addlw 1
        movwf TXREG
        goto wait",
    );
    let el = vec![
        chip("PIC16F877A", fw, &[("RC6", "tx")]),
        r("RL", "tx", "0", 100e3),
    ];
    let mut m = mixed(el, 5e-3, 1e-6);
    m.advance(0.2e-3, usize::MAX, &[], |_, _, _| true).unwrap();
    assert!(m.serial_input("U1", b"AB"));
    let mut got = Vec::new();
    m.advance(5e-3, usize::MAX, &[], |_, _, _| true).unwrap();
    for (_, b) in m.serial_output() {
        got.extend(b);
    }
    assert_eq!(got, b"BC");
}
