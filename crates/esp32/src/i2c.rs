//! An I2C controller (I2C0 / I2C1; ESP32 Technical Reference Manual,
//! chapter "I2C Controller") as a bus master: the command list (RSTART,
//! WRITE, READ, STOP, END) run from command 0 on TRANS_START, the 32-byte
//! TX / RX FIFOs, bit-level SCL / SDA (open drain: a line is pulled low or
//! released) with the configured periods, ACK checking, clock stretching
//! (the controller waits while a released SCL stays low), and the
//! interrupts END_DETECT, TRANS_COMPLETE, MASTER_TRAN_COMP, TRANS_START,
//! ACK_ERR, TXFIFO_EMPTY and ARBITRATION_LOST: a 1 the master sends that
//! reads 0 (another master, or SDA stuck low) ends the transfer and releases
//! both lines.
//!
//! Assumed where the manual is silent: after an unexpected ACK level the
//! controller skips the rest of that WRITE and goes on with the list, so a
//! following STOP ends the transfer and an END leaves SCL low (ESP-IDF's
//! `i2c_master` driver relies on this: after a NACK it waits for BUS_BUSY
//! to clear, or sends a STOP itself after an END); SCL is high for
//! SCL_HIGH_PERIOD + 7 APB cycles (+ 8, or the threshold + 6, with the
//! filter on), which is what ESP-IDF subtracts, counted from when SCL reads
//! high (a slow rise lengthens the period); a list that runs past command
//! 15 without END or STOP ends there as an END would (no wrap to command 0).
//! Not modelled: slave mode, the time-out (TIME_OUT never fires), the glitch filters, non-FIFO (RAM) access, LSB-first data.

use std::collections::VecDeque;

const RSTART: u32 = 0;
const WRITE: u32 = 1;
const READ: u32 = 2;
const STOP: u32 = 3;

const INT_TXFIFO_EMPTY: u32 = 1 << 1;
const INT_END_DETECT: u32 = 1 << 3;
const INT_ARBITRATION_LOST: u32 = 1 << 5;
const INT_BYTE: u32 = 1 << 6;
const INT_TRANS_COMPLETE: u32 = 1 << 7;
const INT_TRANS_START: u32 = 1 << 9;
const INT_ACK_ERR: u32 = 1 << 10;

const FIFO_LEN: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ev {
    Scl(bool),
    Sda(bool),
    /// SCL was released: wait here while a slave holds it low.
    Stretch,
    /// SDA must read the 1 being sent, or arbitration is lost.
    Sent,
    /// Shift SDA into the byte being read.
    Bit,
    /// Sample the slave's ACK of a written byte.
    Ack,
    /// A read byte and its ACK are over.
    Read,
    /// The STOP condition is over.
    Stopped,
    /// Go on with the command list.
    Step,
}

/// One controller.
#[derive(Debug, Clone)]
pub(crate) struct I2c {
    regs: [u32; 22],
    cmd: [u32; 16],
    tx: VecDeque<u8>,
    rx: VecDeque<u8>,
    int_raw: u32,
    int_ena: u32,
    queue: VecDeque<(u64, Ev)>,
    /// The lines: true when released, false when pulled low.
    pub scl: bool,
    pub sda: bool,
    /// The command being run, and its bytes left.
    cur: usize,
    left: u32,
    running: bool,
    bus_busy: bool,
    ack_rec: bool,
    arb_lost: bool,
    shift: u8,
    /// Waiting since this cycle for SCL to rise.
    stalled: Option<u64>,
}

/// Word indices of CTR (0x04) and FIFO_CONF (0x18).
const CTR: usize = 1;
const FIFO_CONF: usize = 6;

impl I2c {
    pub fn new() -> Self {
        let mut regs = [0; 22];
        regs[CTR] = 0x103;
        regs[FIFO_CONF] = 0x0155_408b;
        Self {
            regs,
            cmd: [0; 16],
            tx: VecDeque::new(),
            rx: VecDeque::new(),
            int_raw: 0,
            int_ena: 0,
            queue: VecDeque::new(),
            scl: true,
            sda: true,
            cur: 0,
            left: 0,
            running: false,
            bus_busy: false,
            ack_rec: false,
            arb_lost: false,
            shift: 0,
            stalled: None,
        }
    }

    /// The interrupt line.
    pub fn irq(&self) -> bool {
        self.int_raw & self.int_ena != 0
    }

    pub fn next_event(&self) -> u64 {
        if self.stalled.is_some() {
            return u64::MAX;
        }
        self.queue.front().map_or(u64::MAX, |e| e.0)
    }

    pub fn read(&mut self, off: u32) -> u32 {
        match off {
            0x08 => {
                u32::from(self.ack_rec)
                    | u32::from(self.arb_lost) << 3
                    | u32::from(self.bus_busy) << 4
                    | (self.rx.len() as u32) << 8
                    | (self.tx.len() as u32) << 18
            }
            0x1c => u32::from(self.rx.pop_front().unwrap_or(0)),
            0x20 => self.int_raw,
            0x28 => self.int_ena,
            0x2c => self.int_raw & self.int_ena,
            0x58..=0x94 => self.cmd[(off as usize - 0x58) / 4],
            _ => self.regs.get(off as usize / 4).copied().unwrap_or(0),
        }
    }

    /// Write a register; true if the pins may change.
    pub fn write(&mut self, off: u32, v: u32, now: u64, cpu_div: u64) -> bool {
        match off {
            0x04 => {
                self.regs[CTR] = v & !(1 << 5);
                if v & 1 << 5 != 0 && v & 1 << 4 != 0 && !self.running {
                    self.running = true;
                    self.cur = 0;
                    self.left = 0;
                    self.step(now, cpu_div);
                    return true;
                }
            }
            0x18 => {
                self.regs[FIFO_CONF] = v;
                if v & 1 << 12 != 0 {
                    self.rx.clear();
                }
                if v & 1 << 13 != 0 {
                    self.tx.clear();
                }
            }
            0x1c => {
                if self.tx.len() < FIFO_LEN {
                    self.tx.push_back(v as u8);
                }
            }
            0x24 => self.int_raw &= !v,
            0x28 => self.int_ena = v & 0x1fff,
            0x58..=0x94 => self.cmd[(off as usize - 0x58) / 4] = v,
            _ => {
                if let Some(r) = self.regs.get_mut(off as usize / 4) {
                    *r = v;
                }
            }
        }
        false
    }

    /// (SCL low, SCL high) in CPU cycles.
    fn periods(&self, cpu_div: u64) -> (u64, u64) {
        let filter = self.regs[0x50 / 4];
        let extra = match (filter & 8 != 0, filter & 7) {
            (false, _) => 7,
            (true, 0..=2) => 8,
            (true, th) => th + 6,
        };
        let low = u64::from(self.regs[0] & 0x3fff) + 1;
        let high = u64::from((self.regs[0x38 / 4] & 0x3fff) + extra);
        (low * cpu_div, high * cpu_div)
    }

    /// Register `off` (a time in APB cycles) in CPU cycles.
    fn time(&self, off: usize, cpu_div: u64) -> u64 {
        u64::from(self.regs[off / 4] & 0x3fff) * cpu_div
    }

    /// One SCL pulse from `*t` (SCL low): SDA to `sda` after the hold time,
    /// `ev` at the sample point.
    fn clock(&mut self, t: &mut u64, sda: bool, ev: Option<Ev>, cpu_div: u64) {
        let (low, high) = self.periods(cpu_div);
        let hold = self.time(0x30, cpu_div).min(low - 1);
        let sample = self.time(0x34, cpu_div).clamp(cpu_div, high - 1);
        let q = &mut self.queue;
        q.push_back((*t + hold, Ev::Sda(sda)));
        q.push_back((*t + low, Ev::Scl(true)));
        q.push_back((*t + low + cpu_div, Ev::Stretch));
        if let Some(ev) = ev {
            q.push_back((*t + low + sample, ev));
        }
        q.push_back((*t + low + high, Ev::Scl(false)));
        *t += low + high;
    }

    /// Queue the next byte of the running command, or the next command.
    fn step(&mut self, now: u64, cpu_div: u64) {
        let mut t = now;
        let (low, _) = self.periods(cpu_div);
        while self.running && self.queue.is_empty() {
            let Some(&c) = self.cmd.get(self.cur) else {
                // Past command 15 without END or STOP (a firmware error):
                // stop as an END would (assumed; the manual is silent).
                self.running = false;
                self.int_raw |= INT_END_DETECT;
                break;
            };
            let op = c >> 11 & 7;
            if self.left > 0 {
                self.left -= 1;
                if op == WRITE {
                    let b = self.tx.pop_front().unwrap_or(0);
                    if self.tx.len() <= (self.regs[FIFO_CONF] >> 5 & 31) as usize {
                        self.int_raw |= INT_TXFIFO_EMPTY;
                    }
                    for k in (0..8).rev() {
                        let one = b >> k & 1 != 0;
                        self.clock(&mut t, one, one.then_some(Ev::Sent), cpu_div);
                    }
                    self.clock(&mut t, true, Some(Ev::Ack), cpu_div);
                } else {
                    for _ in 0..8 {
                        self.clock(&mut t, true, Some(Ev::Bit), cpu_div);
                    }
                    self.clock(&mut t, c & 1 << 10 != 0, Some(Ev::Read), cpu_div);
                }
                self.queue.push_back((t, Ev::Step));
                break;
            }
            match op {
                WRITE | READ if c & 0xff != 0 && self.cmd[self.cur] >> 31 == 0 => {
                    self.left = c & 0xff;
                    // Marked done here so that the bytes are not started again.
                    self.cmd[self.cur] |= 1 << 31;
                    continue;
                }
                RSTART => {
                    if !self.scl {
                        // Repeated start: release SDA, then SCL.
                        let hold = self.time(0x30, cpu_div).min(low - 1);
                        self.queue.push_back((t + hold, Ev::Sda(true)));
                        t += low;
                        self.queue.push_back((t, Ev::Scl(true)));
                        self.queue.push_back((t + cpu_div, Ev::Stretch));
                    }
                    t += self.time(0x44, cpu_div).max(2 * cpu_div);
                    self.queue.push_back((t, Ev::Sda(false)));
                    t += self.time(0x40, cpu_div).max(cpu_div);
                    self.queue.push_back((t, Ev::Scl(false)));
                    self.queue.push_back((t, Ev::Step));
                    self.bus_busy = true;
                    self.arb_lost = false;
                    self.int_raw |= INT_TRANS_START;
                }
                STOP => {
                    let hold = self.time(0x30, cpu_div).min(low - 1);
                    self.queue.push_back((t + hold, Ev::Sda(false)));
                    t += low;
                    self.queue.push_back((t, Ev::Scl(true)));
                    self.queue.push_back((t + cpu_div, Ev::Stretch));
                    t += self.time(0x4c, cpu_div).max(2 * cpu_div);
                    self.queue.push_back((t, Ev::Sda(true)));
                    t += self.time(0x48, cpu_div);
                    self.queue.push_back((t, Ev::Stopped));
                }
                WRITE | READ => {}
                // END, and the undefined codes.
                _ => {
                    self.running = false;
                    self.int_raw |= INT_END_DETECT;
                }
            }
            self.cmd[self.cur] |= 1 << 31;
            self.cur += 1;
        }
    }

    /// SCL is high outside: go on if the controller was waiting for it.
    pub fn scl_high(&mut self, now: u64) {
        if let Some(since) = self.stalled.take() {
            for e in &mut self.queue {
                e.0 += now - since;
            }
        }
    }

    /// Handle the events due at `now` with the levels on the lines; true
    /// if an output changed.
    pub fn service(&mut self, now: u64, cpu_div: u64, scl: bool, sda: bool) -> bool {
        let mut changed = false;
        while let Some(&(at, ev)) = self.queue.front() {
            if at > now || self.stalled.is_some() {
                break;
            }
            self.queue.pop_front();
            match ev {
                Ev::Scl(l) => {
                    changed |= self.scl != l;
                    self.scl = l;
                }
                Ev::Sda(l) => {
                    changed |= self.sda != l;
                    self.sda = l;
                }
                Ev::Stretch if !scl => self.stalled = Some(at),
                Ev::Stretch => {}
                Ev::Sent if !sda => {
                    self.queue.clear();
                    (self.running, self.left) = (false, 0);
                    (self.scl, self.sda) = (true, true);
                    (self.bus_busy, self.arb_lost) = (false, true);
                    self.int_raw |= INT_ARBITRATION_LOST;
                    changed = true;
                }
                Ev::Sent => {}
                Ev::Bit => self.shift = self.shift << 1 | u8::from(sda),
                Ev::Ack => {
                    self.ack_rec = sda;
                    self.int_raw |= INT_BYTE;
                    let c = self.cmd[self.cur];
                    if c & 1 << 8 != 0 && sda != (c & 1 << 9 != 0) {
                        // Skip the rest of this WRITE; the list goes on.
                        self.int_raw |= INT_ACK_ERR;
                        self.left = 0;
                    }
                }
                Ev::Read => {
                    if self.rx.len() < FIFO_LEN {
                        self.rx.push_back(self.shift);
                    }
                    self.int_raw |= INT_BYTE;
                }
                Ev::Stopped => {
                    self.running = false;
                    self.bus_busy = false;
                    self.int_raw |= INT_TRANS_COMPLETE;
                }
                Ev::Step => self.step(at, cpu_div),
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 100 kHz master at 80 MHz APB, as ESP-IDF sets it up.
    fn master() -> I2c {
        let mut m = I2c::new();
        m.write(0x00, 399, 0, 1);
        m.write(0x38, 393, 0, 1);
        m.write(0x30, 200, 0, 1);
        m.write(0x34, 200, 0, 1);
        for off in [0x40, 0x44, 0x48, 0x4c] {
            m.write(off, 400, 0, 1);
        }
        m
    }

    fn cmd(op: u32, n: u32, flags: u32) -> u32 {
        op << 11 | flags | n
    }

    /// Run to the end with a slave that ACKs writes and sends `reply` bit
    /// by bit; returns the SCL rise times and the bits seen on SDA.
    fn run(m: &mut I2c, reply: &[bool], ack: bool) -> (Vec<u64>, Vec<bool>) {
        let (mut rises, mut bits) = (Vec::new(), Vec::new());
        while m.next_event() != u64::MAX {
            let t = m.next_event();
            let before = m.scl;
            // The slave drives the 9th bit of a write and the read data.
            let n = rises.len();
            let slave = match n.checked_sub(1) {
                Some(k) if k % 9 == 8 => !ack,
                Some(k) => reply.get(k).copied().unwrap_or(true),
                None => true,
            };
            let sda = m.sda && slave;
            m.service(t, 1, m.scl, sda);
            if m.scl && !before && m.bus_busy {
                rises.push(t);
                bits.push(m.sda);
            }
        }
        (rises, bits)
    }

    #[test]
    fn writes_an_address_and_a_byte() {
        let mut m = master();
        m.write(0x1c, 0xa0, 0, 1);
        m.write(0x1c, 0x5a, 0, 1);
        m.write(0x58, cmd(RSTART, 0, 0), 0, 1);
        m.write(0x5c, cmd(WRITE, 2, 1 << 8), 0, 1);
        m.write(0x60, cmd(STOP, 0, 0), 0, 1);
        m.write(0x28, INT_TRANS_COMPLETE, 0, 1);
        assert!(m.write(0x04, 0x133, 0, 1));
        assert_eq!(m.read(0x08) >> 4 & 1, 1);
        let (rises, bits) = run(&mut m, &[], true);
        // 18 data clocks at 100 kHz and the STOP's rise.
        assert_eq!(rises.len(), 19);
        for w in rises[..18].windows(2) {
            assert_eq!(w[1] - w[0], 800);
        }
        let byte = |k: usize| bits[k..k + 8].iter().fold(0, |b, &x| b << 1 | u8::from(x));
        assert_eq!((byte(0), byte(9)), (0xa0, 0x5a));
        assert!(m.irq());
        assert_eq!(m.read(0x08) >> 4 & 1, 0);
        assert!(m.scl && m.sda);
        assert_eq!(m.read(0x5c) >> 31, 1);
    }

    #[test]
    fn a_nack_raises_ack_err_and_skips_the_rest_of_the_write() {
        let mut m = master();
        m.write(0x1c, 0xa0, 0, 1);
        m.write(0x1c, 0x5a, 0, 1);
        m.write(0x58, cmd(RSTART, 0, 0), 0, 1);
        m.write(0x5c, cmd(WRITE, 2, 1 << 8), 0, 1);
        m.write(0x60, cmd(4, 0, 0), 0, 1);
        m.write(0x04, 0x133, 0, 1);
        let (rises, _) = run(&mut m, &[], false);
        // The address only, then END holds SCL low.
        assert_eq!(rises.len(), 9);
        let int = INT_ACK_ERR | INT_END_DETECT;
        assert_eq!(m.read(0x20) & int, int);
        assert_eq!(m.read(0x08) & 0x11, 0x11);
        assert!(!m.scl);
        // ESP-IDF then sends a STOP by itself.
        m.write(0x58, cmd(STOP, 0, 0), 20_000, 1);
        m.write(0x04, 0x133, 20_000, 1);
        run(&mut m, &[], false);
        assert_eq!(m.read(0x20) & INT_TRANS_COMPLETE, INT_TRANS_COMPLETE);
        assert_eq!(m.read(0x08) >> 4 & 1, 0);
        assert!(m.scl && m.sda);
    }

    #[test]
    fn sda_stuck_low_loses_arbitration() {
        let mut m = master();
        m.write(0x1c, 0xa0, 0, 1);
        m.write(0x58, cmd(RSTART, 0, 0), 0, 1);
        m.write(0x5c, cmd(WRITE, 1, 1 << 8), 0, 1);
        m.write(0x60, cmd(STOP, 0, 0), 0, 1);
        m.write(0x04, 0x133, 0, 1);
        while m.next_event() != u64::MAX {
            let t = m.next_event();
            m.service(t, 1, m.scl, false);
        }
        assert_eq!(
            m.read(0x20) & (INT_ARBITRATION_LOST | INT_BYTE),
            INT_ARBITRATION_LOST
        );
        assert_eq!(m.read(0x08) >> 3 & 1, 1);
        assert!(m.scl && m.sda);
    }

    #[test]
    fn reads_bytes_and_waits_while_scl_is_held() {
        let mut m = master();
        m.write(0x1c, 0xa1, 0, 1);
        m.write(0x58, cmd(RSTART, 0, 0), 0, 1);
        m.write(0x5c, cmd(WRITE, 1, 1 << 8), 0, 1);
        m.write(0x60, cmd(READ, 1, 1 << 10), 0, 1);
        m.write(0x64, cmd(4, 0, 0), 0, 1);
        m.write(0x04, 0x133, 0, 1);
        let mut reply = vec![true; 9];
        reply.extend([true, true, false, false, false, false, true, true]);
        let (_, bits) = run(&mut m, &reply, true);
        assert_eq!(m.read(0x20) & INT_END_DETECT, INT_END_DETECT);
        assert_eq!(m.read(0x08) >> 8 & 0x3f, 1);
        assert_eq!(m.read(0x1c), 0xc3);
        // The master sent NACK for the last byte, and holds SCL low.
        assert!(bits[17] && !m.scl);

        // A slave holding SCL low delays the next bit by as long.
        m.write(0x58, cmd(STOP, 0, 0), 50_000, 1);
        m.write(0x04, 0x133, 50_000, 1);
        let t = m.next_event();
        m.service(t, 1, false, false);
        let t = m.next_event();
        m.service(t, 1, false, false);
        assert!(m.scl);
        m.service(t + 1, 1, false, false);
        assert_eq!(m.next_event(), u64::MAX);
        m.scl_high(t + 1000);
        let end = t + 1000 + 400 + 400 - 1;
        assert_eq!(m.queue.back().unwrap().0, end);
    }

    #[test]
    fn a_list_without_end_or_stop_ends_after_command_15() {
        // Finished and empty WRITE / READ commands only: nothing to queue.
        let mut m = master();
        for k in 0..16 {
            let n = if k % 2 == 0 { 0 } else { 1 | 1 << 31 };
            m.write(0x58 + 4 * k, cmd(WRITE + k % 2, n, 0), 0, 1);
        }
        m.write(0x04, 0x133, 0, 1);
        assert_eq!(m.next_event(), u64::MAX);
        assert_eq!(m.read(0x20) & INT_END_DETECT, INT_END_DETECT);

        // A one-byte write in command 15 runs, then the list ends.
        let mut m = master();
        m.write(0x1c, 0xa0, 0, 1);
        m.write(0x58, cmd(RSTART, 0, 0), 0, 1);
        for k in 1..16 {
            m.write(0x58 + 4 * k, cmd(WRITE, u32::from(k == 15), 0), 0, 1);
        }
        m.write(0x04, 0x133, 0, 1);
        let mut events = 0;
        while m.next_event() != u64::MAX {
            let t = m.next_event();
            m.service(t, 1, m.scl, m.sda);
            events += 1;
            assert!(events < 1000, "the command list keeps running");
        }
        assert_eq!(m.read(0x20) & INT_END_DETECT, INT_END_DETECT);
        assert!(!m.scl);
    }
}
