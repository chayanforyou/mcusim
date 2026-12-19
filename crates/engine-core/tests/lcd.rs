//! HD44780 LCD driven by a PIC16F628A in 4-bit mode (RB4–RB7 = D4–D7,
//! RB0 = RS, RB1 = E, RW tied low), and a busy-flag read in 8-bit mode.

use engine_core::analysis::transient::TranParams;
use engine_core::digital::{Mixed, TextScreen};
use engine_core::{ElementSpec, Netlist};

fn hex(device: &str, src: &str) -> String {
    let dev = pic::Device::new(pic::by_name(device).unwrap());
    pic::asm::to_hex(&pic::asm::assemble(&dev, src).unwrap())
}

const PROGRAM: &str = include_str!("firmware/pic/lcd628.asm");

fn screen_after(tstop: f64) -> TextScreen {
    let names = pic::Device::new(pic::by_name("PIC16F628A").unwrap()).pin_names();
    let net = |p: &str| match p {
        "RB0" => "rs",
        "RB1" => "e",
        "RB4" => "d4",
        "RB5" => "d5",
        "RB6" => "d6",
        "RB7" => "d7",
        _ => "",
    };
    let elements = vec![
        ElementSpec::Logic {
            id: "U1".into(),
            chip: "PIC16F628A".into(),
            pins: names.iter().map(|n| net(n).to_owned()).collect(),
            model: Default::default(),
            firmware: Some(hex("PIC16F628A", PROGRAM)),
            power: Default::default(),
            tolerant: None,
        },
        ElementSpec::Logic {
            id: "LCD1".into(),
            chip: "HD44780".into(),
            pins: ["rs", "0", "e", "", "", "", "", "d4", "d5", "d6", "d7"]
                .map(String::from)
                .to_vec(),
            model: Default::default(),
            firmware: None,
            power: Default::default(),
            tolerant: None,
        },
    ];
    let p = TranParams {
        tstop,
        tstep: 10e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements }, &p).unwrap();
    let mut last = None;
    m.advance(tstop, usize::MAX, &[], |_, _, _| true).unwrap();
    for (id, s) in m.screens() {
        if id == "LCD1" {
            last = s.text();
        }
    }
    last.expect("the display reported its contents")
}

#[test]
fn four_bit_init_and_text() {
    let s = screen_after(60e-3);
    assert!(s.on);
    assert_eq!(&s.rows[0][..4], b"Hi  ");
    assert_eq!(s.rows[1][0], 0);
    assert_eq!(s.cgram[0], 0x1F);
    assert_eq!(s.cursor, None);
}
