//! The ATmega328P: memory, I/O dispatch, interrupts, GPIO, external and
//! pin-change interrupts, EEPROM, watchdog, sleep, and the run loop.

use crate::adc::Adc;
use crate::regs::*;
use crate::spi::Spi;
use crate::timer::Timer;
use crate::twi::Twi;
use crate::usart::Usart;
use std::sync::Arc;

/// Flash size in bytes (32 KiB).
pub const FLASH_SIZE: usize = 0x8000;
/// Data space: 32 registers, 64 I/O, 160 extended I/O, 2 KiB SRAM.
pub const DATA_SIZE: usize = 0x900;
/// Last SRAM address.
pub const RAMEND: u16 = 0x08FF;
/// EEPROM size in bytes.
pub const EEPROM_SIZE: usize = 1024;
/// Number of pins modelled: PB0–7, PC0–6 (PC7 does not exist), PD0–7.
pub const PINS: usize = 24;

/// Pin number of port `p` (0 = B, 1 = C, 2 = D), bit `b`.
pub const fn pin(p: usize, b: usize) -> u8 {
    (p * 8 + b) as u8
}

/// What a pin does to its node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Drive {
    /// Output Low.
    Low,
    /// Output High.
    High,
    /// Input with the internal pull-up.
    PullUp,
    /// Input, high impedance.
    Float,
}

/// A pin changed what it drives, at `cycle`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PinEvent {
    /// CPU cycle of the change.
    pub cycle: u64,
    /// Pin number (see [`pin`]).
    pub pin: u8,
    /// New drive.
    pub drive: Drive,
}

/// A byte the SPI master sends, told as a whole instead of edge by edge
/// (see [`Atmega328p::set_spi_link`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Burst {
    /// CPU cycle of the write to SPDR.
    pub cycle: u64,
    /// Cycle of the first rising SCK edge, and cycles from one to the next.
    pub first: u64,
    /// See `first`.
    pub period: u64,
    /// The bits in the order sent, from the top bit on.
    pub byte: u8,
}

/// Why [`Atmega328p::run`] returned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    /// Reached the requested cycle.
    Time,
    /// Pins changed: see [`Atmega328p::take_events`].
    Pins,
    /// The ADC is about to sample channel `n`: update
    /// [`Atmega328p::analog`] if needed, then run again.
    Sample(u8),
    /// A `BREAK` instruction, or the program ran off the end of flash.
    Break,
}

/// Peripheral output levels reported while peripherals tick; turned into
/// [`PinEvent`]s by the run loop.
#[derive(Debug, Default, Clone)]
pub(crate) struct Outs(pub Vec<(u64, u8)>);

impl Outs {
    /// Pin `pin` may have changed level at `cycle`.
    pub fn mark(&mut self, cycle: u64, pin: u8) {
        self.0.push((cycle, pin));
    }
}

/// An ATmega328P with its program.
#[derive(Debug, Clone)]
pub struct Atmega328p {
    pub(crate) flash: Arc<[u8]>,
    pub(crate) data: Box<[u8; DATA_SIZE]>,
    pub(crate) eeprom: Box<[u8; EEPROM_SIZE]>,
    /// Program counter (word address).
    pub(crate) pc: u32,
    pub(crate) cycle: u64,
    /// Instructions to execute before interrupts are taken again (after SEI, RETI).
    pub(crate) irq_delay: u8,
    sleeping: bool,
    pub(crate) halted: bool,
    /// Input level of every pin (bit `n` = pin `n`).
    pub(crate) pins: u32,
    /// Supply voltage (V): the ADC's AVCC reference.
    pub vcc: f64,
    /// Voltage on each ADC channel ADC0–ADC7 (V).
    pub analog: [f64; 8],
    /// Voltage on the AREF pin (V).
    pub aref: f64,
    /// Stop [`run`](Self::run) before every ADC sample ([`Stop::Sample`]).
    pub stop_on_sample: bool,
    drives: [Drive; PINS],
    events: Vec<PinEvent>,
    pub(crate) outs: Outs,
    /// Pin directions or modes changed: recompute every drive.
    pub(crate) dirty: bool,
    pub(crate) timer0: Timer,
    pub(crate) timer1: Timer,
    pub(crate) timer2: Timer,
    pub(crate) adc: Adc,
    pub(crate) usart: Usart,
    pub(crate) spi: Spi,
    pub(crate) twi: Twi,
    /// Cycle at which a pending EEPROM write completes, and the cycle until
    /// which EEMPE stays set.
    ee_busy: Option<u64>,
    ee_mpe_until: u64,
    wdt_due: Option<u64>,
    wdce_until: u64,
    /// Clock frequency (Hz); timed peripherals (EEPROM, watchdog) need it.
    pub(crate) clock: f64,
}

/// Data addresses of the PIN, DDR and PORT registers of ports B, C, D.
const PORT_REGS: [(usize, usize, usize); 3] = [
    (PINB, DDRB, PORTB),
    (PINC, DDRC, PORTC),
    (PIND, DDRD, PORTD),
];

impl Atmega328p {
    /// A device running `image` (flash contents from address 0) at `clock` Hz.
    pub fn new(image: &[u8], clock: f64) -> Result<Self, String> {
        if image.len() > FLASH_SIZE {
            return Err(format!(
                "program is {} bytes; the ATmega328P has {FLASH_SIZE} bytes of flash",
                image.len()
            ));
        }
        let mut flash = vec![0xFF; FLASH_SIZE];
        flash[..image.len()].copy_from_slice(image);
        let mut m = Self {
            flash: flash.into(),
            data: Box::new([0; DATA_SIZE]),
            eeprom: Box::new([0xFF; EEPROM_SIZE]),
            pc: 0,
            cycle: 0,
            irq_delay: 0,
            sleeping: false,
            halted: false,
            pins: 0,
            vcc: 5.0,
            analog: [0.0; 8],
            aref: 0.0,
            stop_on_sample: false,
            drives: [Drive::Float; PINS],
            events: Vec::new(),
            outs: Outs::default(),
            dirty: false,
            timer0: Timer::timer0(),
            timer1: Timer::timer1(),
            timer2: Timer::timer2(),
            adc: Adc::default(),
            usart: Usart::default(),
            spi: Spi::default(),
            twi: Twi::default(),
            ee_busy: None,
            ee_mpe_until: 0,
            wdt_due: None,
            wdce_until: 0,
            clock,
        };
        m.reset(0x01);
        Ok(m)
    }

    /// Reset the device; `cause` goes to MCUSR (1 power-on, 2 external,
    /// 8 watchdog). Flash, EEPROM and the cycle count are kept.
    pub fn reset(&mut self, cause: u8) {
        self.data.fill(0);
        self.pc = 0;
        self.irq_delay = 0;
        self.sleeping = false;
        self.halted = false;
        self.set_sp(RAMEND);
        self.data[MCUSR] = cause;
        self.timer0 = Timer::timer0();
        self.timer1 = Timer::timer1();
        self.timer2 = Timer::timer2();
        self.adc = Adc::default();
        self.usart = Usart::default();
        self.spi.reset();
        self.twi = Twi::default();
        Usart::reset_regs(&mut self.data[..]);
        Twi::reset_regs(&mut self.data[..]);
        self.ee_busy = None;
        self.wdt_due = None;
        self.dirty = true;
    }

    /// Recompute every pin's drive now (after [`Self::reset`], which leaves
    /// it to the next instruction), recording the changes as pin events.
    pub fn update_drives(&mut self) {
        self.dirty = false;
        self.refresh_drives(self.cycle);
    }

    /// Stopped for good (BREAK, or the program ran off the end of flash).
    pub fn halted(&self) -> bool {
        self.halted
    }

    /// Current CPU cycle.
    pub fn cycle(&self) -> u64 {
        self.cycle
    }

    /// Clock frequency (Hz).
    pub fn clock(&self) -> f64 {
        self.clock
    }

    /// Program counter (byte address).
    pub fn pc(&self) -> u32 {
        self.pc * 2
    }

    /// Register `r0`–`r31`.
    pub fn reg(&self, r: usize) -> u8 {
        self.data[r]
    }

    /// A data-space byte (registers, I/O, SRAM), read without side effects.
    pub fn peek(&self, addr: usize) -> u8 {
        self.data.get(addr).copied().unwrap_or(0)
    }

    /// An EEPROM byte.
    pub fn eeprom(&self, addr: usize) -> u8 {
        self.eeprom[addr % EEPROM_SIZE]
    }

    /// What every pin drives now.
    pub fn drives(&self) -> &[Drive; PINS] {
        &self.drives
    }

    /// Pin changes since the last call, in time order.
    pub fn take_events(&mut self) -> Vec<PinEvent> {
        std::mem::take(&mut self.events)
    }

    /// Bytes the SPI master sends from now on stay off SCK and MOSI (which
    /// takes its last level only) and are told as [`Burst`]s.
    pub fn set_spi_link(&mut self, link: bool) {
        self.spi.link = link;
    }

    /// Bursts started since the last call, in time order.
    pub fn take_bursts(&mut self) -> Vec<Burst> {
        std::mem::take(&mut self.spi.bursts)
    }

    /// Bytes the USART has finished sending since the last call.
    pub fn take_serial(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.usart.sent)
            .into_iter()
            .map(|s| s.1)
            .collect()
    }

    /// Bytes the USART transmitted and not yet taken, with the cycle each
    /// one's stop bit ended.
    pub fn serial_log(&self) -> &[(u64, u8)] {
        &self.usart.sent
    }

    /// RXD (PD0) is not connected: the receiver sees an idle (high) line
    /// and only bytes from [`Self::send_serial`]. On an Arduino board the
    /// USB bridge holds the line idle the same way.
    pub fn set_rx_unconnected(&mut self, unconnected: bool) {
        self.usart.rx_unconnected = unconnected;
    }

    /// Forget logged bytes that ended at or before `cycle`.
    pub fn forget_serial(&mut self, cycle: u64) {
        self.usart.sent.retain(|s| s.0 > cycle);
    }

    /// Queue bytes for the USART receiver, as if a terminal sent them (at
    /// the configured baud rate, while the RX pin is idle).
    pub fn send_serial(&mut self, bytes: &[u8]) {
        self.usart.inbox.extend(bytes);
    }

    /// Set the input level of pin `pin` (from the circuit) at the current cycle.
    pub fn set_pin(&mut self, p: u8, high: bool) {
        let bit = 1u32 << p;
        if (self.pins & bit != 0) == high {
            return;
        }
        let rose = high;
        self.pins ^= bit;
        let cycle = self.cycle;
        // External interrupts INT0 (PD2) and INT1 (PD3): ISC 01 any, 10 fall, 11 rise.
        for (k, at) in [(0, pin(2, 2)), (1, pin(2, 3))] {
            if p == at {
                let isc = self.data[EICRA] >> (2 * k) & 3;
                if isc == 1 || (isc == 2 && !rose) || (isc == 3 && rose) {
                    self.data[EIFR] |= 1 << k;
                }
            }
        }
        // Pin-change interrupts: PCMSK0 → port B, 1 → C, 2 → D.
        let (port, b) = (p as usize / 8, p % 8);
        if self.data[PCMSK0 + port] & (1 << b) != 0 {
            self.data[PCIFR] |= 1 << port;
        }
        let Self {
            data,
            timer0,
            timer1,
            spi,
            twi,
            outs,
            pins,
            ..
        } = self;
        if p == pin(2, 4) {
            timer0.external_edge(&mut data[..], rose, cycle, outs);
        }
        if p == pin(2, 5) {
            timer1.external_edge(&mut data[..], rose, cycle, outs);
        }
        if p == pin(0, 0) {
            timer1.capture_edge(&mut data[..], rose);
        }
        spi.pin_changed(&mut data[..], *pins, p, cycle, outs);
        twi.pin_changed(&mut data[..], *pins, p, cycle, outs);
        self.flush_outs();
    }

    /// Input level of pin `pin`.
    pub fn pin_level(&self, pin: u8) -> bool {
        self.pins >> pin & 1 == 1
    }

    /// Make every pin read back what it drives (no external circuit):
    /// High and pull-up read 1, Low and floating read 0.
    pub fn loopback(&mut self) {
        for p in 0..PINS as u8 {
            let high = matches!(self.drives[p as usize], Drive::High | Drive::PullUp);
            self.set_pin(p, high);
        }
    }

    /// Run until `until` (at least one instruction), a pin change, an ADC
    /// sample point or a break.
    pub fn run(&mut self, until: u64) -> Stop {
        loop {
            if let Some(ch) = self.adc.wants_sample(self.cycle) {
                if self.stop_on_sample && !self.adc.sample_allowed {
                    self.adc.sample_allowed = true;
                    return Stop::Sample(ch);
                }
                self.adc
                    .sample(&self.data[..], self.analog, self.aref, self.vcc);
            }
            if self.halted {
                return Stop::Break;
            }
            if self.cycle >= until {
                return Stop::Time;
            }
            self.step();
            if self.dirty {
                self.dirty = false;
                self.refresh_drives(self.cycle);
            }
            if !self.events.is_empty() {
                return Stop::Pins;
            }
        }
    }

    /// Execute one instruction (or take an interrupt, or sleep one cycle).
    fn step(&mut self) {
        // Interrupts matter only when enabled or to wake from sleep.
        let pending = if self.sleeping || (self.flag(I) && self.irq_delay == 0) {
            self.pending_interrupt()
        } else {
            None
        };
        if self.sleeping {
            if pending.is_none() {
                self.tick(1);
                return;
            }
            self.sleeping = false;
            self.tick(4);
        }
        if let (Some(v), true, 0) = (pending, self.flag(I), self.irq_delay) {
            let ret = self.pc;
            self.push_pc(ret);
            self.set_flag(I, false);
            self.acknowledge(v);
            self.pc = u32::from(v) * 2;
            self.tick(4);
            return;
        }
        self.irq_delay = self.irq_delay.saturating_sub(1);
        if self.pc as usize * 2 >= FLASH_SIZE {
            self.halted = true;
            return;
        }
        let n = self.execute();
        self.tick(n);
    }

    /// Advance the peripherals by `n` cycles.
    pub(crate) fn tick(&mut self, n: u32) {
        // Pin levels are read when the notes are flushed, after the step: an
        // SPI clock with more than one edge in the step would lose pulses
        // (clk/2 toggles SCK every cycle), so step it a cycle at a time.
        if n > 1 && self.spi.clocking() && u64::from(n) > Spi::half_period(&self.data[..]) {
            for _ in 0..n {
                self.tick_by(1);
            }
        } else {
            self.tick_by(n);
        }
    }

    /// Advance the peripherals by `n` cycles at once.
    fn tick_by(&mut self, n: u32) {
        let (from, to) = (self.cycle, self.cycle + u64::from(n));
        self.cycle = to;
        let deep = self.sleeping && self.data[SMCR] >> 1 & 7 >= 2;
        let Self {
            data,
            pins,
            outs,
            timer0,
            timer1,
            timer2,
            adc,
            usart,
            spi,
            twi,
            ..
        } = self;
        let data = &mut data[..];
        // Stopped peripherals are skipped (the checks are their own early exits).
        if !deep {
            if data[TCCR0B] & 7 != 0 {
                timer0.tick(data, from, to, outs);
            }
            if data[TCCR1B] & 7 != 0 {
                timer1.tick(data, from, to, outs);
            }
            if data[TCCR2B] & 7 != 0 {
                timer2.tick(data, from, to, outs);
            }
            if adc.busy() {
                adc.tick(data, from, to);
            }
            if data[UCSR0B] & 0x18 != 0 {
                usart.tick(data, *pins, from, to, outs);
            }
            if spi.busy() {
                spi.tick(data, *pins, from, to, outs);
            }
        }
        if data[TWCR] & 0x04 != 0 {
            twi.tick(data, *pins, from, to, outs);
        }
        if self.ee_busy.is_some_and(|c| c <= to) {
            self.ee_busy = None;
            self.data[EECR] &= !0x02;
        }
        if self.wdt_due.is_some_and(|c| c <= to) {
            self.watchdog_timeout();
        }
        if !self.outs.0.is_empty() {
            self.flush_outs();
        }
    }

    /// Turn peripheral output notes into pin events.
    fn flush_outs(&mut self) {
        let mut notes = std::mem::take(&mut self.outs.0);
        notes.sort_by_key(|n| n.0);
        for &(cycle, pin) in &notes {
            self.update_drive(pin, cycle);
        }
        notes.clear();
        self.outs.0 = notes;
    }

    /// Recompute every pin's drive (after DDR, PORT or mode changes).
    fn refresh_drives(&mut self, cycle: u64) {
        for p in 0..PINS as u8 {
            self.update_drive(p, cycle);
        }
    }

    fn update_drive(&mut self, p: u8, cycle: u64) {
        if p == 15 {
            return; // PC7 does not exist
        }
        let d = self.drive_of(p);
        if self.drives[p as usize] != d {
            self.drives[p as usize] = d;
            self.events.push(PinEvent {
                cycle,
                pin: p,
                drive: d,
            });
        }
    }

    /// What pin `p` drives, from its port registers and any peripheral
    /// that overrides it.
    fn drive_of(&self, p: u8) -> Drive {
        let (port, b) = (p as usize / 8, p % 8);
        let (_, ddr, portr) = PORT_REGS[port];
        let dir = self.data[ddr] >> b & 1 == 1;
        let out = self.data[portr] >> b & 1 == 1;
        let pud = self.data[MCUCR] & 0x10 != 0;
        let input = |pull: bool| {
            if pull && !pud {
                Drive::PullUp
            } else {
                Drive::Float
            }
        };
        let level = |h: bool| if h { Drive::High } else { Drive::Low };
        let data = &self.data[..];
        // Open-drain TWI pins: pulled low by the TWI, else an input.
        if let Some(low) = self.twi.pulls(data, p) {
            return if low { Drive::Low } else { input(out) };
        }
        if let Some(v) = self.usart.drives(data, p) {
            return v.map_or(input(out), level);
        }
        if let Some(v) = self.spi.drives(data, p) {
            return match v {
                Some(v) if dir => level(v),
                _ => input(out),
            };
        }
        let oc = self
            .timer0
            .drives(data, p)
            .or_else(|| self.timer1.drives(data, p))
            .or_else(|| self.timer2.drives(data, p));
        match (dir, oc) {
            (true, Some(v)) => level(v),
            (true, None) => level(out),
            (false, _) => input(out),
        }
    }

    pub(crate) fn flag(&self, bit: u8) -> bool {
        self.data[SREG] >> bit & 1 == 1
    }

    pub(crate) fn set_flag(&mut self, bit: u8, on: bool) {
        if on {
            self.data[SREG] |= 1 << bit;
        } else {
            self.data[SREG] &= !(1 << bit);
        }
    }

    pub(crate) fn sp(&self) -> u16 {
        u16::from_le_bytes([self.data[SPL], self.data[SPH]])
    }

    pub(crate) fn set_sp(&mut self, sp: u16) {
        [self.data[SPL], self.data[SPH]] = sp.to_le_bytes();
    }

    pub(crate) fn push(&mut self, v: u8) {
        let sp = self.sp();
        self.write(sp as usize, v);
        self.set_sp(sp.wrapping_sub(1));
    }

    pub(crate) fn pop(&mut self) -> u8 {
        let sp = self.sp().wrapping_add(1);
        self.set_sp(sp);
        self.read(sp as usize)
    }

    /// Push a return address: low byte first (it ends up at the higher address).
    pub(crate) fn push_pc(&mut self, pc: u32) {
        self.push(pc as u8);
        self.push((pc >> 8) as u8);
    }

    pub(crate) fn pop_pc(&mut self) -> u32 {
        let hi = u32::from(self.pop());
        let lo = u32::from(self.pop());
        (hi << 8 | lo) & 0x3FFF
    }

    /// Instruction word at word address `pc`.
    pub(crate) fn word(&self, pc: u32) -> u16 {
        let a = (pc as usize * 2) % FLASH_SIZE;
        u16::from_le_bytes([self.flash[a], self.flash[a + 1]])
    }

    pub(crate) fn flash_byte(&self, addr: u16) -> u8 {
        self.flash[addr as usize % FLASH_SIZE]
    }

    /// Enter sleep if SMCR.SE is set.
    pub(crate) fn sleep(&mut self) {
        if self.data[SMCR] & 1 != 0 {
            self.sleeping = true;
        }
    }

    /// Reset the watchdog timer (WDR).
    pub(crate) fn watchdog_reset(&mut self) {
        self.arm_watchdog();
    }

    fn arm_watchdog(&mut self) {
        let w = self.data[WDTCSR];
        self.wdt_due = (w & 0x48 != 0).then(|| {
            let wdp = (w & 7) | (w >> 2 & 8);
            // 128 kHz oscillator, 2K << WDP cycles.
            let secs = f64::from(2048u32 << wdp.min(9)) / 128e3;
            self.cycle + (secs * self.clock).round() as u64
        });
    }

    fn watchdog_timeout(&mut self) {
        let w = self.data[WDTCSR];
        if w & 0x40 != 0 {
            self.data[WDTCSR] |= 0x80; // WDIF
            self.arm_watchdog();
        } else if w & 0x08 != 0 {
            self.reset(0x08);
        } else {
            self.wdt_due = None;
        }
    }

    /// Read a data-space byte, with I/O side effects.
    pub(crate) fn read(&mut self, addr: usize) -> u8 {
        let Self {
            data,
            timer1,
            adc,
            usart,
            spi,
            ..
        } = self;
        let data = &mut data[..];
        match addr {
            PINB | PINC | PIND => {
                let port = (addr - PINB) / 3;
                (self.pins >> (8 * port)) as u8
            }
            TCNT1L | ICR1L | OCR1AL | OCR1BL => timer1.read_low(data, addr),
            TCNT1H | ICR1H | OCR1AH | OCR1BH => timer1.read_high(),
            ADCL | ADCH => adc.read(data, addr),
            UDR0 => usart.read_udr(data),
            SPDR | SPSR => spi.read(data, addr),
            _ => data.get(addr).copied().unwrap_or(0),
        }
    }

    /// Write a data-space byte, with I/O side effects.
    pub(crate) fn write(&mut self, addr: usize, v: u8) {
        if !(0x20..0x100).contains(&addr) {
            if let Some(b) = self.data.get_mut(addr) {
                *b = v;
            }
            return;
        }
        let cycle = self.cycle;
        let Self {
            data,
            timer0,
            timer1,
            timer2,
            adc,
            usart,
            spi,
            twi,
            outs,
            pins,
            ..
        } = self;
        let d = &mut data[..];
        match addr {
            PINB | PINC | PIND => {
                d[addr + 2] ^= v; // writing 1 toggles PORT
                self.dirty = true;
            }
            DDRB | PORTB | DDRC | PORTC | DDRD | PORTD | MCUCR => {
                d[addr] = v;
                self.dirty = true;
            }
            TIFR0 | TIFR1 | TIFR2 | EIFR | PCIFR => d[addr] &= !v,
            TCCR0A | TCCR0B | TCNT0 | OCR0A | OCR0B => {
                timer0.write(d, addr, v, cycle, outs);
                self.dirty = true;
            }
            TCCR2A | TCCR2B | TCNT2 | OCR2A | OCR2B => {
                timer2.write(d, addr, v, cycle, outs);
                self.dirty = true;
            }
            TCCR1A | TCCR1B | TCCR1C | TCNT1L | TCNT1H | ICR1L | ICR1H | OCR1AL | OCR1AH
            | OCR1BL | OCR1BH => {
                timer1.write(d, addr, v, cycle, outs);
                self.dirty = true;
            }
            GTCCR => {
                // PSRSYNC (bit 0) resets the T0/T1 prescaler, PSRASY (bit 1) T2's.
                if v & 1 != 0 {
                    timer0.reset_prescaler(cycle);
                    timer1.reset_prescaler(cycle);
                }
                if v & 2 != 0 {
                    timer2.reset_prescaler(cycle);
                }
                d[addr] = v & 0x80;
            }
            ADCSRA | ADMUX | ADCSRB | ADCL | ADCH => adc.write(d, addr, v, cycle),
            UCSR0A | UCSR0B | UCSR0C | UBRR0L | UBRR0H | UDR0 => {
                usart.write(d, addr, v, cycle, outs);
                self.dirty = true;
            }
            SPCR | SPSR | SPDR => {
                spi.write(d, *pins, addr, v, cycle, outs);
                self.dirty = true;
            }
            TWBR | TWSR | TWAR | TWDR | TWCR | TWAMR => {
                twi.write(d, *pins, addr, v, cycle, outs);
                self.dirty = true;
            }
            EECR => self.write_eecr(v),
            WDTCSR => self.write_wdtcsr(v),
            _ => d[addr] = v,
        }
        self.flush_outs();
    }

    fn write_eecr(&mut self, v: u8) {
        let old = self.data[EECR];
        let busy = self.ee_busy.is_some();
        let mut new = (old & 0x02) | (v & 0x38);
        if v & 0x04 != 0 {
            self.ee_mpe_until = self.cycle + 4;
            new |= 0x04;
        }
        let addr = usize::from(u16::from_le_bytes([self.data[EEARL], self.data[EEARH]]) & 0x3FF);
        if v & 0x01 != 0 && !busy {
            self.data[EEDR] = self.eeprom[addr];
            self.tick(4);
        }
        if v & 0x02 != 0 && old & 0x04 != 0 && self.cycle <= self.ee_mpe_until && !busy {
            let (cell, edr) = (self.eeprom[addr], self.data[EEDR]);
            // EEPM: 0 erase + write (3.4 ms), 1 erase (1.8 ms), 2 write (1.8 ms).
            let (value, ms) = match v >> 4 & 3 {
                0 => (edr, 3.4),
                1 => (0xFF, 1.8),
                _ => (cell & edr, 1.8),
            };
            self.eeprom[addr] = value;
            self.ee_busy = Some(self.cycle + (ms * 1e-3 * self.clock) as u64);
            new |= 0x02;
            new &= !0x04;
        }
        if self.cycle > self.ee_mpe_until {
            new &= !0x04;
        }
        self.data[EECR] = new;
    }

    fn write_wdtcsr(&mut self, v: u8) {
        let old = self.data[WDTCSR];
        let timed = self.cycle <= self.wdce_until;
        // WDIF is cleared by writing 1.
        let flag = old & 0x80 & !(v & 0x80);
        let mut new = if timed {
            v & 0x7F
        } else {
            // Without the timed sequence only WDIE can change, and WDE only be set.
            (old & 0x2F) | (v & 0x40) | (v & 0x08)
        };
        if v & 0x18 == 0x18 {
            self.wdce_until = self.cycle + 4;
            new = (old & 0x7F) | 0x18;
        } else {
            new &= !0x10;
        }
        self.data[WDTCSR] = new | flag;
        self.arm_watchdog();
    }

    /// The highest-priority interrupt that is flagged and enabled (ignoring SREG.I).
    fn pending_interrupt(&self) -> Option<u8> {
        let d = &self.data;
        // Quick exit: no enabled flag anywhere, and no low-level INT0/1.
        let any = d[EIFR] & d[EIMSK]
            | d[PCIFR] & d[PCICR]
            | d[TIFR0] & d[TIMSK0]
            | d[TIFR1] & d[TIMSK1]
            | d[TIFR2] & d[TIMSK2]
            | d[UCSR0A] & d[UCSR0B] & 0xE0
            | d[SPSR] & d[SPCR] & 0x80
            | d[ADCSRA] & d[ADCSRA] << 1 & 0x10
            | d[TWCR] & d[TWCR] << 7 & 0x80
            | d[EECR] & 0x08
            | d[WDTCSR] & 0x40
            | d[EIMSK] & 3;
        if any == 0 {
            return None;
        }
        let on = |flag: usize, mask: usize, bit: u8| d[flag] & d[mask] & (1 << bit) != 0;
        // INT0/INT1 in low-level mode are pending while the pin is low.
        for k in 0..2u8 {
            let low = d[EICRA] >> (2 * k) & 3 == 0 && !self.pin_level(pin(2, 2 + k as usize));
            if d[EIMSK] >> k & 1 == 1 && (low || d[EIFR] >> k & 1 == 1) {
                return Some(1 + k);
            }
        }
        for k in 0..3 {
            if on(PCIFR, PCICR, k) {
                return Some(3 + k);
            }
        }
        if d[WDTCSR] & 0xC0 == 0xC0 {
            return Some(6);
        }
        for (k, bit) in [(7, 1), (8, 2), (9, 0)] {
            if on(TIFR2, TIMSK2, bit) {
                return Some(k);
            }
        }
        for (k, bit) in [(10, 5), (11, 1), (12, 2), (13, 0)] {
            if on(TIFR1, TIMSK1, bit) {
                return Some(k);
            }
        }
        for (k, bit) in [(14, 1), (15, 2), (16, 0)] {
            if on(TIFR0, TIMSK0, bit) {
                return Some(k);
            }
        }
        if d[SPSR] & d[SPCR] & 0x80 != 0 && d[SPCR] & 0x80 != 0 {
            return Some(17);
        }
        let (a, b) = (d[UCSR0A], d[UCSR0B]);
        for (k, bit) in [(18, 7), (19, 5), (20, 6)] {
            if a & b & (1 << bit) != 0 {
                return Some(k);
            }
        }
        if d[ADCSRA] & 0x18 == 0x18 {
            return Some(21);
        }
        if d[EECR] & 0x08 != 0 && d[EECR] & 0x02 == 0 {
            return Some(22);
        }
        if d[TWCR] & 0x81 == 0x81 {
            return Some(24);
        }
        None
    }

    /// Clear the flags that taking vector `v` clears in hardware.
    fn acknowledge(&mut self, v: u8) {
        let d = &mut self.data;
        match v {
            1 | 2 => d[EIFR] &= !(1 << (v - 1)),
            3..=5 => d[PCIFR] &= !(1 << (v - 3)),
            6 => {
                d[WDTCSR] &= !0x80;
                // Interrupt-and-reset mode: the next timeout resets.
                if d[WDTCSR] & 0x08 != 0 {
                    d[WDTCSR] &= !0x40;
                }
            }
            7 => d[TIFR2] &= !2,
            8 => d[TIFR2] &= !4,
            9 => d[TIFR2] &= !1,
            10 => d[TIFR1] &= !0x20,
            11 => d[TIFR1] &= !2,
            12 => d[TIFR1] &= !4,
            13 => d[TIFR1] &= !1,
            14 => d[TIFR0] &= !2,
            15 => d[TIFR0] &= !4,
            16 => d[TIFR0] &= !1,
            17 => d[SPSR] &= !0x80,
            20 => d[UCSR0A] &= !0x40,
            21 => d[ADCSRA] &= !0x10,
            _ => {}
        }
    }
}
