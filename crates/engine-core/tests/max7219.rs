//! MAX7219 driven by the pattern generator as its SPI master (D0 = DIN, D1 = CS, D2 = CLK).

use engine_core::analysis::transient::TranParams;
use engine_core::digital::{Mixed, Screen};
use engine_core::netlist::PowerPins;
use engine_core::{ElementSpec, Netlist, Source, Waveform};

/** Pattern words sending one 16-bit word per chip in each frame. */
fn words(frames: &[&[u16]]) -> Vec<u8> {
    let mut out = vec![0b010];
    for frame in frames {
        out.push(0);
        for w in *frame {
            for b in (0..16).rev() {
                let bit = (w >> b & 1) as u8;
                out.extend([bit, bit | 0b100]);
            }
        }
        out.extend([0, 0b010]);
    }
    out
}

fn shown(layout: f64, modules: f64, frames: &[&[u16]]) -> Screen {
    let w = words(frames);
    let tstop = (w.len() + 2) as f64 / 1e5;
    screens_at(layout, modules, frames, None, &[tstop])
        .pop()
        .unwrap()
}

/// The screen at each of `times`, with VCC (and GND) on `supply` if given.
fn screens_at(
    layout: f64,
    modules: f64,
    frames: &[&[u16]],
    supply: Option<Source>,
    times: &[f64],
) -> Vec<Screen> {
    let w = words(frames);
    let text: String = w.iter().map(|b| format!("{b:02X} ")).collect();
    let model = |kv: &[(&str, f64)]| kv.iter().map(|(k, v)| ((*k).to_owned(), *v)).collect();
    let mut elements = vec![
        ElementSpec::Logic {
            id: "PG1".into(),
            chip: "pattern".into(),
            pins: ["din", "cs", "clk", "", "", "", "", "", ""]
                .map(String::from)
                .to_vec(),
            model: model(&[("RATE", 1e5), ("LOOP", 0.0)]),
            firmware: Some(text),
            power: Default::default(),
            tolerant: None,
        },
        ElementSpec::Logic {
            id: "DS1".into(),
            chip: "max7219".into(),
            pins: ["din", "cs", "clk", ""].map(String::from).to_vec(),
            model: model(&[("MODULES", modules), ("LAYOUT", layout)]),
            firmware: None,
            power: match supply {
                Some(_) => PowerPins {
                    vdd: Some("vdd".into()),
                    vss: Some("0".into()),
                    ..Default::default()
                },
                None => Default::default(),
            },
            tolerant: None,
        },
    ];
    if let Some(volts) = supply {
        elements.push(ElementSpec::VoltageSource {
            id: "VDD".into(),
            pos: "vdd".into(),
            neg: "0".into(),
            volts,
        });
    }
    let p = TranParams {
        tstop: times[times.len() - 1],
        tstep: 2e-6,
        max_step: None,
        method: Default::default(),
        tolerances: Default::default(),
        start: Default::default(),
    };
    let mut m = Mixed::new(&Netlist { elements }, &p).unwrap();
    let mut last = None;
    times
        .iter()
        .map(|&t| {
            m.advance(t, usize::MAX, &[], |_, _, _| true).unwrap();
            if let Some((_, s)) = m.screens().into_iter().find(|(id, _)| id == "DS1") {
                last = Some(s);
            }
            last.clone().expect("a screen")
        })
        .collect()
}

/// Normal operation, full scan, row 0 = 0x3C.
const PICTURE: [&[u16]; 3] = [&[0x0C01], &[0x0B07], &[0x013C]];

fn row0(s: &Screen) -> (bool, u8) {
    let Screen::Dots(d) = s else { panic!("dots") };
    (d.on, d.pixels[0])
}

#[test]
fn runs_from_its_supply_pins() {
    let end = (words(&PICTURE).len() + 2) as f64 / 1e5;
    let at = |v: f64| {
        screens_at(0.0, 1.0, &PICTURE, Some(Source::Dc(v)), &[end])
            .pop()
            .unwrap()
    };
    assert_eq!(row0(&at(5.0)), (true, 0x3C));
    // Unpowered (0 V) and below the 4.0 V minimum: blank.
    assert_eq!(row0(&at(0.0)), (false, 0));
    assert_eq!(row0(&at(3.5)), (false, 0));
}

#[test]
fn a_brown_out_resets_the_registers_until_written_again() {
    // The picture twice with a no-op word between; VCC dips to 3 V during the no-op.
    let noop: &[u16] = &[0x0000];
    let frames: Vec<&[u16]> = PICTURE
        .iter()
        .copied()
        .chain([noop])
        .chain(PICTURE.iter().copied())
        .collect();
    let half = (words(&PICTURE).len() + 1) as f64 / 1e5;
    let end = (words(&frames).len() + 2) as f64 / 1e5;
    let dip = Source::Wave(Waveform::Pulse {
        v1: 5.0,
        v2: 3.0,
        delay: half + 5e-6,
        rise: 1e-7,
        fall: 1e-7,
        width: 10e-6,
        period: 1.0,
    });
    let s = screens_at(
        0.0,
        1.0,
        &frames,
        Some(dip),
        &[half, half + 10e-6, half + 30e-6, end],
    );
    assert_eq!(row0(&s[0]), (true, 0x3C), "powered");
    assert_eq!(row0(&s[1]), (false, 0), "browned out");
    assert_eq!(row0(&s[2]), (false, 0), "back, registers at power-up");
    assert_eq!(row0(&s[3]), (true, 0x3C), "written again");
}

#[test]
fn matrix_rows_from_a_spi_stream() {
    let Screen::Dots(s) = shown(
        0.0,
        2.0,
        &[&[0x0C01, 0x0C01], &[0x0B07, 0x0B07], &[0x0181, 0x013C]],
    ) else {
        panic!("dots")
    };
    assert_eq!(&s.pixels[..2], &[0x3C, 0x81]);
}
