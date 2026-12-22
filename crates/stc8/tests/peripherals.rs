//! The peripherals, run by programs compiled with SDCC
//! (`tests/firmware/*.c`, `build.sh`), against the Reference Manual.

use stc8::{parse_hex, Drive, PinEvent, Stc8};

const CLOCK: f64 = 24e6;
const P30: usize = 0;
const P31: usize = 1;
const P32: usize = 2;
const P33: usize = 3;
const P54: usize = 4;
const P55: usize = 5;

macro_rules! chip {
    ($name:literal) => {
        Stc8::new(
            parse_hex(include_str!(concat!("firmware/", $name, ".hex"))).unwrap(),
            CLOCK,
        )
        .unwrap()
    };
}

fn sent(c: &Stc8) -> Vec<u8> {
    c.serial_log().iter().map(|e| e.1).collect()
}

/// What `c` sends in `seconds`.
fn output(mut c: Stc8, seconds: f64) -> Vec<u8> {
    c.run_until(seconds);
    assert_eq!(c.halted(), None);
    sent(&c)
}

/// Times (s) of the edges of `pin` to `high` after `from`.
fn edges(events: &[PinEvent], pin: usize, high: bool, from: f64) -> Vec<f64> {
    events
        .iter()
        .filter(|e| e.pin == pin && e.time > from)
        .filter(|e| matches!(e.drive, Drive::High | Drive::PullUp) == high)
        .map(|e| e.time)
        .collect()
}

fn assert_near(a: f64, b: f64, tolerance: f64) {
    assert!((a - b).abs() <= tolerance, "{a} is not {b} ± {tolerance}");
}

/// Run chips together, their pins wired: a line is low if any chip pulls
/// it low, else high.
fn run_wired(chips: &mut [Stc8], wires: &[&[usize]], seconds: f64) {
    let steps = (seconds * CLOCK) as usize;
    for n in 0..steps {
        for wire in wires {
            let low = chips
                .iter()
                .zip(*wire)
                .any(|(c, &k)| c.drives()[k] == Drive::Low);
            for (c, &k) in chips.iter_mut().zip(*wire) {
                c.set_input(k, Some(!low));
            }
        }
        for c in chips.iter_mut() {
            c.run_until(n as f64 / CLOCK);
        }
    }
}

#[test]
fn pins_start_as_the_manual_says() {
    let c = Stc8::new(vec![0x80, 0xFE], CLOCK).unwrap();
    // P3.0 and P3.1 quasi-bidirectional, the rest high impedance.
    let f = Drive::Float;
    assert_eq!(c.drives(), &[Drive::PullUp, Drive::PullUp, f, f, f, f]);
}

#[test]
fn timers_reload_and_interrupt() {
    let mut c = chip!("timers");
    c.run_until(5e-3);
    let ev = c.take_events();
    let t0 = edges(&ev, P55, true, 1e-3);
    // 24 MHz / 1200 / 2 = 10 kHz, to the clock.
    for w in t0.windows(2) {
        assert_near(w[1] - w[0], 100e-6, 1e-12);
    }
    let t1 = edges(&ev, P32, true, 1e-3);
    // 24 MHz / 12 / 200 = 10 kHz overflows, half of them rising; the
    // interrupt may start an instruction later or earlier.
    assert_eq!(t1.len(), 20);
    for w in t1.windows(2) {
        assert_near(w[1] - w[0], 200e-6, 6.0 / CLOCK);
    }
}

#[test]
fn serial_receives_and_sends() {
    let mut c = chip!("serial");
    c.set_input(P30, Some(true));
    let bit = 1.0 / 115_200.0;
    // 41h then C6h back to back on RxD.
    for (n, byte) in [0x41u16, 0xC6].into_iter().enumerate() {
        let frame = 0x200 | byte << 1;
        for k in 0..10 {
            c.run_until(1e-3 + (n * 10 + k) as f64 * bit);
            c.set_input(P30, Some(frame >> k & 1 == 1));
        }
    }
    c.run_until(2e-3);
    assert_eq!(sent(&c), [0x42, 0xC7]);
    // The first bits of 42h on TxD: start and D0 low, D1 high.
    let ev = c.take_events();
    let low = edges(&ev, P31, false, 0.0)[0];
    let high = edges(&ev, P31, true, low)[0];
    assert_near(high - low, 2.0 * bit, 0.01 * bit);
    // The console reaches the same receiver.
    c.send_serial(b"ab");
    c.run_until(4e-3);
    assert_eq!(sent(&c)[2..], *b"bc");
}

#[test]
fn serial_mode_0_shifts() {
    let mut c = chip!("shift");
    c.run_until(1e-3);
    let ev = c.take_events();
    let clocks = edges(&ev, P31, true, 0.0);
    assert_eq!(clocks.len(), 8);
    assert_near(clocks[1] - clocks[0], 12.0 / CLOCK, 1e-12);
    // Data at the rising clock edges.
    let mut byte = 0u8;
    for t in clocks {
        let level = ev
            .iter()
            .rfind(|e| e.pin == P30 && e.time <= t)
            .map_or(true, |e| e.drive != Drive::Low);
        byte = byte >> 1 | u8::from(level) << 7;
    }
    assert_eq!(byte, 0xA5);
}

#[test]
fn adc_converts() {
    let mut c = chip!("adc");
    c.vcc = 5.0;
    c.set_analog(P32, 1.7);
    // 1.7 / 5 · 1024 = 348 = 15Ch; 1.19 / 5 · 1024 = 243 = F3h.
    assert_eq!(output(c, 2e-3), [0x01, 0x5C, 0x57, 0x00, 0x00, 0xF3]);
}

#[test]
fn adc_stops_the_run_at_each_sample() {
    let mut c = chip!("adc");
    c.stop_on_sample = true;
    let mut stops = 0;
    while c.time() < 2e-3 {
        c.run_until(2e-3);
        if c.take_sample_stop() {
            stops += 1;
            c.set_analog(P32, f64::from(stops));
        }
    }
    assert_eq!(stops, 3);
    // 1 V, then 2 V.
    assert_eq!(sent(&c)[..4], [0x00, 0xCC, 0x66, 0x40]);
}

#[test]
fn pca_makes_pwm_and_square_waves() {
    let mut c = chip!("pca");
    c.run_until(3e-3);
    let ev = c.take_events();
    let clocks = |a: f64, b: f64| ((b - a) * CLOCK).round() as u32;
    for (pin, period, high) in [(P32, 256, 64), (P54, 1024, 256)] {
        let up = edges(&ev, pin, true, 1e-3);
        let down = edges(&ev, pin, false, up[0]);
        assert_eq!(clocks(up[0], up[1]), period);
        assert_eq!(clocks(up[0], down[0]), high);
    }
    let up = edges(&ev, P33, true, 1e-3);
    assert_eq!(clocks(up[0], up[1]), 2000);
}

#[test]
fn pca_captures_edges() {
    let mut c = chip!("capture");
    c.set_input(P32, Some(true));
    for n in 0..6 {
        c.run_until(1e-3 * f64::from(n + 1));
        c.set_input(P32, Some(n % 2 == 1));
    }
    c.run_until(7e-3);
    // 1 ms at 2 MHz, but for the instruction the edge falls in.
    for w in sent(&c)[2..].chunks(2) {
        assert_near(f64::from(w[0]) * 256.0 + f64::from(w[1]), 2000.0, 1.0);
    }
}

#[test]
fn eeprom_erases_and_clears_bits() {
    let mut c = chip!("eeprom");
    c.run_until(4e-3);
    assert!(sent(&c).is_empty(), "an erase takes 5 ms");
    c.run_until(8e-3);
    assert_eq!(sent(&c), [0x33, 0x33, 0xFF, 0x80, 0x90]);
    assert_eq!(c.eeprom()[0x234], 0x33);
    let mut next = chip!("eeprom");
    next.keep_eeprom_of(&c);
    assert_eq!(next.eeprom()[0x234], 0x33);
}

#[test]
fn spi_master_loops_back() {
    let mut c = [chip!("spi")];
    let mut ev = Vec::new();
    for n in 0..24_000 {
        let mosi = c[0].drives()[P54] != Drive::Low;
        c[0].set_input(P33, Some(mosi));
        c[0].run_until(f64::from(n) / CLOCK);
        ev.extend(c[0].take_events());
    }
    assert_eq!(sent(&c[0]), [0x9C, 0x35]);
    let up = edges(&ev, P32, true, 0.0);
    assert_near(up[2] - up[1], 4.0 / CLOCK, 1e-12);
}

#[test]
fn spi_master_and_slave_talk() {
    let mut chips = [chip!("spi_master1"), chip!("spi_slave")];
    // SS (the master's P3.0), MOSI, MISO, SCLK.
    run_wired(
        &mut chips,
        &[&[P30, P55], &[P54, P54], &[P33, P33], &[P32, P32]],
        3e-3,
    );
    assert_eq!(sent(&chips[0]), [0x11, 0x9D]);
}

#[test]
fn i2c_master_and_slave_talk() {
    let mut chips = [chip!("i2c_master"), chip!("i2c_slave")];
    run_wired(&mut chips, &[&[P32, P32], &[P33, P33]], 3e-3);
    // Acknowledged (MSACKI = 0, MSBUSY = 1) three times, 13h and 35h back,
    // no answer (MSACKI = 1), then the bus is free.
    assert_eq!(sent(&chips[0]), [0x80, 0x80, 0x80, 0x13, 0x35, 0x82, 0x02]);
}

#[test]
fn sleeps_wakes_and_resets() {
    let mut c = chip!("power");
    c.set_input(P32, Some(true));
    c.run_until(5e-3);
    assert_eq!(sent(&c), [0x10], "asleep");
    c.run_until(20e-3);
    // Awake after 20 · 16 / 32768 s, then asleep until INT0.
    assert_eq!(sent(&c), [0x10, 1]);
    assert_near(c.serial_log()[1].0, 9.77e-3, 0.3e-3);
    c.set_input(P32, Some(false));
    c.run_until(21e-3);
    assert_eq!(sent(&c), [0x10, 1, 2]);
    // The watchdog, then a software reset (no flag at all).
    c.run_until(0.1);
    assert_eq!(sent(&c), [0x10, 1, 2, 0x80, 0]);
    assert_near(c.serial_log()[3].0 - 20.1e-3, 32.8e-3, 0.3e-3);
}

#[test]
fn multiplier_pointers_and_priorities() {
    let got = output(chip!("unit"), 10e-3);
    let p = 0x1234u32 * 0x5678;
    let mut want = p.to_be_bytes().to_vec();
    want.extend([0x56, 0x78]);
    want.extend((1_000_000u32 / 7).to_be_bytes());
    want.extend(((1_000_000u32 % 7) as u16).to_be_bytes());
    want.extend((0x12345u32 << 15).to_be_bytes());
    want.extend([0, 0, 0x60 | 15]);
    want.extend((0x12345u32 >> 9).to_be_bytes());
    want.extend([0, 0]);
    // The second pointer's byte, DPL after one step, the first one's byte.
    want.extend([0x5A, 0x01, 0xC3]);
    // Timer 1 breaks into timer 0's routine.
    want.extend([1, 3, 2]);
    assert_eq!(got, want);
}

#[test]
fn bad_programs_are_refused() {
    assert!(parse_hex(":012000000AD5\n:00000001FF\n").is_err());
    assert!(Stc8::new(vec![], 50e6).is_err());
    let mut c = Stc8::new(vec![0xA5], CLOCK).unwrap();
    c.run_until(1e-3);
    assert!(c.halted().unwrap().contains("A5h at 0x0000"));
}

/// AJMP, ACALL and the page they stay in; MOVX with @Ri; a slow clock.
#[test]
fn page_jumps_and_pdata() {
    let mut code = vec![0xFF; 0x900];
    // 0000: LJMP 0800h.
    code[..3].copy_from_slice(&[0x02, 0x08, 0x00]);
    // 0800: ACALL 0810h; AJMP 0820h.
    code[0x800..0x804].copy_from_slice(&[0x11, 0x10, 0x01, 0x20]);
    // 0810: MOV R0,#7; MOV A,#9; MOVX @R0,A; RET.
    code[0x810..0x816].copy_from_slice(&[0x78, 7, 0x74, 9, 0xF2, 0x22]);
    // 0820: MOV R1,#7; MOVX A,@R1; MOV 30h,A; SJMP $.
    code[0x820..0x827].copy_from_slice(&[0x79, 7, 0xE3, 0xF5, 0x30, 0x80, 0xFE]);
    let mut c = Stc8::new(code, 11.0592e6).unwrap();
    // Clocks: 3, 3, 1, 1, 3, 3, 3, 1, 3, 1.
    c.run_until(21.0 / 11.0592e6);
    assert_eq!(c.ram(0x30), 0);
    c.run_until(22.0 / 11.0592e6);
    assert_eq!((c.pc(), c.ram(0x30)), (0x825, 9));
}

/// The pipelined core runs one more instruction after the one that raised
/// a request, then enters (manual 10.5); after a write to IE it also runs
/// one, as a classic 8051 does.
#[test]
fn interrupts_wait_one_more_instruction() {
    let entry = |main: &[u8]| {
        let mut code = vec![0xFF; 0x120];
        code[..3].copy_from_slice(&[0x02, 0x01, 0x00]);
        // 0003 (INT0): MOV 30h,A; SJMP $.
        code[3..7].copy_from_slice(&[0xF5, 0x30, 0x80, 0xFE]);
        code[0x100..0x100 + main.len()].copy_from_slice(main);
        let mut c = Stc8::new(code, CLOCK).unwrap();
        c.run_until(2e-6);
        c.ram(0x30)
    };
    // MOV IE,#81h; MOV A,#0; SETB IE0; INC A (three times); SJMP $.
    let raised = [0x75, 0xA8, 0x81, 0x74, 0, 0xD2, 0x89, 4, 4, 4, 0x80, 0xFE];
    assert_eq!(entry(&raised), 1);
    // MOV A,#0; MOV IE,#01h; SETB IE0; MOV IE,#81h; INC A (three times).
    let enabled = [
        0x74, 0, 0x75, 0xA8, 1, 0xD2, 0x89, 0x75, 0xA8, 0x81, 4, 4, 4, 0x80, 0xFE,
    ];
    assert_eq!(entry(&enabled), 1);
}

/// After power-down the CPU waits IRCDB − 1 clocks for the oscillator
/// (manual 6.3.7; 80h after reset, so 127 clocks).
#[test]
fn power_down_waits_ircdb_clocks() {
    let woken = |set: &[u8]| {
        // ORL P_SW2,#80h; MOV DPTR,#FE06h; `set`; MOVX @DPTR,A;
        // wake-up timer at 488 µs; ORL PCON,#2; CLR P3.0; SJMP $.
        let mut code = vec![0x43, 0xBA, 0x80, 0x90, 0xFE, 0x06];
        code.extend(set);
        code.extend([0xF0, 0x75, 0xAA, 0, 0x75, 0xAB, 0x80, 0x43, 0x87, 2]);
        code.extend([0xC2, 0xB0, 0x80, 0xFE]);
        let mut c = Stc8::new(code, CLOCK).unwrap();
        c.run_until(1e-3);
        edges(&c.take_events(), P30, false, 0.0)[0]
    };
    // MOVX A,@DPTR keeps the reset value; MOV A,#1; NOP takes as long.
    let (reset, none) = (woken(&[0xE0]), woken(&[0x74, 1, 0x00]));
    assert_near(reset - none, 127.0 / CLOCK, 0.1 / CLOCK);
}

/// Turning the Timer 2 interrupt off clears its pending request (manual,
/// AUXINTIF notes).
#[test]
fn disabling_timer_2_drops_its_request() {
    let mut code = vec![0xFF; 0x120];
    code[..3].copy_from_slice(&[0x02, 0x01, 0x00]);
    // 0063 (Timer 2): MOV 30h,#2; SJMP $.
    code[0x63..0x68].copy_from_slice(&[0x75, 0x30, 2, 0x80, 0xFE]);
    let main = [
        0x75, 0xD6, 0xFF, 0x75, 0xD7, 0xFF, // T2 = FFFFh
        0x75, 0xA8, 0x80, // EA
        0x43, 0x8E, 0x14, 0, 0, 0, // run at 1T: overflows
        0x53, 0x8E, 0xEF, // stop
        0x75, 0xAF, 0, 0x75, 0xAF, 4, 0, 0, // ET2 off, then on
        0x75, 0x30, 1, 0x80, 0xFE,
    ];
    code[0x100..0x100 + main.len()].copy_from_slice(&main);
    let mut c = Stc8::new(code, CLOCK).unwrap();
    c.run_until(5e-6);
    assert_eq!(c.ram(0x30), 1);
}

/// An idle CPU has no next instruction to run first: Timer 0 wakes it at
/// every overflow, not at every other one.
#[test]
fn idle_mode_misses_no_timer_interrupt() {
    let mut code = vec![0xFF; 0x120];
    code[..3].copy_from_slice(&[0x02, 0x01, 0x00]);
    // 000B (Timer 0): CPL P3.0; RETI.
    code[0x0B..0x0E].copy_from_slice(&[0xB2, 0xB0, 0x32]);
    let main = [
        0x75, 0x8E, 0x80, // Timer 0 at 1T
        0x75, 0x8C, 0xA2, 0x75, 0x8A, 0x40, // reload A240h: 24000 clocks, 1 ms
        0xD2, 0x8C, 0x75, 0xA8, 0x82, // TR0; EA, ET0
        0x43, 0x87, 1, 0x80, 0xFB, // idle again and again
    ];
    code[0x100..0x100 + main.len()].copy_from_slice(&main);
    let mut c = Stc8::new(code, CLOCK).unwrap();
    c.run_until(6.5e-3);
    let mut toggles: Vec<f64> = (c.take_events().iter())
        .filter(|e| e.pin == P30 && e.time > 0.5e-3)
        .map(|e| e.time)
        .collect();
    assert_eq!(toggles.len(), 6, "{toggles:?}");
    let first = toggles.remove(0);
    assert_near(first, 1e-3, 2e-6);
    for (k, t) in toggles.into_iter().enumerate() {
        assert_near(t - first, (k + 1) as f64 * 1e-3, 1.0 / CLOCK);
    }
}
