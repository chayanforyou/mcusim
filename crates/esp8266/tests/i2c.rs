//! Arduino's Wire library (bit-banged open-drain I2C on GPIO4 = SDA and
//! GPIO5 = SCL) against a bit-level memory device at 0x50 in the test.
//! Runs the sketch `tests/firmware/arduino/i2c` (skipped when not built).

mod common;

use common::{pulls_low, sketch, text};
use esp8266::Drive;

const SDA: usize = 4;
const SCL: usize = 5;

#[derive(Debug, PartialEq)]
enum State {
    Idle,
    /// Receiving the address or a data byte.
    Rx,
    /// Sending data to the master.
    Tx,
}

/// An I2C memory device: the first byte written sets its address pointer,
/// further bytes are stored there; reads continue from the pointer.
struct Memory {
    addr: u8,
    mem: [u8; 256],
    ptr: u8,
    ptr_set: bool,
    state: State,
    /// Bit slot in the 9-clock frame.
    n: u8,
    shift: u8,
    is_addr: bool,
    read: bool,
    master_ack: bool,
    /// The device pulls SDA low.
    low: bool,
    /// Address bytes and data bytes seen (ACKed or not).
    seen: Vec<u8>,
}

impl Memory {
    fn new(addr: u8) -> Self {
        Self {
            addr,
            mem: [0; 256],
            ptr: 0,
            ptr_set: false,
            state: State::Idle,
            n: 0,
            shift: 0,
            is_addr: false,
            read: false,
            master_ack: false,
            low: false,
            seen: Vec::new(),
        }
    }

    fn start(&mut self) {
        (self.state, self.n, self.shift, self.is_addr, self.low) = (State::Rx, 0, 0, true, false);
    }

    fn stop(&mut self) {
        (self.state, self.low) = (State::Idle, false);
    }

    /// SCL rises: a bit is sampled (`n` counts the bits of the frame).
    fn scl_rise(&mut self, sda: bool) {
        match self.state {
            State::Rx if self.n < 8 => self.shift = self.shift << 1 | u8::from(sda),
            State::Tx if self.n == 8 => self.master_ack = !sda,
            State::Idle => return,
            _ => {}
        }
        self.n += 1;
    }

    fn load(&mut self) {
        self.shift = self.mem[usize::from(self.ptr)];
        self.ptr = self.ptr.wrapping_add(1);
        self.low = self.shift & 0x80 == 0;
    }

    /// SCL falls: the device sets SDA for the next bit.
    fn scl_fall(&mut self) {
        match (&self.state, self.n) {
            (State::Rx, 8) => {
                let b = self.shift;
                self.seen.push(b);
                if self.is_addr {
                    if b >> 1 != self.addr {
                        return self.stop();
                    }
                    self.read = b & 1 != 0;
                    self.ptr_set &= self.read;
                } else if !self.ptr_set {
                    (self.ptr, self.ptr_set) = (b, true);
                } else {
                    self.mem[usize::from(self.ptr)] = b;
                    self.ptr = self.ptr.wrapping_add(1);
                }
                self.low = true; // ACK
            }
            (State::Rx, 9) => {
                (self.n, self.shift, self.low) = (0, 0, false);
                if std::mem::take(&mut self.is_addr) && self.read {
                    self.state = State::Tx;
                    self.load();
                }
            }
            (State::Tx, n @ 1..=7) => self.low = self.shift >> (7 - n) & 1 == 0,
            (State::Tx, 8) => self.low = false,
            (State::Tx, 9) if self.master_ack => {
                self.n = 0;
                self.load();
            }
            (State::Tx, 9) => self.stop(),
            _ => {}
        }
    }
}

#[test]
fn arduino_wire_talks_to_an_i2c_memory() {
    let Some(mut chip) = sketch("i2c") else {
        return;
    };
    let mut dev = Memory::new(0x50);
    let (mut sda, mut scl) = (true, true);
    let (mut m_sda, mut m_scl) = (false, false); // the master pulls low
    let mut scl_falls = Vec::new();
    let mut active = false;
    while !text(&chip).contains("absent 2\n") && chip.time() < 1.0 {
        // Fine slices once the bus is in use, so the device answers in time.
        let dt = if active { 1e-6 } else { 20e-6 };
        chip.run_until(chip.time() + dt);
        assert_eq!(chip.halted(), None);
        for e in chip.take_events() {
            match e.pin {
                SDA => m_sda = pulls_low(e.drive),
                SCL => m_scl = pulls_low(e.drive),
                _ => continue,
            }
            active = true;
            let (nsda, nscl) = (!(m_sda || dev.low), !m_scl);
            if nscl && sda != nsda {
                if nsda {
                    dev.stop();
                } else {
                    dev.start();
                }
            }
            if nscl && !scl {
                dev.scl_rise(nsda);
            } else if !nscl && scl {
                scl_falls.push(e.time);
                dev.scl_fall();
            }
            (sda, scl) = (!(m_sda || dev.low), nscl);
        }
        sda = !(m_sda || dev.low);
        chip.set_input(SDA, Some(sda));
        chip.set_input(SCL, Some(scl));
    }
    let out = text(&chip);
    assert!(
        out.contains("write 0\nread 0 2 a5 3c\r\nabsent 2\n"),
        "{out:?}"
    );
    // Write: address, pointer, two bytes. Read: address, pointer, address
    // (read) after the repeated start. Probe: 0x51 (not acknowledged).
    assert_eq!(
        dev.seen,
        [0xa0, 0x10, 0xa5, 0x3c, 0xa0, 0x10, 0xa1, 0xa2],
        "{:x?}",
        dev.seen
    );
    assert_eq!(dev.mem[0x10..0x12], [0xa5, 0x3c]);
    // SCL frequency within bytes (the core's default 100 kHz).
    let mut periods: Vec<f64> = scl_falls
        .windows(2)
        .map(|w| w[1] - w[0])
        .filter(|&p| p < 20e-6)
        .collect();
    periods.sort_by(f64::total_cmp);
    let khz = 1e-3 / periods[periods.len() / 2];
    eprintln!("SCL {khz:.1} kHz (median of {} periods)", periods.len());
    assert!((80.0..=120.0).contains(&khz), "SCL {khz} kHz");
    assert!(chip.drives()[SDA] != Drive::Low);
}
