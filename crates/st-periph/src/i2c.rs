//! I2C master (RM0008 §26, RM0368 §18; the same "v1" peripheral): START,
//! address, data bytes and STOP driven bit by bit on open-drain SCL and SDA,
//! with the SB / ADDR / TxE / RxNE / BTF / AF flags and clock stretching
//! while software is due to act. Bit timing follows CCR (standard and fast
//! mode). Slave mode, clock stretching by slaves, SMBus, PEC and DMA are not
//! modelled.

const SB: u32 = 1;
const ADDR: u32 = 1 << 1;
const BTF: u32 = 1 << 2;
const RXNE: u32 = 1 << 6;
const TXE: u32 = 1 << 7;
const AF: u32 = 1 << 10;

const PE: u32 = 1;
const START: u32 = 1 << 8;
const STOP: u32 = 1 << 9;
const ACK: u32 = 1 << 10;
const POS: u32 = 1 << 11;
const SWRST: u32 = 1 << 15;

/// What the master is doing on the bus.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// Bus free (both lines released).
    Idle,
    /// Generating a (repeated) START; steps of a quarter bit.
    Start(u8),
    /// Shifting a byte: bit 8..=0 (0 is the ACK slot), step within the bit.
    Byte { bit: u8, step: u8 },
    /// SCL held low until software acts.
    Hold,
    /// Generating a STOP.
    Stop(u8),
}

/// An I2C port.
#[derive(Debug, Clone)]
pub struct I2c {
    /// Its number.
    pub number: u8,
    cr1: u32,
    cr2: u32,
    oar: [u32; 2],
    dr: u32,
    sr1: u32,
    ccr: u32,
    trise: u32,
    fltr: u32,
    master: bool,
    busy: bool,
    tra: bool,
    phase: Phase,
    next_at: u64,
    /// Byte being shifted, whether it is the address, and the received bits.
    shift: u32,
    is_addr: bool,
    rx: u32,
    /// The last byte, sent or received, was not acknowledged: the bus waits
    /// for STOP or START (assumed for reception; AF stays for software).
    nack: bool,
    /// A received byte waiting for DR to be read (BTF).
    pending: Option<u32>,
    /// Transmit data written while a byte is shifting.
    tx_full: bool,
    /// POS: the first data byte after the address is acknowledged.
    ack_first: bool,
    /// Line levels the master leaves (true = released).
    pub scl: bool,
    /// Level the port leaves on SDA (true: released).
    pub sda: bool,
}

impl I2c {
    /// Port number `n` after reset.
    pub fn new(number: u8) -> Self {
        Self {
            number,
            cr1: 0,
            cr2: 0,
            oar: [0; 2],
            dr: 0,
            sr1: 0,
            ccr: 0,
            trise: 2,
            fltr: 0,
            master: false,
            busy: false,
            tra: false,
            phase: Phase::Idle,
            next_at: u64::MAX,
            shift: 0,
            is_addr: false,
            rx: 0,
            nack: false,
            pending: None,
            tx_full: false,
            ack_first: false,
            scl: true,
            sda: true,
        }
    }

    /// Whether the peripheral is on.
    pub fn enabled(&self) -> bool {
        self.cr1 & PE != 0
    }

    /// (low, high) SCL times in HCLK cycles.
    fn times(&self, pclk_div: u64) -> (u64, u64) {
        let c = u64::from((self.ccr & 0xfff).max(1));
        let (lo, hi) = if self.ccr & 1 << 15 == 0 {
            (c, c)
        } else if self.ccr & 1 << 14 == 0 {
            (2 * c, c)
        } else {
            (16 * c, 9 * c)
        };
        (lo * pclk_div, hi * pclk_div)
    }

    /// Event and error interrupt lines.
    pub fn irq(&self) -> (bool, bool) {
        let s = self.sr1;
        let ev = self.cr2 & 1 << 9 != 0
            && (s & (SB | ADDR | BTF | 1 << 3 | 1 << 4) != 0
                || self.cr2 & 1 << 10 != 0 && s & (TXE | RXNE) != 0);
        let er = self.cr2 & 1 << 8 != 0 && s & 0xdf00 != 0;
        (ev, er)
    }

    /// Cycle of the next event (`u64::MAX`: none).
    pub fn next_event(&self) -> u64 {
        match self.phase {
            Phase::Idle | Phase::Hold => u64::MAX,
            _ => self.next_at,
        }
    }

    fn begin(&mut self, phase: Phase, now: u64, pclk_div: u64) {
        let (lo, _) = self.times(pclk_div);
        self.phase = phase;
        self.next_at = now + lo / 2;
    }

    /// Start shifting `byte` out (or in, when receiving: all ones).
    fn send(&mut self, byte: u32, addr: bool, now: u64, pclk_div: u64) {
        self.shift = byte;
        self.is_addr = addr;
        if addr {
            self.pending = None;
        }
        self.rx = 0;
        self.nack = false;
        self.begin(Phase::Byte { bit: 8, step: 0 }, now, pclk_div);
    }

    /// Decide what follows a finished byte or a hold.
    fn resume(&mut self, now: u64, pclk_div: u64) {
        if self.cr1 & STOP != 0 {
            self.begin(Phase::Stop(0), now, pclk_div);
        } else if self.cr1 & START != 0 {
            self.begin(Phase::Start(0), now, pclk_div);
        } else if self.sr1 & (SB | ADDR) != 0 || self.nack || self.pending.is_some() {
            self.phase = Phase::Hold;
        } else if self.tra {
            if self.tx_full {
                self.tx_full = false;
                self.sr1 |= TXE;
                self.send(self.dr, false, now, pclk_div);
            } else {
                self.sr1 |= TXE | BTF;
                self.phase = Phase::Hold;
            }
        } else {
            self.send(0xff, false, now, pclk_div);
        }
    }

    /// Handle the step due at `now`; `sda_pin` is the SDA level. True if
    /// SCL or SDA changed.
    pub fn service(&mut self, now: u64, pclk_div: u64, sda_pin: bool) -> bool {
        if now < self.next_event() {
            return false;
        }
        let before = (self.scl, self.sda);
        let (lo, hi) = self.times(pclk_div);
        match self.phase {
            Phase::Start(step) => {
                // From idle: SDA falls with SCL high, then SCL falls. From a
                // held bus: release SDA, release SCL, then the same.
                match step {
                    0 => {
                        self.sda = true;
                        self.next_at += lo / 2;
                    }
                    1 => {
                        self.scl = true;
                        self.next_at += hi / 2;
                    }
                    2 => {
                        self.sda = false;
                        self.next_at += hi / 2;
                    }
                    _ => {
                        self.scl = false;
                        self.cr1 &= !START;
                        self.sr1 = self.sr1 & !(TXE | BTF) | SB;
                        self.master = true;
                        self.busy = true;
                        self.phase = Phase::Hold;
                        return (self.scl, self.sda) != before;
                    }
                }
                self.phase = Phase::Start(step + 1);
            }
            Phase::Byte { bit, step } => {
                match step {
                    0 => {
                        // Data setup in the middle of SCL low.
                        self.sda = if bit > 0 {
                            !self.reading() && self.shift >> (bit - 1) & 1 != 0 || self.reading()
                        } else if self.reading() {
                            self.nack = !self.ack_this();
                            self.nack
                        } else {
                            true
                        };
                        self.next_at += lo - lo / 2;
                    }
                    1 => {
                        self.scl = true;
                        self.next_at += hi / 2;
                    }
                    2 => {
                        if bit > 0 {
                            self.rx = self.rx << 1 | u32::from(sda_pin);
                        } else if !self.reading() && sda_pin {
                            self.sr1 |= AF;
                            self.nack = true;
                        }
                        self.next_at += hi - hi / 2;
                    }
                    _ => {
                        self.scl = false;
                        if bit > 0 {
                            self.phase = Phase::Byte {
                                bit: bit - 1,
                                step: 0,
                            };
                            self.next_at += lo / 2;
                        } else {
                            self.byte_done(now, pclk_div);
                        }
                        return (self.scl, self.sda) != before;
                    }
                }
                self.phase = Phase::Byte {
                    bit,
                    step: step + 1,
                };
            }
            Phase::Stop(step) => {
                match step {
                    0 => {
                        self.sda = false;
                        self.next_at += lo - lo / 2;
                    }
                    1 => {
                        self.scl = true;
                        self.next_at += hi / 2;
                    }
                    _ => {
                        self.sda = true;
                        self.cr1 &= !STOP;
                        self.master = false;
                        self.busy = false;
                        self.tra = false;
                        self.sr1 &= !(TXE | BTF);
                        self.phase = Phase::Idle;
                        if self.cr1 & START != 0 {
                            self.phase = Phase::Start(2);
                            self.next_at += hi;
                        }
                        return (self.scl, self.sda) != before;
                    }
                }
                self.phase = Phase::Stop(step + 1);
            }
            Phase::Idle | Phase::Hold => {}
        }
        (self.scl, self.sda) != before
    }

    /// Receiving data (not the address byte).
    fn reading(&self) -> bool {
        !self.is_addr && !self.tra
    }

    fn ack_this(&mut self) -> bool {
        if self.ack_first {
            self.ack_first = false;
            return true;
        }
        self.cr1 & ACK != 0
    }

    fn byte_done(&mut self, now: u64, pclk_div: u64) {
        if self.is_addr {
            if !self.nack {
                self.tra = self.shift & 1 == 0;
                // A transmitter's data register is empty at the same moment.
                self.sr1 |= if self.tra { ADDR | TXE } else { ADDR };
            }
            self.is_addr = false;
            self.phase = Phase::Hold;
            if self.nack {
                self.resume(now, pclk_div);
            }
            return;
        }
        if self.reading() {
            if self.sr1 & RXNE != 0 {
                self.pending = Some(self.rx & 0xff);
                self.sr1 |= BTF;
                self.phase = Phase::Hold;
                return;
            }
            self.dr = self.rx & 0xff;
            self.sr1 |= RXNE;
            self.resume(now, pclk_div);
            return;
        }
        self.resume(now, pclk_div);
    }

    /// The register at offset `off`, with the side effects of reading it.
    pub fn read(&mut self, off: u32, now: u64, pclk_div: u64) -> u32 {
        match off {
            0x00 => self.cr1,
            0x04 => self.cr2,
            0x08 => self.oar[0],
            0x0c => self.oar[1],
            0x10 => {
                let v = self.dr;
                self.sr1 &= !RXNE;
                if let Some(b) = self.pending.take() {
                    self.dr = b;
                    self.sr1 |= RXNE;
                    self.sr1 &= !BTF;
                    if self.phase == Phase::Hold {
                        self.resume(now, pclk_div);
                    }
                }
                v
            }
            0x14 => self.sr1,
            0x18 => {
                let v =
                    u32::from(self.master) | u32::from(self.busy) << 1 | u32::from(self.tra) << 2;
                if self.sr1 & ADDR != 0 {
                    // Reading SR2 after SR1 clears ADDR.
                    self.sr1 &= !ADDR;
                    self.ack_first = self.cr1 & POS != 0;
                    // A transmitter waits for data unless STOP or a repeated
                    // START was already requested (e.g. an address probe).
                    if self.phase == Phase::Hold
                        && (!self.tra || self.tx_full || self.cr1 & (START | STOP) != 0)
                    {
                        self.resume(now, pclk_div);
                    }
                }
                v
            }
            0x1c => self.ccr,
            0x20 => self.trise,
            0x24 => self.fltr,
            _ => 0,
        }
    }

    /// Write a register; true if SCL or SDA may have changed.
    pub fn write(&mut self, off: u32, v: u32, now: u64, pclk_div: u64) -> bool {
        let before = (self.scl, self.sda);
        match off {
            0x00 => {
                if v & SWRST != 0 {
                    *self = Self::new(self.number);
                    self.cr1 = SWRST;
                    return (self.scl, self.sda) != before;
                }
                self.cr1 = v;
                if v & PE == 0 {
                    let n = self.number;
                    let regs = (self.cr2, self.oar, self.ccr, self.trise);
                    *self = Self::new(n);
                    (self.cr2, self.oar, self.ccr, self.trise) = regs;
                    self.cr1 = v;
                } else if v & START != 0 && self.phase == Phase::Idle {
                    // From a free bus: SDA falls while SCL is high.
                    self.phase = Phase::Start(2);
                    self.next_at = now;
                } else if v & (START | STOP) != 0
                    && self.phase == Phase::Hold
                    && self.sr1 & ADDR == 0
                {
                    // A received byte still waits to be read.
                    self.sr1 &= !BTF;
                    self.resume(now, pclk_div);
                }
            }
            0x04 => self.cr2 = v,
            0x08 => self.oar[0] = v,
            0x0c => self.oar[1] = v,
            0x10 => {
                self.dr = v & 0xff;
                if self.sr1 & SB != 0 {
                    self.sr1 &= !SB;
                    self.send(self.dr, true, now, pclk_div);
                } else if self.tra {
                    self.sr1 &= !(TXE | BTF);
                    // While ADDR is set the byte waits for it to be cleared.
                    if self.phase == Phase::Hold && self.sr1 & ADDR == 0 {
                        self.sr1 |= TXE;
                        self.send(self.dr, false, now, pclk_div);
                    } else {
                        self.tx_full = true;
                    }
                }
            }
            0x14 => self.sr1 &= v | 0xff,
            0x1c => self.ccr = v,
            0x20 => self.trise = v,
            0x24 => self.fltr = v,
            _ => {}
        }
        (self.scl, self.sda) != before
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Run until the master holds the bus or goes idle; `ack` answers.
    fn run(i: &mut I2c, ack: &mut dyn FnMut(&I2c) -> bool) {
        while i.next_event() != u64::MAX {
            let at = i.next_event();
            let sda = ack(i);
            i.service(at, 1, sda);
        }
    }

    #[test]
    fn writes_a_byte_to_an_acknowledging_slave() {
        let mut i = I2c::new(1);
        i.write(0x1c, 10, 0, 1);
        i.write(0x00, PE, 0, 1);
        i.write(0x00, PE | START, 0, 1);
        // The slave pulls SDA low in every ACK slot, otherwise follows SDA.
        let mut slave = |i: &I2c| match i.phase {
            Phase::Byte { bit: 0, .. } => false,
            _ => i.sda,
        };
        run(&mut i, &mut slave);
        assert_ne!(i.read(0x14, 0, 1) & SB, 0);
        assert!(!i.scl && !i.sda);
        i.write(0x10, 0x68 << 1, 100, 1);
        run(&mut i, &mut slave);
        // The vendors' libraries wait for TxE and ADDR in the same read.
        assert_eq!(i.read(0x14, 0, 1) & (ADDR | TXE), ADDR | TXE);
        assert_eq!(i.read(0x18, 0, 1) & 7, 7);
        assert_eq!(i.sr1 & (ADDR | TXE), TXE);
        i.write(0x10, 0x42, 1000, 1);
        run(&mut i, &mut slave);
        assert_ne!(i.sr1 & BTF, 0);
        i.write(0x00, PE | STOP, 2000, 1);
        run(&mut i, &mut slave);
        assert!(i.scl && i.sda);
        assert_eq!(i.read(0x18, 0, 1) & 3, 0);
        // No slave: NACK sets AF.
        i.write(0x00, PE | START, 3000, 1);
        run(&mut i, &mut |i: &I2c| i.sda);
        i.write(0x10, 0x50 << 1, 3100, 1);
        run(&mut i, &mut |i: &I2c| {
            i.sda || matches!(i.phase, Phase::Byte { bit: 0, .. })
        });
        assert_ne!(i.sr1 & AF, 0);
        // AF stays until software clears it, but the next slave answers.
        i.write(0x00, PE | STOP, 4000, 1);
        run(&mut i, &mut slave);
        i.write(0x00, PE | START, 5000, 1);
        run(&mut i, &mut slave);
        i.write(0x10, 0x68 << 1, 5100, 1);
        run(&mut i, &mut slave);
        assert_eq!(i.read(0x14, 0, 1) & (AF | ADDR), AF | ADDR);
        i.read(0x18, 0, 1);
        i.write(0x10, 0x42, 6000, 1);
        run(&mut i, &mut slave);
        assert_ne!(i.sr1 & BTF, 0);
    }

    /// The first data byte may be written while ADDR is still set.
    #[test]
    fn data_written_before_addr_is_cleared_is_sent() {
        let mut i = I2c::new(1);
        i.write(0x1c, 10, 0, 1);
        i.write(0x00, PE | START, 0, 1);
        // The slave acknowledges; the data bits as they pass.
        let mut bits = vec![];
        let mut slave = |i: &I2c| match i.phase {
            Phase::Byte { bit: 0, .. } => false,
            Phase::Byte { step: 2, .. } if !i.is_addr => {
                bits.push(i.sda);
                i.sda
            }
            _ => i.sda,
        };
        run(&mut i, &mut slave);
        i.write(0x10, 0x68 << 1, 100, 1);
        run(&mut i, &mut slave);
        assert_eq!(i.sr1 & (ADDR | TXE), ADDR | TXE);
        i.write(0x10, 0xa5, 200, 1);
        assert_eq!(i.sr1 & (ADDR | TXE), ADDR, "DR is full");
        assert_eq!(
            i.next_event(),
            u64::MAX,
            "SCL is held until ADDR is cleared"
        );
        i.read(0x14, 300, 1);
        i.read(0x18, 300, 1);
        assert_eq!(i.sr1 & TXE, TXE);
        run(&mut i, &mut slave);
        assert_eq!(i.sr1 & BTF, BTF);
        let sent = bits.iter().fold(0, |v, &b| v << 1 | u32::from(b));
        assert_eq!((bits.len(), sent), (8, 0xa5));
    }

    /// Reading three bytes twice, in the two orders the libraries use: STOP
    /// after the last byte was read, and STOP before the last two are read.
    #[test]
    fn reads_end_with_the_byte_not_acknowledged() {
        for stop_first in [false, true] {
            let mut i = I2c::new(1);
            i.write(0x1c, 10, 0, 1);
            for round in 0..2 {
                // The slave sends 0xa1, 0xa2, ... and drives nothing else.
                let (mut n, mut last) = (0xa0_u32, 9);
                let mut slave = |i: &I2c| match i.phase {
                    Phase::Byte { bit: 0, .. } if i.is_addr => false,
                    Phase::Byte { bit, .. } if bit > 0 && !i.is_addr => {
                        n += u32::from(bit == 8 && last != 8);
                        last = bit;
                        n >> (bit - 1) & 1 != 0
                    }
                    _ => i.sda,
                };
                i.write(0x00, PE | ACK | START, 0, 1);
                run(&mut i, &mut slave);
                i.write(0x10, 0x68 << 1 | 1, 0, 1);
                run(&mut i, &mut slave);
                assert_eq!(i.read(0x14, 0, 1) & (ADDR | TXE | RXNE), ADDR);
                i.read(0x18, 0, 1);
                let mut got = vec![];
                // Two bytes wait: one in DR, one in the shift register.
                run(&mut i, &mut slave);
                assert_ne!(i.sr1 & BTF, 0);
                i.write(0x00, PE, 0, 1);
                got.push(i.read(0x10, 0, 1));
                if stop_first {
                    run(&mut i, &mut slave);
                    assert_ne!(i.sr1 & BTF, 0);
                    i.write(0x00, PE | STOP, 0, 1);
                    got.push(i.read(0x10, 0, 1));
                    got.push(i.read(0x10, 0, 1));
                } else {
                    got.push(i.read(0x10, 0, 1));
                    run(&mut i, &mut slave);
                    got.push(i.read(0x10, 0, 1));
                    run(&mut i, &mut slave);
                    i.write(0x00, PE | STOP, 0, 1);
                }
                run(&mut i, &mut slave);
                let at = format!("stop first {stop_first}, round {round}");
                assert_eq!(got, [0xa1, 0xa2, 0xa3], "{at}");
                assert_eq!(i.sr1 & (RXNE | BTF), 0, "{at}");
                assert!(i.scl && i.sda, "{at}");
            }
        }
    }

    /// HAL_I2C_IsDeviceReady: START, address, then STOP (or a repeated
    /// START) written before or after ADDR is cleared, or after AF.
    #[test]
    fn probe_releases_the_bus() {
        let mut slave = |i: &I2c| match i.phase {
            Phase::Byte { bit: 0, .. } => false,
            _ => i.sda,
        };
        let mut absent = |i: &I2c| i.sda || matches!(i.phase, Phase::Byte { bit: 0, .. });
        for case in 0..4 {
            let mut i = I2c::new(1);
            i.write(0x1c, 10, 0, 1);
            i.write(0x00, PE | START, 0, 1);
            run(&mut i, &mut slave);
            i.write(0x10, 0x68 << 1, 100, 1);
            if case == 3 {
                run(&mut i, &mut absent);
                assert_ne!(i.sr1 & AF, 0);
                i.write(0x00, PE | STOP, 200, 1);
                i.write(0x14, !AF, 200, 1);
            } else {
                run(&mut i, &mut slave);
                assert_ne!(i.read(0x14, 200, 1) & ADDR, 0);
                let ctl = if case == 2 { START } else { STOP };
                if case != 1 {
                    i.write(0x00, PE | ctl, 200, 1);
                }
                i.read(0x14, 200, 1);
                i.read(0x18, 200, 1);
                if case == 1 {
                    i.write(0x00, PE | STOP, 200, 1);
                }
            }
            run(&mut i, &mut slave);
            if case == 2 {
                // Repeated START: SB alone, bus still owned.
                assert_eq!(i.sr1 & (SB | TXE | BTF), SB, "case {case}");
                assert_eq!(i.read(0x18, 0, 1) & 3, 3, "case {case}");
                continue;
            }
            assert!(i.scl && i.sda, "case {case}");
            assert_eq!(i.read(0x00, 0, 1) & STOP, 0, "case {case}");
            assert_eq!(i.read(0x18, 0, 1) & 3, 0, "case {case}");
        }
    }
}
