//! Whole-chip tests: `tests/firmware/chip.c` (built by `build.sh` for the
//! STM32F103 and the STM32F401) drives the clock tree, SysTick, GPIO, USART,
//! a PWM timer, the ADC, SPI and EXTI through their registers.

use stm32::{by_name, Drive, Image, PinEvent, Stm32};

fn chip(name: &str, part: &str) -> Stm32 {
    let dir = format!("{}/tests/firmware", env!("CARGO_MANIFEST_DIR"));
    let elf = std::fs::read(format!("{dir}/{name}.elf")).unwrap();
    let image = Image::parse(&elf, 0x0800_0000).unwrap();
    let v = by_name(part).unwrap();
    Stm32::new(v, &image, v.hse).unwrap()
}

fn pin(s: &Stm32, name: &str) -> usize {
    s.pin_names().iter().position(|n| n == name).unwrap()
}

fn text(s: &Stm32) -> String {
    s.serial_log().iter().map(|&(_, b)| b as char).collect()
}

/// Rising-edge times of a push-pull pin.
fn rises(ev: &[PinEvent], k: usize) -> Vec<f64> {
    ev.iter()
        .filter(|e| e.pin == k && e.drive == Drive::High)
        .map(|e| e.t)
        .collect()
}

fn falls(ev: &[PinEvent], k: usize) -> Vec<f64> {
    ev.iter()
        .filter(|e| e.pin == k && e.drive == Drive::Low)
        .map(|e| e.t)
        .collect()
}

fn whole_chip(name: &str, part: &str, hclk: f64) {
    let mut s = chip(name, part);
    let (pa1, pa6, pb0, pa0, pc13) = (
        pin(&s, "PA1"),
        pin(&s, "PA6"),
        pin(&s, "PB0"),
        pin(&s, "PA0"),
        pin(&s, "PC13"),
    );
    s.set_analog(pa1, 1.0);
    s.set_input(pa6, Some(true));
    s.run_until(0.012);
    assert_eq!(s.halted(), None);
    assert_eq!(s.hclk(), hclk);
    let out = text(&s);
    let code = 1.0 / 3.3 * 4096.0;
    let adc: f64 = out
        .lines()
        .find_map(|l| l.strip_prefix("adc "))
        .unwrap_or_else(|| panic!("no ADC line in {out:?}"))
        .parse()
        .unwrap();
    assert!((adc - code).abs() <= 2.0, "adc {adc}, expected {code}");
    assert!(
        out.starts_with(&format!("boot {}\nspi ff\nadc ", hclk as u32)),
        "{out:?}"
    );

    let ev = s.take_events();
    // PWM on PA0: 1 kHz, 25 %.
    let up = rises(&ev, pa0);
    let down = falls(&ev, pa0);
    assert!(up.len() >= 8, "PWM edges {up:?}");
    // The first edge comes when CCER enables the output, a few cycles
    // before CEN starts the counter (as on the chip).
    for w in up[1..].windows(2) {
        assert!(
            (w[1] - w[0] - 1e-3).abs() < 1e-8,
            "period {} in {up:?}",
            w[1] - w[0]
        );
    }
    let d = down.iter().find(|&&t| t > up[2]).unwrap();
    assert!((d - up[2] - 250e-6).abs() < 1e-8, "high time {}", d - up[2]);
    // PC13 toggles on the first six SysTick ticks (1 ms apart).
    let t13: Vec<f64> = ev.iter().filter(|e| e.pin == pc13).map(|e| e.t).collect();
    // Output mode (low), BSRR (high), then six toggles.
    assert_eq!(t13.len(), 8, "PC13 {t13:?}");
    for w in t13[2..].windows(2) {
        assert!((w[1] - w[0] - 1e-3).abs() < 1e-7, "tick {}", w[1] - w[0]);
    }

    // EXTI0 on PB0 rising edge.
    s.set_input(pb0, Some(true));
    s.run_until(0.013);
    s.set_input(pb0, Some(false));
    s.run_until(0.014);
    s.set_input(pb0, Some(true));
    s.run_until(0.016);
    // USART receive interrupt echoes in upper case.
    s.send_serial(b"hi!");
    s.run_until(0.02);
    let out = text(&s);
    assert!(out.ends_with("exti 1\nexti 2\nHI!"), "{out:?}");
    assert_eq!(s.halted(), None);
}

#[test]
fn stm32f103_blue_pill() {
    whole_chip("chip-f103", "STM32F103C8", 72e6);
}

#[test]
fn stm32f401_black_pill() {
    whole_chip("chip-f401", "STM32F401CC", 84e6);
}
