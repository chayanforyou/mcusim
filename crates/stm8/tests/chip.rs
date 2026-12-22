//! Whole-chip tests: `firmware/chip.c` and `power.c`, built by
//! `firmware/build.sh` with SDCC.

use stm8::{parse_hex, Drive, PinEvent, Stm8};

fn chip(hex: &str) -> Stm8 {
    let mut c = Stm8::new(parse_hex(hex).unwrap(), 8e6);
    c.set_vdd(5.0);
    c
}

fn text(c: &Stm8) -> String {
    c.serial_log().iter().map(|&(_, b)| b as char).collect()
}

fn times(ev: &[PinEvent], pin: &str, drive: Drive) -> Vec<f64> {
    let k = Stm8::pin(pin).unwrap();
    ev.iter()
        .filter(|e| e.pin == k && e.drive == drive)
        .map(|e| e.time)
        .collect()
}

/// Period and high time of a pin from its last edges.
fn wave(ev: &[PinEvent], pin: &str) -> (f64, f64) {
    let up = times(ev, pin, Drive::High);
    let down = times(ev, pin, Drive::Low);
    let [.., a, b] = up[..] else {
        panic!("{pin}: {up:?}")
    };
    (b - a, down.iter().find(|&&t| t > a).unwrap() - a)
}

fn near(a: f64, b: f64, by: f64) {
    assert!((a - b).abs() <= by, "{a} is not {b}");
}

#[test]
fn peripherals() {
    let mut c = chip(include_str!("firmware/chip.hex"));
    let pin = |n| Stm8::pin(n).unwrap();
    c.set_analog(pin("PD2"), 1.25);
    // PC6 (MOSI) wired to PC7 (MISO), UART input idle.
    c.set_input(pin("PD6"), Some(true));
    let mut ev = vec![];
    for n in 1..=30_000 {
        c.run_until(f64::from(n) * 1e-6);
        let new = c.take_events();
        for e in &new {
            if e.pin == pin("PC6") {
                c.set_input(pin("PC7"), Some(e.drive == Drive::High));
            }
        }
        ev.extend(new);
    }
    assert_eq!(c.master_clock(), 16e6);
    let out = text(&c);
    let math = 123_456_789u32 / 1000 * 7 % 1013;
    assert!(
        out.starts_with(&format!("math {math}\nspi 165\nadc ")),
        "{out:?}"
    );
    let adc: i32 = out.lines().nth(2).unwrap()[4..].parse().unwrap();
    assert!((adc - 256).abs() <= 1, "{out:?}");
    assert!(out.ends_with("\neeprom 77 locked 0\n"), "{out:?}");

    let (period, high) = wave(&ev, "PD4");
    near(period, 1e-3, 1e-9);
    near(high, 250e-6, 1e-9);
    let (period, high) = wave(&ev, "PC3");
    near(period, 50e-6, 1e-9);
    near(high, 37.5e-6, 1e-9);
    // Six toggles of PA3 by the 1 ms tick, the EEPROM write among them: the
    // core stands still for 3 ms then, and the tick waits.
    let up = times(&ev, "PA3", Drive::High);
    let down = times(&ev, "PA3", Drive::Low);
    assert_eq!((up.len(), down.len()), (3, 1 + 3), "{up:?} {down:?}");
    // The prescaler counts from the first update on, which so comes after
    // 125 cycles; the next one is 1 ms later.
    assert!(up[0] < 100e-6, "{up:?}");
    near(down[1] - up[0], 1e-3, 2e-6);

    // A rising edge on PC4; its handler lets the tick interrupt it.
    c.set_input(pin("PC4"), Some(true));
    c.run_until(0.035);
    c.send_serial(b"stm8");
    c.run_until(0.04);
    assert!(text(&c).ends_with("edge 1\nSTM\u{18}"), "{:?}", text(&c));
}

#[test]
fn low_power_and_resets() {
    let mut c = chip(include_str!("firmware/power.hex"));
    let pd3 = Stm8::pin("PD3").unwrap();
    c.set_input(pd3, Some(true));
    c.run_until(0.015);
    assert_eq!(text(&c), "A0");
    c.run_until(0.02);
    // 16 ms after the halt, which came after about 0.3 ms.
    assert_eq!(text(&c), "A0w");
    let woke = c.serial_log()[2].0;
    near(woke, 16.3e-3, 0.4e-3);
    // Halted for good until PD3 falls.
    c.run_until(0.5);
    assert_eq!(text(&c), "A0w");
    near(c.time(), 0.5, 1e-9);
    c.take_events();
    c.set_input(pd3, Some(false));
    c.run_until(0.515);
    assert_eq!(text(&c), "A0wp");
    let (period, high) = wave(&c.take_events(), "PD4");
    near(period, 500e-6, 1e-6);
    near(high, 250e-6, 1e-6);
    // The independent watchdog: 2 · 4 · 256 / 128 kHz = 16 ms. Then the
    // window watchdog after 10 · 12288 / 16 MHz = 7.7 ms, then the illegal
    // code.
    c.run_until(0.55);
    let log = c.serial_log();
    assert_eq!(text(&c), "A0wpB2C1D4");
    near(log[4].0 - log[3].0, 16.05e-3, 0.3e-3);
    near(log[6].0 - log[4].0, 7.7e-3, 0.3e-3);
    // The program ends on the 8 MHz crystal, TIM2 at 1/64 of it.
    assert_eq!(c.master_clock(), 8e6);
    let (period, _) = wave(&c.take_events(), "PD4");
    near(period, 8e-6, 1e-9);
}

/// A chip whose program is `code`, with option byte 2 (AFR bits) `afr`.
fn small(code: &[u8], afr: u8) -> Stm8 {
    let record = |at: u16, data: &[u8]| {
        let [h, l] = at.to_be_bytes();
        let mut r = vec![data.len() as u8, h, l, 0];
        r.extend(data);
        let sum = r.iter().fold(0u8, |s, b| s.wrapping_add(*b));
        r.push(sum.wrapping_neg());
        let hex: String = r.iter().map(|b| format!("{b:02X}")).collect();
        format!(":{hex}\n")
    };
    let mut hex = record(0x4803, &[afr, !afr]);
    for (k, part) in code.chunks(16).enumerate() {
        hex += &record(0x8000 + 16 * k as u16, part);
    }
    chip(&(hex + ":00000001FF\n"))
}

/// MOV a,#v for each pair, then `rest`.
fn moves(pairs: &[(u16, u8)], rest: &[u8]) -> Vec<u8> {
    let mut code = vec![];
    for &(a, v) in pairs {
        let [h, l] = a.to_be_bytes();
        code.extend([0x35, v, h, l]);
    }
    code.extend(rest);
    code
}
const STOP: [u8; 2] = [0x20, 0xfe];

/// With AFR0 PC5 to PC7 carry timer channels, and the SPI has no pins there
/// (DS7147 §5.3).
#[test]
fn a_remap_takes_the_default_function_away() {
    // PC5 a Low push-pull output; the SPI a master whose clock idles High.
    let code = moves(
        &[(0x500c, 0x20), (0x500d, 0x20), (0x5201, 3), (0x5200, 0x46)],
        &STOP,
    );
    let pc5 = Stm8::pin("PC5").unwrap();
    for (afr, drive) in [(0, Drive::High), (1, Drive::Low)] {
        let mut c = small(&code, afr);
        c.run_until(1e-3);
        assert_eq!(c.drives()[pc5], drive, "AFR {afr}");
    }
}

/// CLK_PCKENR1 stops the timers' clock and lets them go on from there.
#[test]
fn a_timer_without_clock_stands_still() {
    let mut rest = vec![0x9d; 200];
    // Clock on, LD A,TIM2_CNTRL, LD $10,A; 100 NOPs, the same to $11.
    rest.extend(moves(&[(0x50c7, 0xff)], &[0xc6, 0x53, 0x0d, 0xb7, 0x10]));
    rest.extend([0x9d; 100]);
    rest.extend([0xc6, 0x53, 0x0d, 0xb7, 0x11]);
    rest.extend(STOP);
    // The counter starts, and its clock is switched off at once.
    let mut c = small(&moves(&[(0x5300, 1), (0x50c7, 0)], &rest), 0);
    c.run_until(1e-3);
    let (first, second) = (c.ram(0x10), c.ram(0x11));
    assert!(first <= 3, "{first}");
    assert!((101..=104).contains(&(second - first)), "{first} {second}");
}
