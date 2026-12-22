//! Whole-chip tests: `tests/firmware/chip.c` (built by `build.sh` for the
//! STM32F103, F401 and F446), `py32.c` (for the PY32F002A) and `ch32.c`
//! (`build-rv.sh`, for the CH32V003) drive the
//! clock tree, SysTick, GPIO, USART, a PWM timer, the ADC, SPI and EXTI
//! through their registers.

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
        .map(|e| e.time)
        .collect()
}

fn falls(ev: &[PinEvent], k: usize) -> Vec<f64> {
    ev.iter()
        .filter(|e| e.pin == k && e.drive == Drive::Low)
        .map(|e| e.time)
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
    let t13: Vec<f64> = ev
        .iter()
        .filter(|e| e.pin == pc13)
        .map(|e| e.time)
        .collect();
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

#[test]
fn stm32f446_nucleo() {
    whole_chip("chip-f446", "STM32F446RE", 180e6);
    let mut s = chip("chip-f446", "STM32F446RE");
    s.set_input(pin(&s, "PA6"), Some(true));
    s.run_until(0.012);
    let out = text(&s);
    // TIM6: 30 interrupts of 100 µs. USART3 sent its byte too.
    assert!(out.ends_with("tim6 3\n"), "{out:?}");
    assert!(out.contains('U'), "{out:?}");
    let ev = s.take_events();
    let (up, down) = (rises(&ev, pin(&s, "PC7")), falls(&ev, pin(&s, "PC7")));
    assert!((up[2] - up[1] - 10e-6).abs() < 1e-9, "TIM8 {:?}", &up[..3]);
    let d = down.iter().find(|&&t| t > up[1]).unwrap();
    assert!((d - up[1] - 4e-6).abs() < 1e-9, "high {}", d - up[1]);
    // 'U' on the pin of USART3: the start bit and four zeros, each after a one.
    assert_eq!(falls(&ev, pin(&s, "PC10")).len(), 5);
}

#[test]
fn py32f002a() {
    let mut s = chip("chip-py32", "PY32F002A");
    let (pa1, pa4, pa6, pb0, pb1) = (
        pin(&s, "PA1"),
        pin(&s, "PA4"),
        pin(&s, "PA6"),
        pin(&s, "PB0"),
        pin(&s, "PB1"),
    );
    s.set_analog(pa4, 1.0);
    s.set_input(pa6, Some(true));
    s.run_until(0.012);
    assert_eq!(s.halted(), None);
    assert_eq!(s.hclk(), 24e6);
    let out = text(&s);
    let code = 1.0 / 3.3 * 4096.0;
    let adc: f64 = out
        .lines()
        .find_map(|l| l.strip_prefix("adc "))
        .unwrap_or_else(|| panic!("no ADC line in {out:?}"))
        .parse()
        .unwrap();
    assert!((adc - code).abs() <= 2.0, "adc {adc}, expected {code}");
    assert!(out.starts_with("boot 24000000\nspi ff\nadc "), "{out:?}");

    let ev = s.take_events();
    // TIM1 CH4 PWM on PA1: 1 kHz, 25 %.
    let up = rises(&ev, pa1);
    let down = falls(&ev, pa1);
    assert!(up.len() >= 8, "PWM edges {up:?}");
    for w in up[1..].windows(2) {
        assert!((w[1] - w[0] - 1e-3).abs() < 1e-8, "period {}", w[1] - w[0]);
    }
    let d = down.iter().find(|&&t| t > up[2]).unwrap();
    assert!((d - up[2] - 250e-6).abs() < 1e-8, "high time {}", d - up[2]);
    // PB1: output (low), BSRR (high), then six SysTick toggles 1 ms apart.
    let t1: Vec<f64> = ev.iter().filter(|e| e.pin == pb1).map(|e| e.time).collect();
    assert_eq!(t1.len(), 8, "PB1 {t1:?}");
    for w in t1[2..].windows(2) {
        assert!((w[1] - w[0] - 1e-3).abs() < 1e-7, "tick {}", w[1] - w[0]);
    }

    s.set_input(pb0, Some(true));
    s.run_until(0.013);
    s.set_input(pb0, Some(false));
    s.run_until(0.014);
    s.set_input(pb0, Some(true));
    s.run_until(0.016);
    s.send_serial(b"hi!");
    s.run_until(0.02);
    let out = text(&s);
    assert!(out.ends_with("exti 1\nexti 2\nHI!"), "{out:?}");
    assert_eq!(s.halted(), None);
}

/// The same program on the three packages, whose pins differ.
#[test]
fn ch32v003() {
    let small = ("PD6/PA1", "PD4/PD5/PD1");
    for part in ["CH32V003F4P6", "CH32V003A4M6", "CH32V003J4M6"] {
        let mut s = chip("chip-ch32", part);
        s.set_vdd(5.0);
        let on = |s: &Stm32, name: &str| {
            let has = |n: &String| n.split('/').any(|p| p == name);
            s.pin_names().iter().position(has).unwrap()
        };
        if part.contains('J') {
            let names = s.pin_names();
            assert_eq!((names[0].as_str(), names[5].as_str()), small);
        }
        let (pa2, pc1, pc2, pc4) = (on(&s, "PA2"), on(&s, "PC1"), on(&s, "PC2"), on(&s, "PC4"));
        let (tx, rx) = (on(&s, "PD5"), on(&s, "PD6"));
        s.set_analog(pa2, 2.0);
        s.set_input(rx, Some(true));
        // MISO, where the package has it (without a pin it reads High).
        if let Some(k) = s.pin_names().iter().position(|n| n == "PC7") {
            s.set_input(k, Some(true));
        }
        s.run_until(0.02);
        assert_eq!(s.halted(), None, "{part}");
        assert_eq!(s.hclk(), 48e6);
        // 2 V and the 1.2 V reference of 5 V, in 1024 steps.
        let boot =
            "boot 48000000\nspi 255\nadc 409\nref 245\ntrap 11\nnest 2\nflash 17\ntim2 100\n";
        assert_eq!(text(&s), boot, "{part}");

        let ev = s.take_events();
        let (up, down) = (rises(&ev, pc4), falls(&ev, pc4));
        assert!(up.len() >= 15, "PWM edges {up:?}");
        for w in up[1..].windows(2) {
            assert!((w[1] - w[0] - 1e-3).abs() < 1e-8, "period {}", w[1] - w[0]);
        }
        let d = down.iter().find(|&&t| t > up[2]).unwrap();
        assert!((d - up[2] - 250e-6).abs() < 1e-8, "high time {}", d - up[2]);
        // PC1: output (low), BSHR (high), then six SysTick toggles.
        let t1: Vec<f64> = ev.iter().filter(|e| e.pin == pc1).map(|e| e.time).collect();
        assert_eq!(t1.len(), 8, "PC1 {t1:?}");
        for w in t1[2..].windows(2) {
            assert!((w[1] - w[0] - 1e-3).abs() < 1e-6, "tick {}", w[1] - w[0]);
        }
        // The serial line itself: a start bit of 1 / 115200 s, then "b".
        let f = falls(&ev, tx)[0];
        let next = rises(&ev, tx).into_iter().find(|&t| t > f).unwrap();
        assert!(
            (next - f - 2.0 / 115200.0).abs() < 2e-7,
            "{part}: {}",
            next - f
        );

        for (level, t) in [(true, 0.021), (false, 0.022), (true, 0.024)] {
            s.set_input(pc2, Some(level));
            s.run_until(t);
        }
        s.send_serial(b"hi");
        s.run_until(0.026);
        assert_eq!(text(&s), format!("{boot}exti 1\nexti 2\nHI"), "{part}");
        // A software reset starts it all over.
        s.send_serial(b"!");
        s.run_until(0.05);
        let out = text(&s);
        assert!(
            out.ends_with(boot) && out.matches("boot").count() == 2,
            "{out:?}"
        );
        assert_eq!(s.halted(), None);
    }
}
