//! Behaviour the MPLAB simulator cannot check (pin waveforms, USART timing,
//! watchdog), against the datasheets.

use pic::{asm, by_name, parse_hex, Drive, Pic, PinEvent};

const FOSC: f64 = 4e6;

fn load(device: &str, config: u16, src: &str) -> Pic {
    let data = by_name(device).unwrap();
    let dev = pic::Device::new(data);
    let src = format!("{src}\n        org 0x2007\n        dw {config:#06x}\n");
    let image = parse_hex(&asm::to_hex(&asm::assemble(&dev, &src).unwrap())).unwrap();
    Pic::new(data, &image, FOSC)
}

fn pin(m: &Pic, name: &str) -> usize {
    let pb = m.device().pin_of(name).unwrap();
    m.device().pins().iter().position(|&q| q == pb).unwrap()
}

fn edges(ev: &[PinEvent], k: usize) -> Vec<(u64, Drive)> {
    ev.iter()
        .filter(|e| e.pin == k)
        .map(|e| (e.time, e.drive))
        .collect()
}

#[test]
fn pwm_period_and_duty_in_oscillator_periods() {
    // PR2 = 49, prescale 1: period 4 * 50 = 200 Tosc; duty 0x19:2 = 102 Tosc.
    let mut m = load(
        "PIC16F877A",
        0x3F39,
        "        org 0
        banksel PR2
        movlw 49
        movwf PR2
        bcf TRISC, 2
        banksel CCPR1L
        movlw 0x19
        movwf CCPR1L
        movlw b'00101100'
        movwf CCP1CON
        movlw b'00000100'
        movwf T2CON
done:   goto done",
    );
    m.run(2000).unwrap();
    let ccp = pin(&m, "CCP1");
    let e = edges(&m.take_events(), ccp);
    let rises: Vec<u64> = e
        .iter()
        .filter(|x| x.1 == Drive::High)
        .map(|x| x.0)
        .collect();
    let falls: Vec<u64> = e
        .iter()
        .filter(|x| x.1 == Drive::Low)
        .map(|x| x.0)
        .collect();
    assert!(rises.len() > 5, "{e:?}");
    for w in rises.windows(2).skip(1) {
        assert_eq!(w[1] - w[0], 200);
    }
    let r = rises[2];
    let f = falls.iter().find(|&&f| f > r).unwrap();
    assert_eq!(f - r, 102);
}

#[test]
fn usart_sends_frames_at_the_baud_rate() {
    // 9600 baud at 4 MHz: BRGH = 1, SPBRG = 25, bit = 16 * 26 = 416 Tosc.
    let mut m = load(
        "PIC16F628A",
        0x3F38,
        "        org 0
        banksel SPBRG
        movlw 25
        movwf SPBRG
        movlw b'00100100'
        movwf TXSTA
        banksel RCSTA
        movlw b'10010000'
        movwf RCSTA
        movlw 0x55
        movwf TXREG
done:   goto done",
    );
    m.run(2000).unwrap();
    assert_eq!(
        m.serial_log().iter().map(|b| b.1).collect::<Vec<_>>(),
        [0x55]
    );
    let tx = pin(&m, "TX");
    let e = edges(&m.take_events(), tx);
    // Idle high, then start bit and 0x55 LSB first: 0 1 0 1 0 1 0 1 0, stop 1.
    let start = e.iter().find(|x| x.1 == Drive::Low).unwrap().0;
    let bits: Vec<(u64, Drive)> = e.iter().filter(|x| x.0 >= start).copied().collect();
    assert_eq!(bits.len(), 10, "{bits:?}");
    for (k, b) in bits.iter().enumerate() {
        assert_eq!(b.0 - start, 416 * k as u64);
        assert_eq!(b.1, if k % 2 == 0 { Drive::Low } else { Drive::High });
    }
}

#[test]
fn usart_receives_injected_bytes() {
    let mut m = load(
        "PIC16F877A",
        0x3F39,
        "        org 0
        banksel SPBRG
        movlw 25
        movwf SPBRG
        movlw b'00100100'
        movwf TXSTA
        banksel RCSTA
        movlw b'10010000'
        movwf RCSTA
wait:   btfss PIR1, RCIF
        goto wait
        movf RCREG, w
        movwf 0x70
        incf 0x71, f
        goto wait",
    );
    m.run(100).unwrap();
    m.send_serial(b"Ok");
    m.run(100 + 2 * 10 * 104 + 200).unwrap();
    assert_eq!(m.peek(0x71), 2);
    assert_eq!(m.peek(0x70), b'k');
}

#[test]
fn watchdog_wakes_from_sleep() {
    // WDT on, prescaler 1:1 on the WDT: 18 ms nominal.
    let mut m = load(
        "PIC12F675",
        0x31DC,
        "        org 0
        banksel OPTION_REG
        movlw b'00001000'
        movwf OPTION_REG
        banksel 0
        sleep
        movf STATUS, w
        movwf 0x40
done:   goto done",
    );
    m.run(17_000).unwrap();
    assert_eq!(m.peek(0x40), 0, "woke too early");
    m.run(19_000).unwrap();
    // TO = 0, PD = 0 after a WDT wake-up.
    assert_eq!(m.peek(0x40) & 0x18, 0);
}

#[test]
fn int_pin_edge_sets_intf() {
    let mut m = load(
        "PIC16F628A",
        0x3F38,
        "        org 0
        banksel OPTION_REG
        bsf OPTION_REG, INTEDG
        banksel 0
done:   goto done",
    );
    let int = pin(&m, "INT");
    m.set_input(int, Some(false));
    m.run(20).unwrap();
    assert_eq!(m.peek(0x0B) & 0x02, 0);
    m.set_input(int, Some(true));
    m.run(30).unwrap();
    assert_eq!(m.peek(0x0B) & 0x02, 0x02);
}

#[test]
fn every_device_runs_a_port_toggle() {
    for d in pic::DEVICES {
        let dev = pic::Device::new(d);
        let (port, tris) = [("GPIO", "TRISIO"), ("PORTB", "TRISB"), ("PORTC", "TRISC")]
            .into_iter()
            .find(|(p, _)| dev.sfr(p).is_some())
            .unwrap();
        let src = format!(
            "        org 0
        banksel {tris}
        clrf {tris}
        banksel {port}
loop:   comf {port}, f
        goto loop"
        );
        // No watchdog: WDTE is bit 2 or bit 3 depending on the part.
        let mut m = load(d.name, 0x31F0, &src);
        m.run(200).unwrap();
        let ev = m.take_events();
        assert!(ev.len() > 20, "{}: {} pin events", d.name, ev.len());
    }
}

#[test]
fn watchdog_enable_bit_follows_the_device() {
    // PIC16F84A: WDTE is config bit 2 and PWRTE bit 3 (MPLAB X device file).
    // TO (STATUS bit 4) reads 0 after a watchdog reset.
    let src = "        org 0
        movf STATUS, w
        movwf 0x40
        banksel OPTION_REG
        movlw b'00001000'
        movwf OPTION_REG
        banksel 0
done:   goto done";
    for (config, wdt_on) in [(0x3FFA, false), (0x3FF6, true)] {
        let mut m = load("PIC16F84A", config, src);
        m.run(40_000).unwrap();
        assert_eq!(m.peek(0x40) & 0x10 == 0, wdt_on, "config {config:#06x}");
    }
}

#[test]
fn change_interrupt_sees_new_inputs_and_analog_selection() {
    // PIC16F887: RB4 is AN11 and ANSELH resets to analog (RB4 reads 0).
    // RBIF (INTCON bit 0) must follow both an outside level change between
    // runs and a write that makes RB4 digital.
    let read_then = |tail: &str| {
        format!(
            "        org 0
        banksel IOCB
        bsf IOCB, 4
        {tail}
done:   goto done"
        )
    };
    let digital_first = read_then(
        "banksel ANSELH
        clrf ANSELH
        banksel PORTB
        movf PORTB, w
        bcf INTCON, RBIF",
    );
    let mut m = load("PIC16F887", 0x31F0, &digital_first);
    let rb4 = pin(&m, "RB4");
    m.set_input(rb4, Some(true));
    m.run(50).unwrap();
    assert_eq!(m.peek(0x0B) & 0x01, 0, "no change yet");
    m.set_input(rb4, Some(false));
    m.run(100).unwrap();
    assert_eq!(m.peek(0x0B) & 0x01, 0x01, "input change");

    let analog_first = read_then(
        "banksel PORTB
        movf PORTB, w
        nop
        banksel ANSELH
        clrf ANSELH",
    );
    let mut m = load("PIC16F887", 0x31F0, &analog_first);
    m.set_input(rb4, Some(true));
    m.run(8).unwrap();
    assert_eq!(m.peek(0x0B) & 0x01, 0, "RB4 analog reads 0");
    m.run(50).unwrap();
    assert_eq!(m.peek(0x0B) & 0x01, 0x01, "RB4 made digital");
}

#[test]
fn sleep_runs_the_same_in_one_run_or_cycle_by_cycle() {
    // An idle sleep is skipped in one jump to the watchdog timeout; stepping
    // one cycle per run never jumps. Both must log the same instructions.
    let src = "        org 0
        banksel OPTION_REG
        movlw b'00001000'
        movwf OPTION_REG
        banksel 0
loop:   sleep
        incf 0x40, f
        goto loop";
    let until = 60_000;
    let mut whole = Vec::new();
    let mut m = load("PIC12F675", 0x31DC, src);
    m.run_steps(until, Some(&mut whole), usize::MAX).unwrap();
    let mut stepped = Vec::new();
    let mut m = load("PIC12F675", 0x31DC, src);
    while m.cycle() < until {
        let c = m.cycle() + 1;
        m.run_steps(c, Some(&mut stepped), usize::MAX).unwrap();
    }
    assert_eq!(m.peek(0x40), 3, "three watchdog wake-ups");
    assert_eq!(whole, stepped);
}
