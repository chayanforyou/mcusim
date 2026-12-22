//! TWI (I²C, datasheet chapter 22): master and slave at bit level on the
//! open-drain lines SDA (PC4) and SCL (PC5).
//!
//! The lines are wired-AND in the circuit: the TWI only pulls them low or
//! releases them, and reads them back as inputs. The master waits for SCL
//! to read high before timing its high phase (clock stretching) and loses
//! arbitration when it releases SDA but reads it low. Status codes follow
//! the datasheet's tables 22-2 to 22-5.

use crate::mcu::{pin, Outs};
use crate::regs::*;
use std::collections::VecDeque;

const SDA: u8 = pin(1, 4);
const SCL: u8 = pin(1, 5);

const TWINT: u8 = 0x80;
const TWEA: u8 = 0x40;
const TWSTA: u8 = 0x20;
const TWSTO: u8 = 0x10;
const TWWC: u8 = 0x08;
const TWEN: u8 = 0x04;

/// One master micro-operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Micro {
    /// Pull SDA low (true) or release it.
    Sda(bool),
    Scl(bool),
    /// Wait this many cycles.
    Wait(u64),
    /// Wait until SCL reads high (a slave may stretch the clock).
    SclHigh,
    /// Read SDA into the shift register.
    Sample,
    /// Lose arbitration if SDA is released but reads low.
    Arbitrate,
    /// The operation is finished.
    Done(Finish),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Finish {
    Start { repeated: bool },
    Address { read: bool },
    Sent,
    Received { ack: bool },
    Stop { then_start: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Slave {
    Idle,
    /// Receiving the address byte, `n` bits so far.
    Address(u8),
    /// The ACK clock of an address; `read` = SLA+R.
    AddressAck {
        read: bool,
    },
    /// Waiting for the CPU (TWINT set, SCL held low), then going on.
    Hold(Resume),
    Receive(u8),
    ReceiveAck,
    Transmit(u8),
    /// Master's ACK clock after a transmitted byte.
    TransmitAck,
}

/// What the slave does once the CPU clears TWINT.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Resume {
    /// Receive an address (after a repeated START).
    Address,
    Receive,
    Transmit,
}

#[derive(Debug, Clone)]
pub(crate) struct Twi {
    micro: VecDeque<Micro>,
    next: u64,
    /// We own the bus as master (between our START and STOP).
    master: bool,
    reading: bool,
    shift: u8,
    bits: u8,
    pull_sda: bool,
    pull_scl: bool,
    slave: Slave,
    acked: bool,
}

impl Default for Twi {
    fn default() -> Self {
        Self {
            micro: VecDeque::new(),
            next: 0,
            master: false,
            reading: false,
            shift: 0,
            bits: 0,
            pull_sda: false,
            pull_scl: false,
            slave: Slave::Idle,
            acked: false,
        }
    }
}

fn high(pins: u32, p: u8) -> bool {
    pins >> p & 1 == 1
}

impl Twi {
    /// Power-on values.
    pub fn reset_regs(d: &mut [u8]) {
        d[TWSR] = 0xF8;
        d[TWDR] = 0xFF;
        d[TWAR] = 0xFE;
    }

    /// Does the TWI pull pin `p` low (`Some(true)`), release it
    /// (`Some(false)`), or not own it (`None`)?
    pub fn pulls(&self, d: &[u8], p: u8) -> Option<bool> {
        if d[TWCR] & TWEN == 0 {
            return None;
        }
        match p {
            SDA => Some(self.pull_sda),
            SCL => Some(self.pull_scl),
            _ => None,
        }
    }

    fn half_period(d: &[u8]) -> u64 {
        let ps = 1u64 << (2 * (d[TWSR] & 3));
        8 + u64::from(d[TWBR]) * ps
    }

    fn set_sda(&mut self, v: bool, cycle: u64, outs: &mut Outs) {
        if self.pull_sda != v {
            self.pull_sda = v;
            outs.mark(cycle, SDA);
        }
    }

    fn set_scl(&mut self, v: bool, cycle: u64, outs: &mut Outs) {
        if self.pull_scl != v {
            self.pull_scl = v;
            outs.mark(cycle, SCL);
        }
    }

    fn interrupt(d: &mut [u8], status: u8) {
        d[TWSR] = status | (d[TWSR] & 3);
        d[TWCR] |= TWINT;
    }

    /// Queue one clocked bit: SDA set during SCL low, then an SCL high phase.
    fn clock_bit(&mut self, h: u64, sda: Option<bool>, sample: bool, arbitrate: bool) {
        let q = &mut self.micro;
        q.push_back(Micro::Wait(h / 2));
        if let Some(v) = sda {
            q.push_back(Micro::Sda(v));
        }
        q.push_back(Micro::Wait(h - h / 2));
        q.push_back(Micro::Scl(false));
        q.push_back(Micro::SclHigh);
        if arbitrate {
            q.push_back(Micro::Arbitrate);
        }
        if sample {
            q.push_back(Micro::Sample);
        }
        q.push_back(Micro::Wait(h));
        q.push_back(Micro::Scl(true));
    }

    /// Plan the master action the CPU asked for by clearing TWINT.
    fn command(&mut self, d: &mut [u8], pins: u32, cycle: u64) {
        let c = d[TWCR];
        let h = Self::half_period(d);
        self.micro.clear();
        self.next = cycle;
        if c & TWSTO != 0 && self.master {
            // STOP: SDA low during SCL low, release SCL, then SDA.
            self.micro.extend([
                Micro::Wait(h / 2),
                Micro::Sda(true),
                Micro::Wait(h - h / 2),
                Micro::Scl(false),
                Micro::SclHigh,
                Micro::Wait(h),
                Micro::Sda(false),
                Micro::Done(Finish::Stop {
                    then_start: c & TWSTA != 0,
                }),
            ]);
        } else if c & TWSTA != 0 {
            self.plan_start(h);
        } else if self.master && self.reading {
            self.shift = 0;
            self.bits = 0;
            for _ in 0..8 {
                self.clock_bit(h, Some(false), true, false);
            }
            let ack = c & TWEA != 0;
            self.clock_bit(h, Some(ack), false, false);
            self.micro.push_back(Micro::Done(Finish::Received { ack }));
        } else if self.master {
            self.plan_byte(d, h, false);
        } else {
            // Slave: release the stretched clock and carry on.
            self.slave_resume(d, pins, cycle);
        }
    }

    fn plan_start(&mut self, h: u64) {
        let repeated = self.master;
        if repeated {
            // From SCL low: release SDA, release SCL, then START.
            self.micro.extend([
                Micro::Wait(h / 2),
                Micro::Sda(false),
                Micro::Wait(h - h / 2),
                Micro::Scl(false),
                Micro::SclHigh,
                Micro::Wait(h),
            ]);
        }
        self.micro.extend([
            Micro::Sda(true),
            Micro::Wait(h),
            Micro::Scl(true),
            Micro::Done(Finish::Start { repeated }),
        ]);
    }

    /// Send TWDR: the address after a START, else a data byte.
    fn plan_byte(&mut self, d: &[u8], h: u64, address: bool) {
        let byte = d[TWDR];
        for k in (0..8).rev() {
            let one = byte >> k & 1 == 1;
            self.clock_bit(h, Some(!one), false, one);
        }
        self.clock_bit(h, Some(false), true, false); // ACK clock
        self.shift = 0;
        self.bits = 0;
        self.micro.push_back(Micro::Done(if address {
            Finish::Address {
                read: byte & 1 == 1,
            }
        } else {
            Finish::Sent
        }));
    }

    /// Run master micro-operations over `(from, to]`.
    pub fn tick(&mut self, d: &mut [u8], pins: u32, from: u64, to: u64, outs: &mut Outs) {
        if d[TWCR] & TWEN == 0 {
            return;
        }
        while let Some(&m) = self.micro.front() {
            if self.next > to {
                return;
            }
            let at = self.next;
            match m {
                Micro::Sda(v) => self.set_sda(v, at, outs),
                Micro::Scl(v) => self.set_scl(v, at, outs),
                Micro::Wait(n) => {
                    self.micro.pop_front();
                    self.next += n;
                    continue;
                }
                Micro::SclHigh => {
                    if !high(pins, SCL) {
                        self.next = to + 1; // check again later
                        return;
                    }
                    self.next = at.max(from);
                }
                Micro::Sample => {
                    self.shift = self.shift << 1 | u8::from(high(pins, SDA));
                    self.bits += 1;
                }
                Micro::Arbitrate => {
                    if !high(pins, SDA) {
                        // Lost: release both lines and report.
                        self.micro.clear();
                        self.set_sda(false, at, outs);
                        self.set_scl(false, at, outs);
                        self.master = false;
                        Self::interrupt(d, 0x38);
                        return;
                    }
                }
                Micro::Done(f) => {
                    self.micro.pop_front();
                    self.finish(d, f, at);
                    continue;
                }
            }
            self.micro.pop_front();
        }
    }

    fn finish(&mut self, d: &mut [u8], f: Finish, at: u64) {
        match f {
            Finish::Start { repeated } => {
                self.master = true;
                self.reading = false;
                Self::interrupt(d, if repeated { 0x10 } else { 0x08 });
            }
            Finish::Address { read } => {
                let ack = self.shift & 1 == 0;
                self.reading = read;
                Self::interrupt(
                    d,
                    match (read, ack) {
                        (false, true) => 0x18,
                        (false, false) => 0x20,
                        (true, true) => 0x40,
                        (true, false) => 0x48,
                    },
                );
            }
            Finish::Sent => {
                let ack = self.shift & 1 == 0;
                Self::interrupt(d, if ack { 0x28 } else { 0x30 });
            }
            Finish::Received { ack } => {
                d[TWDR] = self.shift;
                Self::interrupt(d, if ack { 0x50 } else { 0x58 });
            }
            Finish::Stop { then_start } => {
                self.master = false;
                d[TWCR] &= !TWSTO;
                d[TWSR] = 0xF8 | (d[TWSR] & 3);
                if then_start {
                    self.next = at;
                    self.plan_start(Self::half_period(d));
                }
            }
        }
    }

    /// Is `byte` (SLA+R/W) our slave address or an accepted general call?
    fn addressed(d: &[u8], byte: u8) -> bool {
        let mask = !(d[TWAMR] >> 1);
        if byte >> 1 == 0 {
            return d[TWAR] & 1 != 0 && byte & 1 == 0;
        }
        (byte >> 1 & mask) == (d[TWAR] >> 1 & mask)
    }

    /// An input pin changed: the slave follows the bus.
    pub fn pin_changed(&mut self, d: &mut [u8], pins: u32, p: u8, cycle: u64, outs: &mut Outs) {
        if d[TWCR] & TWEN == 0 || (p != SDA && p != SCL) || self.master {
            return;
        }
        let (sda, scl) = (high(pins, SDA), high(pins, SCL));
        if p == SDA && scl {
            if !sda {
                // START (or repeated START, reported while addressed as a
                // receiver; the clock is held until the CPU has seen it).
                self.shift = 0;
                if matches!(self.slave, Slave::Receive(_) | Slave::ReceiveAck) {
                    self.hold(d, 0xA0, Resume::Address, cycle, outs);
                } else {
                    self.slave = Slave::Address(0);
                }
            } else {
                // STOP.
                if matches!(self.slave, Slave::Receive(_) | Slave::ReceiveAck) {
                    Self::interrupt(d, 0xA0);
                }
                self.slave = Slave::Idle;
                self.set_sda(false, cycle, outs);
            }
            return;
        }
        if p != SCL {
            return;
        }
        if scl {
            // Rising SCL: sample.
            match self.slave {
                Slave::Address(n) | Slave::Receive(n) if n < 8 => {
                    self.shift = self.shift << 1 | u8::from(sda);
                    let n = n + 1;
                    self.slave = if matches!(self.slave, Slave::Address(_)) {
                        Slave::Address(n)
                    } else {
                        Slave::Receive(n)
                    };
                }
                Slave::TransmitAck => self.acked = !sda,
                _ => {}
            }
            return;
        }
        // Falling SCL: drive.
        match self.slave {
            Slave::Address(8) => {
                if d[TWCR] & TWEA != 0 && Self::addressed(d, self.shift) {
                    self.set_sda(true, cycle, outs);
                    self.slave = Slave::AddressAck {
                        read: self.shift & 1 == 1,
                    };
                } else {
                    self.slave = Slave::Idle;
                }
            }
            Slave::AddressAck { read } => {
                self.set_sda(false, cycle, outs);
                let (status, then) = if read {
                    (0xA8, Resume::Transmit)
                } else {
                    (0x60, Resume::Receive)
                };
                self.hold(d, status, then, cycle, outs);
            }
            Slave::Receive(8) => {
                let ack = d[TWCR] & TWEA != 0;
                d[TWDR] = self.shift;
                self.acked = ack;
                self.set_sda(ack, cycle, outs);
                self.slave = Slave::ReceiveAck;
            }
            Slave::ReceiveAck => {
                self.set_sda(false, cycle, outs);
                let status = if self.acked { 0x80 } else { 0x88 };
                self.hold(d, status, Resume::Receive, cycle, outs);
            }
            Slave::Transmit(n) if n < 8 => {
                let bit = d[TWDR] >> (7 - n) & 1 == 1;
                self.set_sda(!bit, cycle, outs);
                self.slave = Slave::Transmit(n + 1);
            }
            Slave::Transmit(_) => {
                self.set_sda(false, cycle, outs); // release for the master's ACK
                self.slave = Slave::TransmitAck;
            }
            Slave::TransmitAck => {
                if self.acked {
                    self.hold(d, 0xB8, Resume::Transmit, cycle, outs);
                } else {
                    Self::interrupt(d, 0xC0);
                    self.slave = Slave::Idle;
                }
            }
            _ => {}
        }
    }

    /// Set TWINT with `status` and stretch SCL until the CPU clears it.
    fn hold(&mut self, d: &mut [u8], status: u8, then: Resume, cycle: u64, outs: &mut Outs) {
        Self::interrupt(d, status);
        self.set_scl(true, cycle, outs);
        self.slave = Slave::Hold(then);
    }

    fn slave_resume(&mut self, d: &mut [u8], _pins: u32, cycle: u64) {
        let Slave::Hold(then) = self.slave else {
            return;
        };
        self.shift = 0;
        self.slave = match then {
            Resume::Address => Slave::Address(0),
            Resume::Receive => Slave::Receive(0),
            Resume::Transmit => {
                // The first data bit goes on SDA while SCL is still low.
                self.pull_sda = d[TWDR] & 0x80 == 0;
                Slave::Transmit(1)
            }
        };
        self.pull_scl = false;
        self.next = cycle;
    }

    /// A CPU write to a TWI register.
    pub fn write(&mut self, d: &mut [u8], pins: u32, a: usize, v: u8, cycle: u64, outs: &mut Outs) {
        match a {
            TWCR => {
                let old = d[TWCR];
                let clear = v & TWINT != 0;
                d[TWCR] =
                    (v & !(TWINT | TWWC)) | (old & TWWC) | if clear { 0 } else { old & TWINT };
                if v & TWEN == 0 {
                    *self = Self::default();
                    return;
                }
                if clear {
                    d[TWCR] &= !TWWC;
                    let (sda, scl) = (self.pull_sda, self.pull_scl);
                    let address = self.master && !self.reading && d[TWSR] & 0xF8 <= 0x10;
                    if address && v & (TWSTA | TWSTO) == 0 {
                        self.micro.clear();
                        self.next = cycle;
                        self.plan_byte(d, Self::half_period(d), true);
                    } else {
                        self.command(d, pins, cycle);
                    }
                    if (sda, scl) != (self.pull_sda, self.pull_scl) {
                        outs.mark(cycle, SDA);
                        outs.mark(cycle, SCL);
                    }
                }
            }
            TWDR => {
                if d[TWCR] & TWINT == 0 && d[TWCR] & TWEN != 0 {
                    d[TWCR] |= TWWC;
                } else {
                    d[TWDR] = v;
                }
            }
            TWSR => d[TWSR] = (d[TWSR] & 0xF8) | (v & 3),
            _ => d[a] = v,
        }
    }
}
