//! The chip test program (tests/firmware/chip.c, built by build.sh) run
//! from its esptool app image and from its ELF file.

mod common;

use esp32::{Drive, Esp32, Image};

fn chip(file: &str) -> Esp32 {
    let path = format!("{}/tests/firmware/{file}", env!("CARGO_MANIFEST_DIR"));
    let data = std::fs::read(&path).expect("built by tests/firmware/build.sh");
    Esp32::new(&Image::parse(&data).unwrap()).unwrap()
}

fn text(c: &Esp32) -> String {
    String::from_utf8_lossy(&c.serial_log().iter().map(|e| e.1).collect::<Vec<_>>()).into()
}

/// Times (s) pin `pin` went to `drive`.
fn times(events: &[esp32::PinEvent], pin: usize, drive: Drive) -> Vec<f64> {
    events
        .iter()
        .filter(|e| e.pin == pin && e.drive == drive)
        .map(|e| e.time)
        .collect()
}

const BOOT: &str =
    "hello esp32 80 MHz\n240 MHz, delay 240\nfrom flash 42\ndiv -123456789\ntimer 4\ni2c ack_err 1\nspi3 00563412 done 1\nledc 256 raw 101\nadc 1065 1884\nUready\n";

#[test]
fn runs_the_app_image() {
    let mut c = chip("chip.bin");
    let mut events = Vec::new();
    // Stop at each ADC sample and give the pins' voltages then: GPIO34 at
    // 1.0 V, GPIO25 at what DAC1 drives (unloaded, VDD 3.3 V).
    c.stop_on_sample = true;
    let mut stops = Vec::new();
    loop {
        c.run_until(0.02);
        events.extend(c.take_events());
        if !c.take_sample_stop() {
            break;
        }
        stops.push(c.time());
        c.set_analog(34, 1.0);
        if let Drive::Analog(n) = c.drives()[25] {
            c.set_analog(25, 3.3 * f64::from(n) / 65536.0);
        }
    }
    assert_eq!(stops.len(), 2, "{stops:?}");
    assert_eq!(c.halted(), None);
    assert_eq!(text(&c), BOOT);
    assert_eq!(c.cpu_hz(), 240e6);

    // GPIO2: three 500 us pulses, 1 ms apart.
    let up = times(&events, 2, Drive::High);
    // (Enabling the output drives it low first.)
    let down: Vec<f64> = times(&events, 2, Drive::Low)
        .into_iter()
        .filter(|&t| t > up[0])
        .collect();
    assert_eq!(up.len(), 3, "{events:?}");
    for k in 0..3 {
        assert!((down[k] - up[k] - 500e-6).abs() < 2e-6, "{up:?} {down:?}");
    }
    assert!((up[2] - up[1] - 1e-3).abs() < 3e-6);
    // GPIO4 toggled by the timer interrupt every 500 us.
    let mut t4 = times(&events, 4, Drive::High);
    let first = t4[0];
    t4.extend(
        times(&events, 4, Drive::Low)
            .into_iter()
            .filter(|&t| t > first),
    );
    t4.sort_by(f64::total_cmp);
    assert_eq!(t4.len(), 4, "{t4:?}");
    for w in t4.windows(2) {
        assert!((w[1] - w[0] - 500e-6).abs() < 1e-6, "{t4:?}");
    }
    // I2C0 (SCL GPIO19, SDA GPIO18): the address 0x3c to write without an
    // ACK, so the data byte is skipped, then STOP releases both lines.
    assert_eq!(common::transfers(&events, 19, 18), [[(0x78, false)]]);
    for pin in [18, 19] {
        let last = events.iter().rev().find(|e| e.pin == pin).unwrap();
        assert_eq!(last.drive, Drive::PullUp);
    }
    // SPI3: CS0 (GPIO33) low around 32 SCK (GPIO25) cycles at 2 MHz in
    // mode 0; MOSI (GPIO26) at the rising edges: 0x9F, then W0's bytes.
    let cs = times(&events, 33, Drive::Low);
    // (Routing CS0 to the pin drives it high first.)
    let cs_up: Vec<f64> = times(&events, 33, Drive::High)
        .into_iter()
        .filter(|&t| t > cs[0])
        .collect();
    assert_eq!((cs.len(), cs_up.len()), (1, 1), "{cs:?} {cs_up:?}");
    let (mut mosi, mut sck) = (false, false);
    let (mut bits, mut rises) = (Vec::new(), Vec::new());
    for e in events
        .iter()
        .filter(|e| e.time >= cs[0] && e.time <= cs_up[0])
    {
        match e.pin {
            26 => mosi = e.drive == Drive::High,
            25 => {
                if e.drive == Drive::High && !sck {
                    bits.push(mosi);
                    rises.push(e.time);
                }
                sck = e.drive == Drive::High;
            }
            _ => {}
        }
    }
    let bytes: Vec<u8> = bits
        .chunks(8)
        .map(|c| c.iter().fold(0, |b, &x| b << 1 | u8::from(x)))
        .collect();
    assert_eq!(bytes, [0x9f, 0x12, 0x34, 0x56]);
    for w in rises.windows(2) {
        assert!((w[1] - w[0] - 0.5e-6).abs() < 1e-9, "{rises:?}");
    }
    assert!((cs_up[0] - cs[0] - 16e-6).abs() < 1e-8);
    assert!(!sck);

    // LEDC on GPIO27: 10 kHz, high for 256 of 1024 counts (25 µs).
    let up = times(&events, 27, Drive::High);
    let down = times(&events, 27, Drive::Low);
    assert!(up.len() > 50, "{up:?}");
    for w in up.windows(2) {
        assert!((w[1] - w[0] - 100e-6).abs() < 1e-9, "{up:?}");
    }
    for (u, d) in up.iter().zip(down.iter().filter(|&&d| d > up[0])) {
        assert!((d - u - 25e-6).abs() < 1e-9, "{u} {d}");
    }

    // DAC1 takes GPIO25 at 128 / 256 of VDD before the conversions; ADC1
    // reads 1.0 V and ADC2 1.65 V at 11 dB (the calibration's codes).
    let dac = times(&events, 25, Drive::Analog(128 << 8));
    assert_eq!(dac.len(), 1);
    assert!(
        dac[0] < stops[0] && stops[1] - stops[0] < 20e-6,
        "{dac:?} {stops:?}"
    );

    // UART1 ('U', 0x55) on GPIO17: start bit plus alternating bits.
    assert!(times(&events, 17, Drive::Low).len() >= 5);

    // Console input and the GPIO5 falling-edge interrupt.
    c.send_serial(b"x");
    c.run_until(0.025);
    c.set_input(5, Some(false));
    c.run_until(0.03);
    assert_eq!(c.halted(), None);
    assert_eq!(text(&c), format!("{BOOT}got x\nbutton\n"));
}

#[test]
fn runs_the_elf_file() {
    let mut c = chip("chip.elf");
    c.set_analog(34, 1.0);
    c.set_analog(25, 1.65);
    c.run_until(0.02);
    assert_eq!(c.halted(), None);
    assert_eq!(text(&c), BOOT);
}
