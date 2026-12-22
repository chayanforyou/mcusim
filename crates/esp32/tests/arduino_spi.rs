//! A real Arduino-ESP32 sketch (`tests/firmware/arduino/spi`, built by
//! `arduino/build.sh spi`; skipped when missing) drives the SPI library on
//! VSPI (SPI3: SCK GPIO18, MISO GPIO19, MOSI GPIO23, manual CS on GPIO5)
//! and on HSPI (SPI2: SCK GPIO14, MISO GPIO12, MOSI GPIO13), each MISO
//! looped back from its MOSI, so every transfer reads what it sent.

use esp32::{Drive, Esp32, Image, PinEvent};

const CS: usize = 5;
const SCK: usize = 18;
const MISO: usize = 19;
const MOSI: usize = 23;
const HSCK: usize = 14;
const HMISO: usize = 12;
const HMOSI: usize = 13;

fn high(d: Drive) -> bool {
    matches!(d, Drive::High | Drive::PullUp)
}

/// Bits on MOSI at the rising edges of SCK, with the SCK level before them.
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

    /// Median SCK frequency (Hz).
    fn hz(&self) -> f64 {
        let mut p: Vec<f64> = self.rises.windows(2).map(|w| w[1] - w[0]).collect();
        p.sort_by(f64::total_cmp);
        1.0 / p[p.len() / 2]
    }
}

/// The frames on `sck` / `mosi`: one per low `cs` window, or one for all
/// the events without a chip select.
fn frames(events: &[PinEvent], sck_pin: usize, mosi_pin: usize, cs: Option<usize>) -> Vec<Frame> {
    let (mut sck, mut mosi) = (false, false);
    let mut out: Vec<Frame> = Vec::new();
    let mut open = cs.is_none();
    if open {
        out.push(Frame::default());
    }
    for e in events {
        if Some(e.pin) == cs {
            open = !high(e.drive);
            if open {
                out.push(Frame {
                    idle_high: sck,
                    ..Frame::default()
                });
            }
        } else if e.pin == mosi_pin {
            mosi = high(e.drive);
        } else if e.pin == sck_pin {
            let rise = high(e.drive) && !sck;
            sck = high(e.drive);
            if rise && open {
                let f = out.last_mut().unwrap();
                f.bits.push(mosi);
                f.rises.push(e.time);
            }
        }
    }
    // pinMode(CS, OUTPUT) drives it low briefly before digitalWrite(HIGH).
    out.retain(|f| !f.bits.is_empty());
    out
}

#[test]
fn arduino_spi_on_vspi_and_hspi() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/arduino-esp32/spi.ino.merged.bin"
    );
    let Ok(data) = std::fs::read(path) else {
        eprintln!("skipped: run tests/firmware/arduino/build.sh spi first");
        return;
    };
    let mut chip = Esp32::new(&Image::parse(&data).unwrap()).unwrap();
    chip.set_input(3, Some(true));
    let text = |c: &Esp32| -> String { c.serial_log().iter().map(|e| char::from(e.1)).collect() };
    let mut events = Vec::new();
    let mut fine = false;
    while !text(&chip).contains("hspi") && chip.time() < 1.0 {
        // 0.1 µs slices from the first CS change, so the loopback keeps up.
        chip.run_until(chip.time() + if fine { 1e-7 } else { 2e-5 });
        assert_eq!(chip.halted(), None);
        let ev = chip.take_events();
        fine |= ev.iter().any(|e| e.pin == CS);
        events.extend(ev);
        for (miso, mosi) in [(MISO, MOSI), (HMISO, HMOSI)] {
            chip.set_input(miso, Some(chip.drives()[mosi] == Drive::High));
        }
    }
    chip.run_until(chip.time() + 1e-3);
    let out = text(&chip);
    assert!(
        out.contains("mode0 a5 1234 deadbeef 0102030405\nmode3 2c beef\nhspi 5a\n"),
        "{out:?}"
    );

    let f = frames(&events, SCK, MOSI, Some(CS));
    assert_eq!(f.len(), 2, "{f:?}");
    // Mode 0 (SCK idle low), MSB first, 1 MHz: transfer, transfer16,
    // transfer32, transfer(buf), writeBytes.
    assert!(!f[0].idle_high);
    assert_eq!(
        f[0].bytes(true),
        [0xa5, 0x12, 0x34, 0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4, 5, 0x11, 0x22, 0x33]
    );
    // Mode 3 (SCK idle high), LSB first, 500 kHz: 0x2C, then 0xBEEF low
    // byte first.
    assert!(f[1].idle_high);
    assert_eq!(f[1].bytes(false), [0x2c, 0xef, 0xbe]);
    // HSPI on its own pins, 2 MHz; nothing of it on VSPI's.
    let h = frames(&events, HSCK, HMOSI, None);
    assert_eq!(h.len(), 1);
    assert_eq!(h[0].bytes(true), [0x5a]);
    let (f0, f1, f2) = (f[0].hz(), f[1].hz(), h[0].hz());
    eprintln!("SCK {f0:.0} Hz, {f1:.0} Hz, HSPI {f2:.0} Hz");
    assert!((f0 - 1e6).abs() < 1e3, "{f0}");
    assert!((f1 - 5e5).abs() < 5e2, "{f1}");
    assert!((f2 - 2e6).abs() < 2e3, "{f2}");
    // VSPI's SCK rose only for those 18 bytes and when mode 3 set its idle
    // level high; it is back low (mode 0) after HSPI's transaction too.
    let vspi = frames(&events, SCK, MOSI, None);
    assert_eq!(vspi[0].bits.len(), 8 * 18 + 1);
    assert_eq!(chip.drives()[HSCK], Drive::Low);
}
