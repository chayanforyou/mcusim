//! Serial transmitter: bytes written while running come out as UART frames
//! with sharp bit edges, queued one after another. Expected levels follow
//! from the frame definition (start bit, LSB first, stop bit).

use engine_core::analysis::transient::{TranParams, Transient};
use engine_core::devices::serial::Parity;
use engine_core::{Circuit, ElementSpec, Netlist};

fn line(baud: f64) -> Circuit {
    Circuit::compile(&Netlist {
        elements: vec![
            ElementSpec::SerialTx {
                id: "TX".into(),
                pos: "o".into(),
                neg: "0".into(),
                baud,
                bits: 8,
                parity: Parity::None,
                stop: 1,
                invert: false,
                high: 5.0,
            },
            ElementSpec::Resistor {
                id: "R".into(),
                a: "o".into(),
                b: "0".into(),
                ohms: 1e3,
            },
        ],
    })
    .unwrap()
}

fn run(c: &Circuit, tr: &mut Transient, until: f64) -> Vec<(f64, f64)> {
    let o = c.node_names.iter().position(|n| n == "o").unwrap();
    let mut out = Vec::new();
    tr.advance(c, until, usize::MAX, &[], |t, x, _| {
        out.push((t, x[o]));
        true
    })
    .unwrap();
    out
}

#[test]
fn typed_bytes_become_frames() {
    let baud = 9600.0;
    let tb = 1.0 / baud;
    let c = line(baud);
    let (slot, _) = c.inputs_of("TX").unwrap();
    // A step much longer than a bit: only the breakpoints resolve the frame.
    let p = TranParams {
        tstop: f64::INFINITY,
        tstep: 1e-3,
        max_step: Some(1e-3),
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut tr = Transient::new(&c, &p).unwrap();
    let idle = run(&c, &mut tr, 2e-3);
    assert!(idle.iter().all(|p| (p.1 - 5.0).abs() < 1e-9), "idles high");
    let t0 = tr.time();
    tr.set_device_input(&c, slot, f64::from(b'U'));
    tr.set_device_input(&c, slot, f64::from(b'~'));
    let pts = run(&c, &mut tr, t0 + 25.0 * tb);
    // Level at the middle of bit k of frame f, from the accepted points
    // (a step lies on every edge, so the last point before is on the same bit).
    let level = |f: u32, k: u32| {
        let t = t0 + (f64::from(f * 10 + k) + 0.5) * tb;
        let before = pts.iter().rev().find(|p| p.0 <= t).unwrap();
        before.1 > 2.5
    };
    let frame = |byte: u8| {
        let mut b = vec![false];
        b.extend((0..8).map(|k| byte >> k & 1 == 1));
        b.push(true);
        b
    };
    for (f, byte) in [(0, b'U'), (1, b'~')] {
        let got: Vec<bool> = (0..10).map(|k| level(f, k)).collect();
        assert_eq!(got, frame(byte), "frame {f}");
    }
}
