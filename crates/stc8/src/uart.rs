//! UART1: shift register mode 0, 8-bit mode 1, 9-bit modes 2 and 3.

use std::collections::VecDeque;

use crate::chip::Stc8;
use crate::pins::{P30, P31, P32, P33, P54, P55};
use crate::regs::*;

const RI: u8 = 0x01;
const TI: u8 = 0x02;
const RB8: u8 = 0x04;
const TB8: u8 = 0x08;
const REN: u8 = 0x10;
const SM2: u8 = 0x20;
const SM0: u8 = 0x80;

/// A frame on its way: `bits` counts the bits still to come.
#[derive(Clone, Copy, Debug)]
struct Frame {
    shift: u16,
    bits: u8,
    /// Clocks to the next bit (sent) or to the next sample (received).
    left: u32,
}

/// A mode 0 transfer, in half periods of the shift clock.
#[derive(Clone, Copy, Debug)]
struct Shift {
    byte: u8,
    halves: u8,
    left: u8,
    receive: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct Uart {
    tx: Option<Frame>,
    /// The byte in `tx`, for the log.
    sending: u8,
    /// Written while a frame is still being sent.
    next: Option<u8>,
    rx: Option<Frame>,
    shift: Option<Shift>,
    /// Line levels asked for.
    pub txd: bool,
    pub rxd_out: bool,
    /// Receive buffer (SBUF).
    pub received: u8,
    /// Frame error (SCON.7 while PCON.SMOD0 is set).
    frame_error: bool,
    /// Bytes sent, with the time of their last data bit's end.
    pub log: Vec<(u64, u8)>,
    /// Bytes from the serial console, and the clocks until the first arrives.
    console: VecDeque<u8>,
    console_left: u32,
}

impl Default for Uart {
    fn default() -> Self {
        Self {
            tx: None,
            sending: 0,
            next: None,
            rx: None,
            shift: None,
            txd: true,
            rxd_out: true,
            received: 0,
            frame_error: false,
            log: Vec::new(),
            console: VecDeque::new(),
            console_left: 0,
        }
    }
}

impl Uart {
    /// Start over, keeping what the console sent and saw.
    pub fn reset(&mut self) {
        *self = Self {
            log: std::mem::take(&mut self.log),
            console: std::mem::take(&mut self.console),
            ..Self::default()
        };
    }
}

impl Stc8 {
    fn serial_mode(&self) -> u8 {
        let v = self.sfr(SCON);
        v >> 7 << 1 | v >> 6 & 1
    }

    /// (RxD, TxD) pins by P_SW1.S1_S.
    pub(crate) fn uart_pins(&self) -> (Option<usize>, Option<usize>) {
        match self.sfr(P_SW1) >> 6 {
            0 => (Some(P30), Some(P31)),
            1 => (Some(P32), Some(P33)),
            2 => (Some(P54), Some(P55)),
            _ => (None, None),
        }
    }

    pub(crate) fn read_scon(&self) -> u8 {
        let v = self.sfr(SCON);
        if self.sfr(PCON) & 0x40 != 0 {
            v & !SM0 | u8::from(self.uart.frame_error) << 7
        } else {
            v
        }
    }

    /// SCON.7 is the frame error flag while PCON.SMOD0 is set, else SM0.
    pub(crate) fn write_scon(&mut self, v: u8) {
        if self.sfr(PCON) & 0x40 != 0 {
            self.uart.frame_error = v & SM0 != 0;
            self.put(SCON, self.sfr(SCON) & SM0 | v & !SM0);
        } else {
            self.put(SCON, v);
        }
        self.start_shift_in();
    }

    /// Clocks per bit in modes 1–3, if the baud rate generator runs.
    fn bit_clocks(&self) -> Option<u32> {
        let smod = self.sfr(PCON) >> 7;
        if self.serial_mode() == 2 {
            return Some(64 >> smod);
        }
        let k = if self.sfr(AUXR) & 1 != 0 { 2 } else { 1 };
        if !self.timer_on(k) || self.timer_external(k) {
            return None;
        }
        let reload = u32::from(self.timers.reload[k]);
        let overflow = match self.timer_mode(k) {
            0 => (0x10000 - reload) * 4,
            1 => 0x10000 * 4,
            _ => (0x100 - (reload >> 8)) * (32 >> smod),
        };
        Some(overflow * u32::from(self.timer_clocks(k)))
    }

    /// A write to SBUF.
    pub(crate) fn send(&mut self, byte: u8) {
        if self.serial_mode() == 0 {
            self.uart.shift = Some(Shift {
                byte,
                halves: 16,
                left: self.shift_half(),
                receive: false,
            });
            self.drive_shift();
        } else if self.uart.tx.is_some() {
            self.uart.next = Some(byte);
        } else {
            self.start_frame(byte);
        }
    }

    fn start_frame(&mut self, byte: u8) {
        let nine = self.serial_mode() >= 2;
        let ninth = self.sfr(SCON) & TB8 != 0;
        // Start bit, data, the ninth bit, stop bit.
        let stops = if nine {
            0x400 | u16::from(ninth) << 9
        } else {
            0x200
        };
        self.uart.sending = byte;
        self.uart.tx = Some(Frame {
            shift: stops | u16::from(byte) << 1,
            bits: if nine { 11 } else { 10 },
            left: 0,
        });
        self.uart.txd = false;
        self.refresh();
    }

    pub(crate) fn skip_uart(&mut self, n: u32) {
        let sending = self.bit_clocks().is_some();
        let u = &mut self.uart;
        if let Some(s) = &mut u.shift {
            s.left -= n as u8;
        }
        if let Some(f) = u.tx.as_mut().filter(|_| sending) {
            f.left += n;
        }
        if let Some(f) = &mut u.rx {
            f.left -= n;
        }
        u.console_left = u.console_left.saturating_sub(n);
    }

    /// Clocks to the next bit sent, sampled or fed in.
    pub(crate) fn uart_due(&self) -> u32 {
        let u = &self.uart;
        let shift = u.shift.map_or(u32::MAX, |s| s.left.into());
        let tx = match (u.tx, self.bit_clocks()) {
            (Some(f), Some(bit)) => bit.saturating_sub(f.left).max(1),
            _ => u32::MAX,
        };
        let rx = u.rx.map_or(u32::MAX, |f| f.left.max(1));
        let console = if u.console.is_empty() || !self.takes_console() {
            u32::MAX
        } else {
            u.console_left.max(1)
        };
        shift.min(tx).min(rx).min(console)
    }

    /// Whether the program can take a console byte.
    fn takes_console(&self) -> bool {
        self.sfr(SCON) & (REN | RI) == REN && self.serial_mode() != 0
    }

    pub(crate) fn tick_uart(&mut self) {
        if self.uart.shift.is_some() {
            self.tick_shift();
        }
        if let Some(f) = self.uart.tx {
            self.tick_tx(f);
        }
        if let Some(f) = self.uart.rx {
            self.tick_rx(f);
        }
        if !self.uart.console.is_empty() {
            self.tick_console();
        }
    }

    fn tick_tx(&mut self, mut f: Frame) {
        let Some(bit) = self.bit_clocks() else {
            return;
        };
        f.left += 1;
        if f.left >= bit {
            f.left = 0;
            f.shift >>= 1;
            f.bits -= 1;
            if f.bits == 0 {
                self.uart.tx = None;
                if let Some(b) = self.uart.next.take() {
                    self.start_frame(b);
                }
                return;
            }
            let level = f.shift & 1 != 0;
            if f.bits == 1 {
                self.raise(SCON, TI);
                self.uart.log.push((self.now, self.uart.sending));
            }
            if level != self.uart.txd {
                self.uart.txd = level;
                self.refresh();
            }
        }
        self.uart.tx = Some(f);
    }

    /// A falling edge on RxD starts a frame.
    pub(crate) fn uart_edge(&mut self, pin: usize, rising: bool) {
        if rising || Some(pin) != self.uart_pins().0 || self.uart.rx.is_some() {
            return;
        }
        if self.sfr(SCON) & REN == 0 || self.serial_mode() == 0 {
            return;
        }
        if let Some(bit) = self.bit_clocks() {
            self.uart.rx = Some(Frame {
                shift: 0,
                bits: if self.serial_mode() >= 2 { 11 } else { 10 },
                left: bit / 2,
            });
        }
    }

    /// Sample each bit in its middle.
    fn tick_rx(&mut self, mut f: Frame) {
        if f.left > 1 {
            f.left -= 1;
            self.uart.rx = Some(f);
            return;
        }
        let level = self.uart_pins().0.is_some_and(|k| self.levels[k]);
        let nine = self.serial_mode() >= 2;
        let total = if nine { 11 } else { 10 };
        let Some(bit) = self.bit_clocks().filter(|_| f.bits < total || !level) else {
            // A glitch, not a start bit (or no baud rate any more).
            self.uart.rx = None;
            return;
        };
        f.shift |= u16::from(level) << (total - f.bits);
        f.bits -= 1;
        f.left = bit;
        if f.bits > 0 {
            self.uart.rx = Some(f);
            return;
        }
        self.uart.rx = None;
        let ninth = if nine { f.shift >> 9 & 1 == 1 } else { level };
        self.receive((f.shift >> 1) as u8, ninth, level);
    }

    /// A whole frame arrived; `ninth` is the ninth bit or, in mode 1, the
    /// stop bit.
    fn receive(&mut self, byte: u8, ninth: bool, stop: bool) {
        let scon = self.sfr(SCON);
        let nine = self.serial_mode() >= 2;
        let (address, mask) = (self.sfr(SADDR), self.sfr(SADEN));
        // SM2: only frames with the ninth bit set, and (9-bit modes) with
        // this chip's address or the broadcast one.
        let mine = (byte ^ address) & mask == 0 || byte == address | mask;
        let wanted = scon & SM2 == 0 || ninth && (!nine || mine);
        if scon & RI != 0 || !wanted {
            return;
        }
        self.uart.frame_error = !stop;
        self.uart.received = byte;
        self.put(SCON, scon & !RB8 | RI | if ninth { RB8 } else { 0 });
    }

    /// Bytes for the receiver from the serial console.
    pub fn send_serial(&mut self, bytes: &[u8]) {
        self.settle();
        self.uart.console.extend(bytes);
    }

    /// Console bytes arrive one frame time apart, once the program can
    /// take them.
    fn tick_console(&mut self) {
        self.uart.console_left = self.uart.console_left.saturating_sub(1);
        if self.uart.console_left > 0 || !self.takes_console() {
            return;
        }
        if let Some(bit) = self.bit_clocks() {
            if let Some(b) = self.uart.console.pop_front() {
                self.receive(b, true, true);
                self.uart.console_left = bit * 10;
            }
        }
    }

    /// Half a mode 0 clock period: SYSclk/12, or SYSclk/2 with UART_M0x6.
    fn shift_half(&self) -> u8 {
        if self.sfr(AUXR) & 0x20 != 0 {
            1
        } else {
            6
        }
    }

    /// Mode 0 receives as soon as REN is set and RI clear.
    pub(crate) fn start_shift_in(&mut self) {
        if self.serial_mode() == 0
            && self.sfr(SCON) & (REN | RI) == REN
            && self.uart.shift.is_none()
        {
            self.uart.shift = Some(Shift {
                byte: 0,
                halves: 16,
                left: self.shift_half(),
                receive: true,
            });
            self.drive_shift();
        }
    }

    /// Mode 0 lines: the clock on TxD, low then high in each bit; data,
    /// LSB first, on RxD.
    fn drive_shift(&mut self) {
        let (clock, data) = match self.uart.shift {
            Some(s) => (s.halves % 2 == 1, s.receive || s.byte & 1 != 0),
            None => (true, true),
        };
        self.uart.txd = clock;
        self.uart.rxd_out = data;
        self.refresh();
    }

    fn tick_shift(&mut self) {
        let half = self.shift_half();
        let input = self.uart_pins().0.is_some_and(|k| self.levels[k]);
        let Some(s) = self.uart.shift.as_mut() else {
            return;
        };
        s.left -= 1;
        if s.left > 0 {
            return;
        }
        s.left = half;
        s.halves -= 1;
        // The bit ends with its second half; input is taken at the rising
        // clock edge.
        if s.receive && s.halves % 2 == 1 {
            s.byte = s.byte >> 1 | u8::from(input) << 7;
        } else if !s.receive && s.halves % 2 == 0 {
            s.byte >>= 1;
        }
        if s.halves == 0 {
            let s = *s;
            self.uart.shift = None;
            if s.receive {
                self.uart.received = s.byte;
                self.raise(SCON, RI);
            } else {
                self.raise(SCON, TI);
            }
        }
        self.drive_shift();
    }
}
