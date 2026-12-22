//! I²C: the command-driven master and the slave.

use crate::chip::Stc8;
use crate::pins::{P32, P33, P54, P55};
use crate::regs::*;

// I2CMSST bits.
const MSBUSY: u8 = 0x80;
const MSIF: u8 = 0x40;
const MSACKI: u8 = 0x02;
const MSACKO: u8 = 0x01;

/// What the master does on the bus; bits go most significant first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Action {
    Start,
    Send,
    TakeAck,
    Receive,
    /// Send this acknowledge bit.
    GiveAck(bool),
    Stop,
}

#[derive(Clone, Debug)]
pub(crate) struct Master {
    /// Actions of the running command, the first one at `[0]`.
    actions: [Option<Action>; 3],
    /// Bits left in the action, quarter of the bit, clocks left in it.
    bits: u8,
    step: u8,
    left: u32,
    shift: u8,
    status: u8,
    scl: bool,
    sda: bool,
}

impl Default for Master {
    fn default() -> Self {
        Self {
            actions: [None; 3],
            bits: 0,
            step: 0,
            left: 0,
            shift: 0,
            status: 0,
            scl: true,
            sda: true,
        }
    }
}

/// The slave's place in a transfer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Phase {
    /// Not addressed.
    #[default]
    Off,
    Address,
    Receive,
    Send,
}

#[derive(Clone, Debug)]
pub(crate) struct Slave {
    phase: Phase,
    /// Bits of the present byte seen so far; the ninth is the acknowledge.
    bits: u8,
    shift: u8,
    /// I2CSLST: STAIF, RXIF, TXIF, STOIF, SLACKI, SLACKO.
    status: u8,
    sda: bool,
}

impl Default for Slave {
    fn default() -> Self {
        Self {
            phase: Phase::Off,
            bits: 0,
            shift: 0,
            status: 0,
            sda: true,
        }
    }
}

// I2CSLST bits.
const STAIF: u8 = 0x40;
const RXIF: u8 = 0x20;
const TXIF: u8 = 0x10;
const STOIF: u8 = 0x08;
const SLACKI: u8 = 0x02;
const SLACKO: u8 = 0x01;

impl Master {
    pub fn skip(&mut self, n: u32) {
        if self.actions[0].is_some() {
            self.left -= n;
        }
    }

    /// Clocks to the next step on the bus.
    pub fn due(&self) -> u32 {
        self.actions[0].map_or(u32::MAX, |_| self.left)
    }
}

impl Slave {
    pub fn status(&self) -> u8 {
        let busy = matches!(self.phase, Phase::Receive | Phase::Send);
        let sending = self.phase == Phase::Send;
        self.status | u8::from(busy) << 7 | u8::from(sending) << 2
    }

    /// The flags clear by writing 0; SLACKI is read-only.
    pub fn write_status(&mut self, v: u8) {
        self.status = self.status & v & 0x78 | self.status & SLACKI | v & SLACKO;
    }
}

impl Stc8 {
    /// I2CCFG with the unit on: Some(master mode).
    fn i2c_mode(&self) -> Option<bool> {
        let v = self.xsfr[usize::from(I2CCFG)];
        (v & 0x80 != 0).then_some(v & 0x40 != 0)
    }

    /// (SCL, SDA) pins by P_SW2.I2C_S.
    pub(crate) fn i2c_pins(&self) -> (usize, usize) {
        if self.sfr(P_SW2) >> 4 & 3 == 1 {
            (P54, P55)
        } else {
            (P32, P33)
        }
    }

    /// Levels asked of (SCL, SDA) while the unit is on.
    pub(crate) fn i2c_lines(&self) -> Option<(bool, bool)> {
        self.i2c_mode().map(|master| {
            if master {
                (self.i2c.scl, self.i2c.sda)
            } else {
                (true, self.i2c_slave.sda)
            }
        })
    }

    pub(crate) fn i2c_request(&self) -> bool {
        match self.i2c_mode() {
            Some(true) => {
                self.xsfr[usize::from(I2CMSCR)] & 0x80 != 0 && self.i2c.status & MSIF != 0
            }
            // The enables sit at the same bits as the flags.
            Some(false) => self.xsfr[usize::from(I2CSLCR)] & self.i2c_slave.status & 0x78 != 0,
            None => false,
        }
    }

    pub(crate) fn read_i2c_status(&self) -> u8 {
        self.i2c.status
    }

    pub(crate) fn write_i2c_status(&mut self, v: u8) {
        let s = self.i2c.status;
        self.i2c.status = s & (MSBUSY | MSACKI) | s & v & MSIF | v & MSACKO;
    }

    /// I2CMSCR.MSCMD (a command during another is ignored, assumed).
    pub(crate) fn command_i2c(&mut self, command: u8) {
        use Action::*;
        if self.i2c_mode() != Some(true) || self.i2c.actions[0].is_some() {
            return;
        }
        let ack = self.i2c.status & MSACKO != 0;
        self.i2c.actions = match command {
            1 => [Some(Start), None, None],
            2 => [Some(Send), None, None],
            3 => [Some(TakeAck), None, None],
            4 => [Some(Receive), None, None],
            5 => [Some(GiveAck(ack)), None, None],
            6 => [Some(Stop), None, None],
            9 => [Some(Start), Some(Send), Some(TakeAck)],
            10 => [Some(Send), Some(TakeAck), None],
            11 => [Some(Receive), Some(GiveAck(false)), None],
            12 => [Some(Receive), Some(GiveAck(true)), None],
            _ => return,
        };
        self.begin_i2c_action();
    }

    fn begin_i2c_action(&mut self) {
        let m = &mut self.i2c;
        m.step = 0;
        m.left = 1;
        m.bits = match m.actions[0] {
            Some(Action::Send | Action::Receive) => 8,
            _ => 1,
        };
        match m.actions[0] {
            Some(Action::Start) => m.status |= MSBUSY,
            Some(Action::Send) => m.shift = self.xsfr[usize::from(I2CTXD)],
            _ => {}
        }
    }

    #[inline]
    pub(crate) fn tick_i2c(&mut self) {
        let Some(action) = self.i2c.actions[0] else {
            return;
        };
        self.i2c.left -= 1;
        if self.i2c.left == 0 {
            self.step_i2c(action);
        }
    }

    /// Each bit has a low and a high half of 2·MSSPEED + 4 clocks; SDA
    /// changes one clock after SCL falls. A slave may hold SCL low.
    fn step_i2c(&mut self, action: Action) {
        let half = 2 * u32::from(self.xsfr[usize::from(I2CCFG)] & 0x3F) + 4;
        let (scl_pin, sda_pin) = self.i2c_pins();
        let step = self.i2c.step;
        let m = &mut self.i2c;
        m.step += 1;
        m.left = half;
        let mut done = false;
        match (action, step) {
            (Action::Start, 0) => m.sda = true,
            (Action::Start, 1) => m.scl = true,
            (Action::Start, 2) => m.sda = false,
            (Action::Stop, 0) => m.sda = false,
            (Action::Stop, 1) => m.scl = true,
            (Action::Stop, 2) => m.sda = true,
            (Action::Stop, _) => {
                m.status &= !MSBUSY;
                done = true;
            }
            (Action::Start, _) => {
                m.scl = false;
                done = true;
            }
            (_, 0) => {
                m.sda = match action {
                    Action::Send => m.shift & 0x80 != 0,
                    Action::GiveAck(level) => level,
                    _ => true,
                };
                m.left = half - 1;
            }
            (_, 1) => m.scl = true,
            _ => {
                // Clock stretching: the high half starts when SCL is up.
                if !self.levels[scl_pin] {
                    m.step = 2;
                    m.left = 1;
                    return;
                }
                let bit = self.levels[sda_pin];
                m.shift = m.shift << 1 | u8::from(bit);
                if action == Action::TakeAck {
                    m.status = m.status & !MSACKI | u8::from(bit) << 1;
                }
                m.scl = false;
                m.step = 0;
                m.left = 1;
                m.bits -= 1;
                done = m.bits == 0;
            }
        }
        if done {
            if action == Action::Receive {
                self.xsfr[usize::from(I2CRXD)] = self.i2c.shift;
            }
            let m = &mut self.i2c;
            m.actions = [m.actions[1], m.actions[2], None];
            if m.actions[0].is_some() {
                self.begin_i2c_action();
            } else {
                m.status |= MSIF;
            }
        }
        self.refresh();
    }

    /// The slave follows the bus edge by edge.
    pub(crate) fn i2c_edge(&mut self, pin: usize, rising: bool) {
        if self.i2c_mode() != Some(false) {
            return;
        }
        let (scl, sda) = self.i2c_pins();
        let level = self.levels[sda];
        let address = self.xsfr[usize::from(I2CSLADR)];
        let to_send = self.xsfr[usize::from(I2CTXD)];
        let s = &mut self.i2c_slave;
        if pin == sda && self.levels[scl] {
            // START falls, STOP rises, while SCL is high.
            s.bits = 0;
            s.sda = true;
            if rising {
                s.phase = Phase::Off;
                s.status |= STOIF;
            } else {
                s.phase = Phase::Address;
                s.status |= STAIF;
            }
        } else if pin == scl && rising && s.phase != Phase::Off {
            if s.bits < 8 {
                s.shift = s.shift << 1 | u8::from(level);
            } else if s.phase == Phase::Send {
                s.status = s.status & !SLACKI | u8::from(level) << 1;
            }
            s.bits += 1;
        } else if pin == scl && !rising {
            match (s.phase, s.bits) {
                (Phase::Off, _) | (_, 0) => {}
                (Phase::Send, 8) => s.sda = true,
                (Phase::Send, 9) => {
                    s.status |= TXIF;
                    s.bits = 0;
                    if s.status & SLACKI != 0 {
                        s.phase = Phase::Off;
                    } else {
                        s.shift = to_send;
                        s.sda = to_send & 0x80 != 0;
                    }
                }
                (Phase::Send, n) => s.sda = to_send << n & 0x80 != 0,
                (Phase::Address, 8) => {
                    // I2CSLADR bit 0 takes any address.
                    if address & 1 != 0 || s.shift >> 1 == address >> 1 {
                        s.sda = false;
                        s.status |= RXIF;
                        self.xsfr[usize::from(I2CRXD)] = s.shift;
                    } else {
                        s.phase = Phase::Off;
                    }
                }
                (Phase::Receive, 8) => {
                    s.sda = s.status & SLACKO != 0;
                    s.status |= RXIF;
                    self.xsfr[usize::from(I2CRXD)] = s.shift;
                }
                (phase, 9) => {
                    s.bits = 0;
                    s.sda = true;
                    if phase == Phase::Address {
                        s.phase = Phase::Receive;
                        if s.shift & 1 != 0 {
                            s.phase = Phase::Send;
                            s.sda = to_send & 0x80 != 0;
                        }
                    }
                }
                _ => {}
            }
        }
    }
}
