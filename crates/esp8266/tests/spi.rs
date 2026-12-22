//! Arduino's SPI library on HSPI (SCK GPIO14, MISO GPIO12, MOSI GPIO13,
//! manual CS on GPIO15) with MISO looped back from MOSI. Runs the sketch
//! `tests/firmware/arduino/spi` (skipped when not built).

mod common;

use common::{sketch, text};
use esp8266::{Drive, PinEvent};

const MISO: usize = 12;
const MOSI: usize = 13;
const SCK: usize = 14;
const CS: usize = 15;

/// One chip-select window: the SCK level before it, the bits on MOSI at
/// each rising SCK edge and the rising-edge times.
#[derive(Debug, Default)]
struct Frame {
    idle_high: bool,
    bits: Vec<bool>,
    rises: Vec<f64>,
}

impl Frame {
    /// Bytes, first bit as the MSB (`msb`) or the LSB.
    fn bytes(&self, msb: bool) -> Vec<u8> {
        self.bits
            .chunks(8)
            .map(|c| {
                c.iter().enumerate().fold(0, |b, (k, &x)| {
                    b | u8::from(x) << if msb { 7 - k } else { k }
                })
            })
            .collect()
    }

    /// Median SCK frequency (Hz) within bytes.
    fn hz(&self) -> f64 {
        let mut p: Vec<f64> = self.rises.windows(2).map(|w| w[1] - w[0]).collect();
        p.sort_by(f64::total_cmp);
        1.0 / p[p.len() / 2]
    }
}

fn frames(events: &[PinEvent]) -> Vec<Frame> {
    let high = |d: Drive| matches!(d, Drive::High | Drive::PullUp);
    let (mut sck, mut mosi) = (false, false);
    let mut out: Vec<Frame> = Vec::new();
    let mut open = false;
    for e in events {
        match e.pin {
            CS if !high(e.drive) => {
                out.push(Frame {
                    idle_high: sck,
                    ..Frame::default()
                });
                open = true;
            }
            CS => open = false,
            MOSI => mosi = high(e.drive),
            SCK => {
                let rise = high(e.drive) && !sck;
                sck = high(e.drive);
                if rise && open {
                    let f = out.last_mut().unwrap();
                    f.bits.push(mosi);
                    f.rises.push(e.time);
                }
            }
            _ => {}
        }
    }
    // pinMode(CS, OUTPUT) drives it low briefly before digitalWrite(HIGH).
    out.retain(|f| !f.bits.is_empty());
    out
}

#[test]
fn arduino_spi_transfers_in_modes_0_and_3() {
    let Some(mut chip) = sketch("spi") else {
        return;
    };
    let mut events = Vec::new();
    let mut fine = false;
    while !text(&chip).contains("mode3") && chip.time() < 1.0 {
        // 0.1 µs slices from the first CS change, so the loopback keeps up.
        chip.run_until(chip.time() + if fine { 1e-7 } else { 2e-5 });
        assert_eq!(chip.halted(), None);
        let ev = chip.take_events();
        fine |= ev.iter().any(|e| e.pin == CS);
        events.extend(ev);
        chip.set_input(MISO, Some(chip.drives()[MOSI] == Drive::High));
    }
    chip.run_until(chip.time() + 1e-3);
    let out = text(&chip);
    assert!(
        out.contains("mode0 a5 1234 0102030405\nmode3 2c beef\n"),
        "{out:?}"
    );
    let f = frames(&events);
    assert_eq!(f.len(), 2, "{f:?}");
    // Mode 0, MSB first, 1 MHz: transfer, transfer16, transfer(buf),
    // writeBytes.
    assert!(!f[0].idle_high);
    assert_eq!(
        f[0].bytes(true),
        [0xa5, 0x12, 0x34, 1, 2, 3, 4, 5, 0x11, 0x22, 0x33]
    );
    // Mode 3 (SCK idle high), LSB first, 500 kHz: 0x2C, then 0xBEEF low
    // byte first.
    assert!(f[1].idle_high);
    assert_eq!(f[1].bytes(false), [0x2c, 0xef, 0xbe]);
    let (f0, f1) = (f[0].hz(), f[1].hz());
    eprintln!("SCK {f0:.0} Hz, {f1:.0} Hz");
    assert!((f0 - 1e6).abs() < 1e4, "{f0}");
    assert!((f1 - 5e5).abs() < 5e3, "{f1}");
}
