//! Instruction-level checks with hand-encoded programs. Expected flags and
//! cycle counts are from the AVR Instruction Set Manual.

use avr::{pin, regs::*, Atmega328p, Drive, Stop};

/// Instruction encoders (only what the tests use).
fn ldi(d: u16, k: u8) -> u16 {
    0xE000 | u16::from(k & 0xF0) << 4 | (d - 16) << 4 | u16::from(k & 0x0F)
}
fn rr(base: u16, d: u16, r: u16) -> u16 {
    base | (r & 0x10) << 5 | d << 4 | (r & 0x0F)
}
fn add(d: u16, r: u16) -> u16 {
    rr(0x0C00, d, r)
}
fn adc(d: u16, r: u16) -> u16 {
    rr(0x1C00, d, r)
}
fn sub(d: u16, r: u16) -> u16 {
    rr(0x1800, d, r)
}
fn sbc(d: u16, r: u16) -> u16 {
    rr(0x0800, d, r)
}
fn cp(d: u16, r: u16) -> u16 {
    rr(0x1400, d, r)
}
fn cpc(d: u16, r: u16) -> u16 {
    rr(0x0400, d, r)
}
fn mul(d: u16, r: u16) -> u16 {
    rr(0x9C00, d, r)
}
fn out(a: u16, r: u16) -> u16 {
    0xB800 | (a & 0x30) << 5 | r << 4 | (a & 0x0F)
}
fn sts(addr: u16, r: u16) -> [u16; 2] {
    [0x9200 | r << 4, addr]
}
fn rjmp(k: i16) -> u16 {
    0xC000 | (k as u16 & 0x0FFF)
}
fn rcall(k: i16) -> u16 {
    0xD000 | (k as u16 & 0x0FFF)
}
fn brne(k: i8) -> u16 {
    0xF401 | ((k as u16) & 0x7F) << 3
}
const RET: u16 = 0x9508;
const RETI: u16 = 0x9518;
const SEI: u16 = 0x9478;
const BREAK: u16 = 0x9598;
const NOP: u16 = 0x0000;

fn device(words: &[u16]) -> Atmega328p {
    let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
    Atmega328p::new(&bytes, 16e6).unwrap()
}

fn run_to_break(m: &mut Atmega328p) {
    while m.run(10_000_000) != Stop::Break {}
}

#[test]
fn add_and_subtract_flags() {
    // 0x7F + 0x01 = 0x80: V, N, H set; C, Z clear.
    let mut m = device(&[ldi(16, 0x7F), ldi(17, 0x01), add(16, 17), BREAK]);
    run_to_break(&mut m);
    assert_eq!(m.reg(16), 0x80);
    let s = m.peek(SREG);
    assert_eq!(s & 0x3F, 1 << V | 1 << N | 1 << H);

    // 0x10 - 0x20: C (borrow), N, S; then 16-bit compare 0x0100 vs 0x0100 → Z.
    let mut m = device(&[ldi(16, 0x10), ldi(17, 0x20), sub(16, 17), BREAK]);
    run_to_break(&mut m);
    assert_eq!(m.reg(16), 0xF0);
    assert_eq!(m.peek(SREG) & 0x3F, 1 << C | 1 << N | 1 << S);

    let mut m = device(&[
        ldi(16, 0x00),
        ldi(17, 0x01),
        ldi(18, 0x00),
        ldi(19, 0x01),
        cp(16, 18),
        cpc(17, 19),
        BREAK,
    ]);
    run_to_break(&mut m);
    assert_eq!(m.peek(SREG) & (1 << Z | 1 << C), 1 << Z);

    // 16-bit add with carry: 0x00FF + 0x0001 = 0x0100.
    let mut m = device(&[
        ldi(24, 0xFF),
        ldi(25, 0x00),
        ldi(26, 0x01),
        ldi(27, 0x00),
        add(24, 26),
        adc(25, 27),
        ldi(20, 5),
        ldi(21, 7),
        sbc(20, 21),
        BREAK,
    ]);
    run_to_break(&mut m);
    assert_eq!((m.reg(25), m.reg(24)), (0x01, 0x00));
    assert_eq!(m.reg(20), 0xFE); // 5 - 7 - 0 (C was cleared by ADC)
}

#[test]
fn multiply_loop_call_and_cycles() {
    // r16 = 10; loop: dec r16 (1), brne (2/1) → 10 + 9·2 + 1 = 29 cycles,
    // plus LDI (1) and an RCALL (3) / RET (4) pair and MUL (2).
    let mut m = device(&[
        ldi(16, 10),
        0x950A, // dec r16
        brne(-2),
        rcall(2),
        ldi(18, 200),
        rjmp(2),
        ldi(17, 3), // subroutine
        RET,
        ldi(19, 3),
        mul(18, 19),
        BREAK,
    ]);
    run_to_break(&mut m);
    assert_eq!(m.reg(16), 0);
    assert_eq!(m.reg(17), 3);
    assert_eq!((m.reg(1), m.reg(0)), (0x02, 0x58)); // 600
                                                    // 1 + 29 + 3 + 1 + 4 + 1 + 2 + 1 + 2 + 1 (BREAK) = 45
    assert_eq!(m.cycle(), 45);
}

#[test]
fn ld_st_modes_and_stack() {
    // X = 0x0100: st X+, r16; st X, r17; ld -X → r18 (= r16).
    let mut m = device(&[
        ldi(26, 0x00),
        ldi(27, 0x01),
        ldi(16, 0xAA),
        ldi(17, 0x55),
        0x930D, // st X+, r16
        0x931C, // st X, r17
        0x912E, // ld r18, -X
        0x931F, // push r17
        0x913F, // pop r19
        BREAK,
    ]);
    run_to_break(&mut m);
    assert_eq!((m.peek(0x100), m.peek(0x101)), (0xAA, 0x55));
    assert_eq!(m.reg(18), 0xAA);
    assert_eq!(m.reg(19), 0x55);
    assert_eq!((m.reg(27), m.reg(26)), (0x01, 0x00));
}

#[test]
fn gpio_drives_and_events() {
    // DDRB = 0x20, PORTB = 0x20 (PB5 high, the Uno LED), PORTB bit 0 pull-up.
    let mut m = device(&[
        ldi(16, 0x20),
        out(0x04, 16), // DDRB
        ldi(16, 0x21),
        out(0x05, 16), // PORTB
        BREAK,
    ]);
    assert_eq!(m.run(1000), Stop::Pins);
    let mut events = m.take_events();
    while m.run(1000) != Stop::Break {
        events.extend(m.take_events());
    }
    events.extend(m.take_events());
    assert_eq!(m.drives()[5], Drive::High);
    assert_eq!(m.drives()[0], Drive::PullUp);
    assert_eq!(m.drives()[1], Drive::Float);
    // PB5 low at cycle 2 (DDR set, PORT 0), then high at cycle 4.
    let pb5: Vec<_> = events.iter().filter(|e| e.pin == pin(0, 5)).collect();
    assert_eq!(pb5.len(), 2);
    assert_eq!((pb5[0].cycle, pb5[0].drive), (2, Drive::Low));
    assert_eq!((pb5[1].cycle, pb5[1].drive), (4, Drive::High));
}

#[test]
fn timer0_overflow_interrupt() {
    // Vector 16 (TIMER0_OVF, word 0x20) increments r20 and returns.
    let mut prog = vec![NOP; 0x40];
    prog[0] = 0x940C; // jmp 0x34
    prog[1] = 0x0034;
    prog[0x20] = 0x9543; // inc r20
    prog[0x21] = RETI;
    let main = [
        ldi(16, 0x01),
        sts(0x6E, 16)[0], // TIMSK0 = TOIE0
        sts(0x6E, 16)[1],
        ldi(16, 0x01),
        out(0x25, 16), // TCCR0B = clk/1
        SEI,
        rjmp(-1),
    ];
    prog.truncate(0x34);
    prog.extend(main);
    let mut m = device(&prog);
    m.run(256 * 10 + 100);
    // An overflow every 256 cycles.
    assert!((9..=10).contains(&m.reg(20)), "r20 = {}", m.reg(20));
}

#[test]
fn usart_transmits_a_byte() {
    // 9600 baud at 16 MHz: UBRR = 103. Send 'A'.
    let mut m = device(&[
        ldi(16, 103),
        sts(0xC4, 16)[0],
        sts(0xC4, 16)[1],
        ldi(16, 0x08),
        sts(0xC1, 16)[0], // UCSR0B = TXEN
        sts(0xC1, 16)[1],
        ldi(16, b'A'),
        sts(0xC6, 16)[0], // UDR0
        sts(0xC6, 16)[1],
        rjmp(-1),
    ]);
    let mut levels = Vec::new();
    while m.cycle() < 30_000 {
        if m.run(30_000) == Stop::Pins {
            levels.extend(m.take_events().into_iter().filter(|e| e.pin == pin(2, 1)));
        }
    }
    assert_eq!(m.take_serial(), b"A");
    // Start bit at the UDR write, then 'A' = 0x41 LSB first: 1 0 0 0 0 0 1 0, stop.
    let bit = 16 * 104;
    let start = levels.iter().find(|e| e.drive == Drive::Low).unwrap().cycle;
    let first_high = levels
        .iter()
        .find(|e| e.cycle > start && e.drive == Drive::High)
        .unwrap();
    assert_eq!(first_high.cycle - start, bit); // bit 0 = 1 right after the start bit
}

#[test]
fn sbi_cbi_touch_only_their_bit_in_flag_registers() {
    // Timer 0 at clk/1 for 300 cycles sets TOV0, OCF0A and OCF0B (TIFR0 = 0x07).
    // SBI then clears only OCF0A; CBI writes zero to OCF0B, which does nothing.
    let sbi = |a: u16, b: u16| 0x9A00 | a << 3 | b;
    let cbi = |a: u16, b: u16| 0x9800 | a << 3 | b;
    let mut m = device(&[
        ldi(16, 0x10),
        out(0x27, 16), // OCR0A
        ldi(16, 0x20),
        out(0x28, 16), // OCR0B
        ldi(16, 1),
        out(0x25, 16), // TCCR0B: clk/1
        ldi(17, 100),
        0x951A, // dec r17
        brne(-2),
        ldi(16, 0),
        out(0x25, 16), // stop the timer
        sbi(0x15, 1),  // TIFR0.OCF0A
        cbi(0x15, 2),  // TIFR0.OCF0B
        BREAK,
    ]);
    run_to_break(&mut m);
    assert_eq!(m.peek(TIFR0), 0x05);
}
