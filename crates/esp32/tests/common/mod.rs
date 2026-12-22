//! A bit-level I2C slave for the tests: a 256-byte memory at `address`
//! (the first byte written sets the pointer, more bytes are stored from
//! there, reads return memory from the pointer). It never stretches SCL.
//! Every byte on the bus is logged, so with an address nobody uses it is a
//! bus monitor.

// Each test file uses its own part of this.
#![allow(dead_code)]

use esp32::{Drive, Esp32, PinEvent};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    Address,
    Write {
        first: bool,
    },
    /// The ACK clock of a read address: sending starts after it.
    ReadAck,
    Send,
}

#[derive(Debug)]
pub struct Slave {
    address: u8,
    pub mem: [u8; 256],
    ptr: u8,
    phase: Phase,
    /// Clocks of the current byte (9 with its ACK).
    n: u8,
    /// The byte coming in on SDA, and the one being sent.
    byte: u8,
    tx: u8,
    acked: bool,
    scl: bool,
    sda: bool,
    /// Pulling SDA low.
    pub out: bool,
    /// The bytes of each transfer (from a START or repeated START), with
    /// their ACK.
    pub log: Vec<Vec<(u8, bool)>>,
}

impl Slave {
    pub fn new(address: u8) -> Self {
        Self {
            address,
            mem: [0; 256],
            ptr: 0,
            phase: Phase::Idle,
            n: 0,
            byte: 0,
            tx: 0,
            acked: false,
            scl: true,
            sda: true,
            out: false,
            log: Vec::new(),
        }
    }

    pub fn idle(&self) -> bool {
        self.phase == Phase::Idle
    }

    /// The bus lines are now `scl`, `sda`.
    pub fn bus(&mut self, scl: bool, sda: bool) {
        let (rise, fall) = (scl && !self.scl, !scl && self.scl);
        if scl && self.scl && sda != self.sda {
            // START or STOP.
            (self.phase, self.n, self.byte, self.out) = (Phase::Idle, 0, 0, false);
            if !sda {
                self.phase = Phase::Address;
                self.log.push(Vec::new());
            }
        } else if rise {
            if self.n < 8 {
                self.byte = self.byte << 1 | u8::from(sda);
            } else if self.n == 8 {
                self.acked = !sda;
                if let Some(t) = self.log.last_mut() {
                    t.push((self.byte, self.acked));
                }
            }
            self.n += 1;
        } else if fall {
            self.clock_low();
        }
        (self.scl, self.sda) = (scl, sda);
    }

    /// SCL went low after clock `n`: set SDA for the next clock.
    fn clock_low(&mut self) {
        match (self.phase, self.n) {
            (Phase::Send, 0..=7) => self.out = self.tx >> (7 - self.n) & 1 == 0,
            (Phase::Send, 8) => self.out = false,
            (Phase::Send, _) => {
                if self.acked {
                    self.load();
                } else {
                    (self.phase, self.n, self.out) = (Phase::Idle, 0, false);
                }
            }
            (Phase::Address, 8) => {
                self.out = self.byte >> 1 == self.address;
                self.phase = match (self.out, self.byte & 1 != 0) {
                    (false, _) => Phase::Idle,
                    (true, false) => Phase::Write { first: true },
                    (true, true) => Phase::ReadAck,
                };
            }
            (Phase::Write { first }, 8) => {
                if first {
                    self.ptr = self.byte;
                } else {
                    self.mem[self.ptr as usize] = self.byte;
                    self.ptr = self.ptr.wrapping_add(1);
                }
                self.phase = Phase::Write { first: false };
                self.out = true;
            }
            (Phase::ReadAck, 9) => {
                self.phase = Phase::Send;
                self.load();
            }
            (_, 9) => (self.n, self.byte, self.out) = (0, 0, false),
            _ => {}
        }
    }

    /// Start sending the byte at the pointer.
    fn load(&mut self) {
        self.tx = self.mem[self.ptr as usize];
        self.ptr = self.ptr.wrapping_add(1);
        (self.n, self.byte) = (0, 0);
        self.out = self.tx & 0x80 == 0;
    }
}

/// An I2C bus with pull-ups between `chip` (SCL on pin `scl`, SDA on `sda`)
/// and `slave`.
pub struct Bus {
    scl: usize,
    sda: usize,
    /// Whether the chip pulls each line low.
    low: [bool; 2],
    /// All chip pin events seen.
    pub events: Vec<PinEvent>,
}

impl Bus {
    pub fn new(scl: usize, sda: usize) -> Self {
        Self {
            scl,
            sda,
            low: [false; 2],
            events: Vec::new(),
        }
    }

    /// Run `chip` to `t`, then replay its pin changes to `slave` and give
    /// the chip the slave's SDA (the slave answers at the end of a step).
    pub fn run(&mut self, chip: &mut Esp32, slave: &mut Slave, t: f64) {
        chip.run_until(t);
        for e in chip.take_events() {
            self.replay(e, slave);
        }
        // SCL is left to the pull-up: the slave never stretches it.
        chip.set_input(self.sda, Some(!slave.out));
    }

    /// Give `slave` the chip's pin change `e`.
    fn replay(&mut self, e: PinEvent, slave: &mut Slave) {
        if let Some(k) = [self.scl, self.sda].iter().position(|&p| p == e.pin) {
            self.low[k] = e.drive == Drive::Low;
            slave.bus(!self.low[0], !self.low[1] && !slave.out);
        }
        self.events.push(e);
    }

    /// Whether the bus is in use: a line is low or a transfer is open.
    pub fn busy(&self, slave: &Slave) -> bool {
        self.low.contains(&true) || slave.out || !slave.idle()
    }

    /// Times (s) SCL was released.
    pub fn scl_rises(&self) -> Vec<f64> {
        let mut low = false;
        let mut rises = Vec::new();
        for e in self.events.iter().filter(|e| e.pin == self.scl) {
            if low && e.drive != Drive::Low {
                rises.push(e.time);
            }
            low = e.drive == Drive::Low;
        }
        rises
    }
}

/// The transfers a chip made on SCL `scl` / SDA `sda` with nobody answering,
/// from its pin changes `events`.
pub fn transfers(events: &[PinEvent], scl: usize, sda: usize) -> Vec<Vec<(u8, bool)>> {
    let (mut bus, mut monitor) = (Bus::new(scl, sda), Slave::new(0xff));
    for &e in events {
        bus.replay(e, &mut monitor);
    }
    monitor.log
}
