//! Small hand-checked programs (assembled with xc16-as; each word is checked
//! against its disassembly here, so the listing is the source).

use dspic::{decode::decode_at, hex::Words, Dspic, DSPIC30F2010, DSPIC30F4013};

/// Build an image from (pc, word, disassembly) and check every line decodes
/// to its text.
fn image(lines: &[(u32, u32, &str)]) -> Words {
    let mut w = Words::new();
    for &(pc, word, _) in lines {
        w.insert(pc, word);
    }
    for &(pc, _, text) in lines {
        if !text.is_empty() {
            let i = decode_at(|p| *w.get(&p).unwrap_or(&0xFF_FFFF), pc).unwrap();
            assert_eq!(i.text(pc), text, "at 0x{pc:x}");
        }
    }
    w
}

const BLINK: &[(u32, u32, &str)] = &[
    (0x000, 0x04_0100, "goto 0x100"),
    (0x002, 0x00_0000, ""),
    (0x01A, 0x00_0140, ""), // T1 interrupt vector
    (0x100, 0xEF_22D2, "clr.w 0x2d2"),
    (0x102, 0x20_3E70, "mov.w #0x3e7, w0"),
    (0x104, 0x88_0810, "mov.w w0, 0x102"),
    (0x106, 0xA8_608C, "bset.b 0x8c, #0x3"),
    (0x108, 0x28_0000, "mov.w #0x8000, w0"),
    (0x10A, 0x88_0820, "mov.w w0, 0x104"),
    (0x10C, 0x37_FFFF, "bra ."),
    (0x140, 0xA9_6084, "bclr.b 0x84, #0x3"),
    (0x142, 0xAA_02D6, "btg.b 0x2d6, #0x0"),
    (0x144, 0x06_4000, "retfie"),
];

#[test]
fn timer1_interrupt_toggles_a_pin_every_period() {
    for dev in [&DSPIC30F2010, &DSPIC30F4013] {
        let mut d = Dspic::new(dev, &image(BLINK), None);
        d.run(20_000).unwrap();
        let ev: Vec<_> = d
            .take_pin_events()
            .into_iter()
            .filter(|e| e.port == 'D' && e.bit == 0)
            .collect();
        assert!(ev.len() >= 18, "{}: {ev:?}", dev.name);
        assert_eq!((ev[0].cycle, ev[0].level), (0, None), "input after reset");
        assert_eq!(ev[1].level, Some(false));
        for w in ev[2..].windows(2) {
            assert_eq!(
                w[1].cycle - w[0].cycle,
                1000,
                "{}: PR1 + 1 cycles",
                dev.name
            );
            assert_ne!(w[0].level, w[1].level);
        }
        assert!(d.warnings.is_empty());
    }
}

const ARITH: &[(u32, u32, &str)] = &[
    (0x000, 0x04_0200, "goto 0x200"),
    (0x002, 0x00_0000, ""),
    (0x200, 0x20_3E82, "mov.w #0x3e8, w2"),
    (0x202, 0x20_0073, "mov.w #0x7, w3"),
    (0x204, 0x09_0011, "repeat #0x11"),
    (0x206, 0xD8_8103, "div.uw w2, w3"),
    (0x208, 0x21_2344, "mov.w #0x1234, w4"),
    (0x20A, 0xFD_8004, "swap.w w4"),
    (0x20C, 0xB8_2303, "mul.uu w4, w3, w6"),
    (0x20E, 0x28_0005, "mov.w #0x8000, w5"),
    (0x210, 0xDE_AAC3, "asr.w w5, #0x3, w5"),
    (0x212, 0x20_9008, "mov.w #0x900, w8"),
    (0x214, 0x78_1C04, "mov.w w4, [w8++]"),
    (0x216, 0x78_1C06, "mov.w w6, [w8++]"),
    (0x218, 0xB3_CAB9, "mov.b #0xab, w9"),
    (0x21A, 0x78_5C09, "mov.b w9, [w8++]"),
    (0x21C, 0x07_0011, "rcall 0x240"),
    (0x21E, 0x78_1F80, "mov.w w0, [w15++]"),
    (0x220, 0x78_054F, "mov.w [--w15], w10"),
    (0x222, 0x50_05EA, "sub.w w0, #0xa, w11"),
    (0x224, 0x37_FFFF, "bra ."),
    (0x240, 0x40_0000, "add.w w0, w0, w0"),
    (0x242, 0x06_0000, "return"),
];

#[test]
fn arithmetic_div_repeat_calls_and_stack() {
    let mut d = Dspic::new(&DSPIC30F2010, &image(ARITH), None);
    let mut steps = Vec::new();
    d.run_steps(10_000, Some(&mut steps), 60).unwrap();
    let w = |k: usize| d.memory[k];
    // 1000 / 7 = 142 r 6, doubled by the subroutine
    assert_eq!((w(0), w(1)), (284, 6));
    assert_eq!(w(4), 0x3412);
    let p = 0x3412u32 * 7;
    assert_eq!((w(6), w(7)), (p as u16, (p >> 16) as u16));
    assert_eq!(w(5), 0xF000);
    assert_eq!((w(8), w(9) & 0xFF), (0x905, 0xAB));
    assert_eq!((w(10), w(11)), (284, 274));
    assert_eq!(w(15), 0x800, "stack balanced");
    assert_eq!(
        (
            d.memory[0x900 / 2],
            d.memory[0x902 / 2],
            d.memory[0x904 / 2] & 0xFF
        ),
        (0x3412, p as u16, 0xAB)
    );
    // REPEAT #17 runs DIV 18 times: 18 consecutive steps at the same PC.
    assert_eq!(steps.iter().filter(|s| s.1 == 0x206).count(), 18);
    // goto (2) + 2 movs + repeat (1 each) + 18 div iterations = cycle 23 at the next PC.
    let next = steps.iter().find(|s| s.1 == 0x208).unwrap();
    assert_eq!(next.0, 23);
}

/// PWM time base with PWMIE set: the ISR counts its entries at 0x850.
fn pwm_isr(ptcon: u32) -> Words {
    image(&[
        (0x000, 0x04_0100, "goto 0x100"),
        (0x002, 0x00_0000, ""),
        (0x062, 0x00_0140, ""), // PWM interrupt vector (IRQ 39)
        (0x100, 0x20_0630, "mov.w #0x63, w0"),
        (0x102, 0x88_0E20, "mov.w w0, 0x1c4"), // PTPER = 99: 100 cycles
        (0x104, 0xA8_E090, "bset.b 0x90, #0x7"), // IEC2.PWMIE
        (0x106, 0x20_0000 | ptcon << 4, ""),
        (0x108, 0x88_0E00, "mov.w w0, 0x1c0"), // PTCON
        (0x10A, 0x37_FFFF, "bra ."),
        (0x140, 0xEC_2850, "inc.w 0x850"),
        (0x142, 0xA9_E088, "bclr.b 0x88, #0x7"), // IFS2.PWMIF
        (0x144, 0x06_4000, "retfie"),
    ])
}

#[test]
fn pwm_interrupt_is_taken_every_period() {
    // PTOPS = 0 (1:1) and 3 (1:4).
    for (ptcon, every) in [(0x8000, 100), (0x8030, 400)] {
        let mut d = Dspic::new(&DSPIC30F2010, &pwm_isr(ptcon), None);
        d.run(10_000).unwrap();
        let n = u64::from(d.memory[0x850 / 2]);
        assert!(
            (10_000 / every - 1..=10_000 / every).contains(&n),
            "PTCON 0x{ptcon:04X}: {n} entries"
        );
    }
}

#[test]
fn a_warning_raised_on_every_write_is_kept_once() {
    // IC1CON.ICM (input capture is not modelled) written in a loop.
    let mut d = Dspic::new(
        &DSPIC30F2010,
        &image(&[
            (0x000, 0x04_0100, "goto 0x100"),
            (0x002, 0x00_0000, ""),
            (0x100, 0x20_0010, "mov.w #0x1, w0"),
            (0x102, 0x88_0A10, "mov.w w0, 0x142"),
            (0x104, 0x37_FFFE, "bra 0x102"),
        ]),
        None,
    );
    d.run(10_000).unwrap();
    assert_eq!(d.warnings.len(), 1, "{:?}", d.warnings);
    assert_eq!(
        d.warnings[0].1,
        "IC1CON enables a peripheral that is not modelled"
    );
}

#[test]
fn pwm_pins_are_port_pins_until_the_pwm_module_takes_them() {
    const FBORPOR: u32 = 0xF8_0004;
    let program = image(&[(0x000, 0x37_FFFF, "bra .")]);
    // Erased: PWMPIN = 1, the pins are inputs. PWMPIN = 0: the module's.
    for (fborpor, level) in [(None, None), (Some(0xFBFF), Some(false))] {
        let mut words = program.clone();
        words.extend(fborpor.map(|w| (FBORPOR, w)));
        let mut d = Dspic::new(&DSPIC30F2010, &words, None);
        assert_eq!(d.pin('E', 0), level);
        assert_eq!(d.pwm_drives(0, 100)[0].is_empty(), level.is_none());
    }
}
