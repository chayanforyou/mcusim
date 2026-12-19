//! A general-purpose SPI controller (SPI2 / HSPI, SPI3 / VSPI; ESP32
//! Technical Reference Manual, chapter "SPI Controller") as a master.
//!
//! Setting CMD.USR runs a user transaction: CS goes active, then the
//! command (USER2, `bitlen` + 1 bits of its low 16 bits, low byte first),
//! address (ADDR then SLV_WR_STATUS, high byte first), dummy (USER1
//! cycles, SCK held idle with USR_DUMMY_IDLE) and data phases, each enabled
//! by its USER bit. Data: full duplex (DOUTDIN) shifts MOSI_DLEN + 1 bits
//! out of W0–W15 (MISO_DLEN + 1 with USR_MISO alone) and samples MISO into
//! the same bit positions; half duplex sends MOSI_DLEN + 1 bits, then
//! reads MISO_DLEN + 1 bits into the buffer from W0. USR_MOSI_HIGHPART /
//! USR_MISO_HIGHPART move the data to W8–W15. Bytes go W0 low byte first;
//! within a byte MSB first unless CTRL WR_BIT_ORDER / RD_BIT_ORDER (which
//! also apply to the command and address). SCK idles at PIN CK_IDLE_EDGE
//! (CPOL); data changes on the rising SCK edge when USER CK_OUT_EDGE is
//! set, on the falling one otherwise, and MISO is sampled on the other
//! edge (so CPHA = CK_OUT_EDGE xor CPOL, as Arduino and ESP-IDF set modes
//! 0–3). Clock: APB with CLOCK.CLK_EQU_SYSCLK, else APB / ((CLKDIV_PRE + 1)
//! (CLKCNT_N + 1)), at 50 % duty. CS0–CS2 go active (low, or high with
//! PIN MASTER_CS_POL) for the transaction unless disabled by PIN CSn_DIS,
//! and stay active with CS_KEEP_ACTIVE; USER CS_SETUP puts CTRL2
//! SETUP_TIME + 1 SCK periods between CS and the first edge, USER CS_HOLD
//! CTRL2 HOLD_TIME periods after the last one. When the transaction ends,
//! CMD.USR clears and SLAVE TRANS_DONE is set (an interrupt with SLAVE
//! TRANS_INTEN).
//!
//! Checked with Arduino's SPI library and a register-level program (tests
//! `arduino_spi.rs`, `chip.rs`). Reset values are the field defaults of
//! ESP-IDF's `spi_reg.h`. Assumed: the CS setup / hold and dummy timing in
//! whole SCK periods, MOSI low after reset, holding its last bit after a
//! transaction; MISO sampled at the SCK edge itself (CK_I_EDGE and the
//! MISO / MOSI delay modes are ignored); edges fall on whole CPU cycles, so
//! SCK is at most half the CPU clock (40 MHz at an 80 MHz CPU). Not
//! modelled: the clock's H / L duty fields, CK_DIS, MASTER_CK_SEL,
//! byte-order (RD/WR_BYTE_ORDER), dual / quad modes, the *_HOLD pauses,
//! slave mode, DMA, the CRC.

use std::collections::VecDeque;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ev {
    Sck(bool),
    Mosi(bool),
    /// The enabled chip selects go active (true) or idle.
    Cs(bool),
    /// Store MISO in data buffer word `w`, bit `b`.
    Sample {
        w: u8,
        b: u8,
    },
    Done,
}

/// One SCK cycle of a transaction.
#[derive(Debug, Clone, Copy)]
struct Slot {
    out: Option<bool>,
    sample: Option<(u8, u8)>,
    clock: bool,
}

/// A phase of a transaction; the data phase is full duplex (`Duplex`) or
/// out, then in.
#[derive(Debug, Clone, Copy)]
enum Phase {
    Cmd,
    Addr,
    Dummy,
    Duplex,
    Out,
    In,
}

/// A running transaction. Its SCK cycles are queued one at a time, just
/// before they are due, so memory stays small however long it is (the
/// 24-bit DLEN fields allow 2^24 data bits).
#[derive(Debug, Clone)]
struct Trans {
    /// The registers when it started: the data it sends.
    regs: [u32; 256],
    /// The phases with their lengths in SCK cycles.
    phases: Vec<(Phase, u32)>,
    /// Time of the first SCK cycle, the SCK period, the clock mode.
    t0: u64,
    p: u64,
    cpol: bool,
    cpha: bool,
    /// The next cycle to queue; how many there are.
    next: u32,
    len: u32,
    /// The CS hold time after the last cycle.
    hold: u64,
}

impl Trans {
    /// Half period `k` from the first SCK cycle.
    fn edge(&self, k: u32) -> u64 {
        self.t0 + u64::from(k) * self.p / 2
    }

    /// SCK cycle `i`.
    fn slot(&self, mut i: u32) -> Slot {
        let r = &self.regs;
        let on = |bit: u32| r[USER] & 1 << bit != 0;
        let lsb_out = r[CTRL] & 1 << 26 != 0;
        let lsb_in = r[CTRL] & 1 << 25 != 0;
        // Bit `i` of a byte stream: (byte index, bit in the byte).
        let pos = |i: u32, lsb: bool| (i / 8, if lsb { i % 8 } else { 7 - i % 8 });
        // Data buffer location of data bit `i` from word `base`.
        let at = |i: u32, base: u32, lsb: bool| {
            let (byte, b) = pos(i % 512, lsb);
            ((base + byte / 4) as u8 % 16, (8 * (byte % 4) + b) as u8)
        };
        let tx = |i| {
            let (w, b) = at(i, if on(25) { 8 } else { 0 }, lsb_out);
            r[W0 + w as usize] >> b & 1 != 0
        };
        let rx = |i| at(i, if on(24) { 8 } else { 0 }, lsb_in);
        let slot = |out, sample| Slot {
            out,
            sample,
            clock: true,
        };
        for &(phase, n) in &self.phases {
            if i >= n {
                i -= n;
                continue;
            }
            return match phase {
                Phase::Cmd => {
                    let (byte, b) = pos(i, lsb_out);
                    slot(Some(r[USER2] >> (8 * (byte % 2) + b) & 1 != 0), None)
                }
                Phase::Addr => {
                    let (byte, b) = pos(i, lsb_out);
                    let w = r[if byte < 4 { ADDR } else { SLV_WR_STATUS }];
                    slot(Some(w >> (8 * (3 - byte % 4) + b) & 1 != 0), None)
                }
                Phase::Dummy => Slot {
                    out: None,
                    sample: None,
                    clock: !on(26),
                },
                Phase::Duplex => slot(on(27).then(|| tx(i)), on(28).then(|| rx(i))),
                Phase::Out => slot(Some(tx(i)), None),
                Phase::In => slot(None, Some(rx(i))),
            };
        }
        unreachable!("SCK cycle {i} past the end of the transaction")
    }
}

const CMD: usize = 0;
const ADDR: usize = 1; // 0x04
const CTRL: usize = 0x08 / 4;
const CTRL2: usize = 0x14 / 4;
const CLOCK: usize = 0x18 / 4;
const USER: usize = 0x1c / 4;
const USER1: usize = 0x20 / 4;
const USER2: usize = 0x24 / 4;
const MOSI_DLEN: usize = 0x28 / 4;
const MISO_DLEN: usize = 0x2c / 4;
const SLV_WR_STATUS: usize = 0x30 / 4;
const PIN: usize = 0x34 / 4;
const SLAVE: usize = 0x38 / 4;
const W0: usize = 0x80 / 4;

const USR: u32 = 1 << 18;
const TRANS_DONE: u32 = 1 << 4;
const TRANS_INTEN: u32 = 1 << 9;

/// One controller.
#[derive(Debug, Clone)]
pub(crate) struct Spi {
    regs: [u32; 256],
    queue: VecDeque<(u64, Ev)>,
    /// Output signal levels.
    pub sck: bool,
    pub mosi: bool,
    pub cs: [bool; 3],
    busy: bool,
    trans: Option<Trans>,
}

impl Spi {
    pub fn new() -> Self {
        let mut regs = [0; 256];
        for (k, v) in [
            (CTRL, 0x0020_a400),
            (0x0c / 4, 0x5fff_0000),
            (CTRL2, 0x11),
            (CLOCK, 0x8000_3043),
            (USER, 0x8000_0040),
            (USER1, 0x5c00_0007),
            (USER2, 0x7000_0000),
            (PIN, 0x6),
            (SLAVE, TRANS_INTEN),
            (0x3c / 4, 1 << 25),
            (0x3fc / 4, 0x0160_4270),
        ] {
            regs[k] = v;
        }
        let mut s = Self {
            regs,
            queue: VecDeque::new(),
            sck: false,
            mosi: false,
            cs: [true; 3],
            busy: false,
            trans: None,
        };
        s.idle();
        s
    }

    /// The interrupt line.
    pub fn irq(&self) -> bool {
        self.regs[SLAVE] & (TRANS_DONE | TRANS_INTEN) == TRANS_DONE | TRANS_INTEN
    }

    pub fn next_event(&self) -> u64 {
        self.queue.front().map_or(u64::MAX, |e| e.0)
    }

    pub fn read(&self, off: u32) -> u32 {
        let k = off as usize / 4;
        match k {
            CMD => self.regs[CMD] & !USR | if self.busy { USR } else { 0 },
            _ => self.regs.get(k).copied().unwrap_or(0),
        }
    }

    /// Write a register; true if the pins may change.
    pub fn write(&mut self, off: u32, v: u32, now: u64, cpu_div: u64) -> bool {
        let k = off as usize / 4;
        let Some(r) = self.regs.get_mut(k) else {
            return false;
        };
        *r = v;
        match k {
            CMD if v & USR != 0 && !self.busy => {
                self.start(now, cpu_div);
                false
            }
            PIN if !self.busy => self.idle(),
            _ => false,
        }
    }

    /// Set the idle levels of SCK and the chip selects; true if one changed.
    fn idle(&mut self) -> bool {
        let pin = self.regs[PIN];
        let keep = pin & 1 << 30 != 0;
        let before = (self.sck, self.cs);
        self.sck = pin & 1 << 29 != 0;
        self.cs = self.cs_levels(keep);
        before != (self.sck, self.cs)
    }

    /// The chip-select levels with the enabled ones `active` or not.
    fn cs_levels(&self, active: bool) -> [bool; 3] {
        let pin = self.regs[PIN];
        std::array::from_fn(|n| {
            let on = active && pin & 1 << n == 0;
            let pol = pin >> (6 + n) & 1 != 0;
            on == pol
        })
    }

    /// SCK period in CPU cycles (at least 2).
    fn period(&self, cpu_div: u64) -> u64 {
        let c = self.regs[CLOCK];
        let apb = if c & 1 << 31 != 0 {
            1
        } else {
            u64::from((c >> 18 & 0x1fff) + 1) * u64::from((c >> 12 & 0x3f) + 1)
        };
        (apb * cpu_div).max(2)
    }

    /// The phases of the transaction the registers describe.
    fn phases(&self) -> Vec<(Phase, u32)> {
        let user = self.regs[USER];
        let on = |bit: u32| user & 1 << bit != 0;
        let mut v = Vec::new();
        if on(31) {
            v.push((Phase::Cmd, (self.regs[USER2] >> 28) + 1));
        }
        if on(30) {
            v.push((Phase::Addr, (self.regs[USER1] >> 26) + 1));
        }
        if on(29) {
            v.push((Phase::Dummy, (self.regs[USER1] & 0xff) + 1));
        }
        let (mosi, miso) = (on(27), on(28));
        let mosi_n = (self.regs[MOSI_DLEN] & 0xff_ffff) + 1;
        let miso_n = (self.regs[MISO_DLEN] & 0xff_ffff) + 1;
        if on(0) && (mosi || miso) {
            v.push((Phase::Duplex, if mosi { mosi_n } else { miso_n }));
        } else {
            if mosi {
                v.push((Phase::Out, mosi_n));
            }
            if miso {
                v.push((Phase::In, miso_n));
            }
        }
        v
    }

    fn start(&mut self, now: u64, cpu_div: u64) {
        let p = self.period(cpu_div);
        let user = self.regs[USER];
        let ctrl2 = self.regs[CTRL2];
        let cpol = self.regs[PIN] & 1 << 29 != 0;
        let setup = if user & 1 << 5 != 0 {
            u64::from(ctrl2 & 15) + 1
        } else {
            0
        };
        let hold = if user & 1 << 4 != 0 {
            u64::from(ctrl2 >> 4 & 15)
        } else {
            0
        };
        let phases = self.phases();
        self.trans = Some(Trans {
            regs: self.regs,
            len: phases.iter().map(|ph| ph.1).sum(),
            phases,
            t0: now + setup * p,
            p,
            cpol,
            cpha: (user & 1 << 7 != 0) != cpol,
            next: 0,
            hold: hold * p,
        });
        self.busy = true;
        self.queue.push_back((now, Ev::Cs(true)));
        self.fill();
    }

    /// Queue SCK cycles until the next one to queue starts after the first
    /// queued event, and TRANS_DONE after the last one.
    fn fill(&mut self) {
        let Some(t) = &mut self.trans else {
            return;
        };
        let q = &mut self.queue;
        // `next == len` stands for TRANS_DONE.
        while t.next <= t.len && !q.front().is_some_and(|e| e.0 < t.edge(2 * t.next)) {
            let i = t.next;
            t.next += 1;
            if i == t.len {
                insert(q, t.edge(2 * i) + t.hold, Ev::Done);
                break;
            }
            let s = t.slot(i);
            let (lead, trail) = (t.edge(2 * i + 1), t.edge(2 * i + 2));
            let (set_at, sample_at) = if t.cpha {
                (lead, trail)
            } else {
                (t.edge(2 * i), lead)
            };
            if let Some(b) = s.out {
                insert(q, set_at, Ev::Mosi(b));
            }
            if s.clock {
                insert(q, lead, Ev::Sck(!t.cpol));
                insert(q, trail, Ev::Sck(t.cpol));
            }
            if let Some((w, b)) = s.sample {
                insert(q, sample_at, Ev::Sample { w, b });
            }
        }
    }

    /// Handle the events due at `now`; `miso` is the MISO level. True if
    /// an output changed.
    pub fn service(&mut self, now: u64, miso: bool) -> bool {
        let mut changed = false;
        loop {
            self.fill();
            let Some(&(at, ev)) = self.queue.front() else {
                break;
            };
            if at > now {
                break;
            }
            self.queue.pop_front();
            let set = |x: &mut bool, l: bool| std::mem::replace(x, l) != l;
            match ev {
                Ev::Sck(l) => changed |= set(&mut self.sck, l),
                Ev::Mosi(l) => changed |= set(&mut self.mosi, l),
                Ev::Cs(on) => {
                    let cs = self.cs_levels(on);
                    changed |= std::mem::replace(&mut self.cs, cs) != cs;
                }
                Ev::Sample { w, b } => {
                    let r = &mut self.regs[W0 + w as usize];
                    *r = *r & !(1 << b) | u32::from(miso) << b;
                }
                Ev::Done => {
                    self.busy = false;
                    self.trans = None;
                    self.regs[CMD] &= !USR;
                    self.regs[SLAVE] |= TRANS_DONE;
                    changed |= self.idle();
                }
            }
        }
        changed
    }
}

/// Insert `ev` at `at`, after the events at the same time.
fn insert(q: &mut VecDeque<(u64, Ev)>, at: u64, ev: Ev) {
    q.insert(q.partition_point(|e| e.0 <= at), (at, ev));
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOUTDIN: u32 = 1;
    const USR_MOSI: u32 = 1 << 27;
    const USR_MISO: u32 = 1 << 28;

    /// What one transaction put on the lines.
    #[derive(Debug, Default)]
    struct Trace {
        /// (time, MOSI) at each SCK edge that is the sampling edge.
        bits: Vec<(u64, bool)>,
        /// SCK level whenever CS0 went active, and at the end.
        idle: Vec<bool>,
        cs_low: Option<(u64, u64)>,
    }

    /// Run `s` to the end with MISO from `miso(bit index)`; `sample_rising`
    /// says on which SCK edge the slave samples.
    fn run(s: &mut Spi, sample_rising: bool, miso: impl Fn(usize) -> bool) -> Trace {
        let mut t = Trace::default();
        let (mut sck, mut cs) = (s.sck, s.cs[0]);
        let mut n = 0;
        while s.next_event() != u64::MAX {
            let at = s.next_event();
            s.service(at, miso(n));
            if s.sck != sck && s.sck == sample_rising {
                t.bits.push((at, s.mosi));
                n += 1;
            }
            if s.cs[0] != cs {
                if !s.cs[0] {
                    t.idle.push(sck);
                    t.cs_low = Some((at, 0));
                } else if let Some(c) = &mut t.cs_low {
                    c.1 = at;
                }
            }
            (sck, cs) = (s.sck, s.cs[0]);
        }
        t.idle.push(s.sck);
        t
    }

    fn bits(t: &Trace) -> Vec<bool> {
        t.bits.iter().map(|b| b.1).collect()
    }

    fn byte_bits(v: u32, n: u32, lsb: bool) -> Vec<bool> {
        (0..n)
            .map(|i| v >> if lsb { i } else { n - 1 - i } & 1 != 0)
            .collect()
    }

    /// A master as Arduino's SPI library leaves it: duplex, CS0 enabled.
    fn master(clock: u32) -> Spi {
        let mut s = Spi::new();
        for (off, v) in [(0x08, 0), (0x14, 0), (0x34, 0), (0x38, 0), (0x18, clock)] {
            s.write(off, v, 0, 1);
        }
        s.write(0x1c, USR_MOSI | USR_MISO | DOUTDIN, 0, 1);
        s
    }

    /// 1 MHz at 80 MHz APB: CLKDIV_PRE 9, CLKCNT_N 7.
    const MHZ1: u32 = 9 << 18 | 7 << 12 | 4;

    #[test]
    fn shifts_a_byte_in_mode_0_and_reads_miso() {
        let mut s = master(MHZ1);
        s.write(0x28, 7, 0, 1);
        s.write(0x2c, 7, 0, 1);
        s.write(0x80, 0xa5, 0, 1);
        s.write(0x00, USR, 0, 1);
        assert_eq!(s.read(0x00) & USR, USR);
        // MISO answers 0x3C.
        let t = run(&mut s, true, |n| 0x3c >> (7 - n.min(7)) & 1 != 0);
        assert_eq!(bits(&t), byte_bits(0xa5, 8, false));
        let rises: Vec<u64> = t.bits.iter().map(|b| b.0).collect();
        assert_eq!(rises, [40, 120, 200, 280, 360, 440, 520, 600]);
        assert_eq!(t.idle, [false, false]);
        assert_eq!(t.cs_low, Some((0, 640)));
        assert_eq!(s.read(0x80), 0x3c);
        assert_eq!(s.read(0x00) & USR, 0);
        assert_eq!(s.read(0x38) & TRANS_DONE, TRANS_DONE);
    }

    #[test]
    fn modes_1_to_3_and_lsb_first() {
        // (CK_IDLE_EDGE, CK_OUT_EDGE) per mode, as ESP-IDF sets them, and
        // the edge a slave samples on.
        for (mode, idle, out_edge, rising) in [
            (1, false, true, false),
            (2, true, true, false),
            (3, true, false, true),
        ] {
            let mut s = master(MHZ1);
            s.write(0x34, u32::from(idle) << 29, 0, 1);
            s.write(0x1c, s.read(0x1c) | u32::from(out_edge) << 7, 0, 1);
            s.write(0x08, 1 << 26 | 1 << 25, 0, 1);
            s.write(0x28, 7, 0, 1);
            s.write(0x80, 0x2c, 0, 1);
            assert_eq!(s.sck, idle);
            s.write(0x00, USR, 0, 1);
            let t = run(&mut s, rising, |_| true);
            assert_eq!(bits(&t), byte_bits(0x2c, 8, true), "mode {mode}");
            assert_eq!(t.idle, [idle, idle], "mode {mode}");
            // Data is stable half a period before the sampling edge.
            assert_eq!(t.bits[0].0, if mode == 2 { 40 } else { 80 }, "mode {mode}");
        }
    }

    #[test]
    fn odd_lengths_and_the_high_part() {
        let mut s = master(MHZ1);
        // 12 bits MSB first: byte 0, then the top 4 bits of byte 1.
        s.write(0x28, 11, 0, 1);
        s.write(0x80, 0xb0a5, 0, 1);
        s.write(0x00, USR, 0, 1);
        let t = run(&mut s, true, |_| false);
        let mut want = byte_bits(0xa5, 8, false);
        want.extend(byte_bits(0xb, 4, false));
        assert_eq!(bits(&t), want);
        // MOSI from W8 with USR_MOSI_HIGHPART, half duplex.
        s.write(0x1c, USR_MOSI | 1 << 25, 0, 1);
        s.write(0x28, 7, 0, 1);
        s.write(0xa0, 0x81, 0, 1);
        s.write(0x00, USR, 1000, 1);
        assert_eq!(
            bits(&run(&mut s, true, |_| false)),
            byte_bits(0x81, 8, false)
        );
    }

    #[test]
    fn half_duplex_command_address_dummy_then_read() {
        let mut s = master(MHZ1);
        // Command 0x03 (8 bits), 24-bit address 0x123456, 4 dummy cycles,
        // then 8 bits in.
        let user = 1 << 31 | 1 << 30 | 1 << 29 | USR_MISO;
        s.write(0x1c, user, 0, 1);
        s.write(0x24, 7 << 28 | 0x03, 0, 1);
        s.write(0x20, 23 << 26 | 3, 0, 1);
        s.write(0x04, 0x1234_5600, 0, 1);
        s.write(0x2c, 7, 0, 1);
        s.write(0x00, USR, 0, 1);
        let t = run(&mut s, true, |n| {
            (36..44).contains(&n) && (0x96 >> (43 - n)) & 1 != 0
        });
        let b = bits(&t);
        assert_eq!(b.len(), 8 + 24 + 4 + 8);
        assert_eq!(b[..8], byte_bits(0x03, 8, false));
        assert_eq!(b[8..32], byte_bits(0x12_3456, 24, false));
        assert_eq!(s.read(0x80) & 0xff, 0x96);
    }

    #[test]
    fn clock_divider_cs_timing_and_the_interrupt() {
        // CLK_EQU_SYSCLK at 240 MHz CPU (3 CPU cycles per APB cycle): an
        // 80 MHz SCK is 3 CPU cycles.
        assert_eq!(master(1 << 31).period(3), 3);
        // PRE 1, N 4: 80 MHz / 10 = 8 MHz.
        assert_eq!(master(1 << 18 | 4 << 12).period(1), 10);
        // At least two CPU cycles.
        assert_eq!(master(1 << 31).period(1), 2);

        let mut s = master(MHZ1);
        s.write(0x14, 2 | 3 << 4, 0, 1);
        s.write(0x1c, s.read(0x1c) | 1 << 5 | 1 << 4, 0, 1);
        // CS1 only, active high.
        s.write(0x34, 1 | 1 << 2 | 1 << 7, 0, 1);
        assert_eq!(s.cs, [true, false, true]);
        s.write(0x28, 7, 0, 1);
        s.write(0x38, TRANS_INTEN, 0, 1);
        s.write(0x00, USR, 0, 1);
        let mut first = None;
        let mut sck = false;
        while s.next_event() != u64::MAX {
            let at = s.next_event();
            s.service(at, false);
            assert_eq!(s.cs, [true, s.busy, true]);
            if s.sck && !sck {
                first.get_or_insert(at);
            }
            sck = s.sck;
        }
        // Setup 3 periods, then 8 bits, then hold 3 periods.
        assert_eq!(first, Some(3 * 80 + 40));
        assert!(s.irq());
        s.write(0x38, TRANS_INTEN, 0, 1);
        assert!(!s.irq());
    }

    #[test]
    fn the_longest_transaction_is_queued_a_few_cycles_at_a_time() {
        let mut s = master(MHZ1);
        s.write(0x28, 0xff_ffff, 0, 1);
        s.write(0x80, 0xa5, 0, 1);
        s.write(0x00, USR, 0, 1);
        assert!(s.queue.len() < 16, "{} events queued", s.queue.len());
        // The first bytes as usual; the queue stays small.
        let mut sck = s.sck;
        let mut rises = Vec::new();
        while rises.len() < 16 {
            let at = s.next_event();
            s.service(at, false);
            if s.sck && !sck {
                rises.push((at, s.mosi));
            }
            sck = s.sck;
            assert!(s.queue.len() < 16);
        }
        assert_eq!(rises[1].0, 120);
        assert_eq!(
            rises[..8].iter().map(|r| r.1).collect::<Vec<_>>(),
            byte_bits(0xa5, 8, false)
        );
        // TRANS_DONE after 2^24 bits (16.8 s at 1 MHz).
        let t = s.trans.as_ref().unwrap();
        assert_eq!(t.edge(2 * t.len), (1 << 24) * 80);

        // 4096 bits at the fastest clock run to the end with a short queue.
        let mut s = master(1 << 31);
        s.write(0x28, 4095, 0, 1);
        s.write(0x00, USR, 0, 1);
        let (mut most, mut end) = (0, 0);
        while s.next_event() != u64::MAX {
            end = s.next_event();
            s.service(end, false);
            most = most.max(s.queue.len());
        }
        assert!(most < 16);
        assert_eq!(end, 4096 * 2);
        assert_eq!(s.read(0x38) & TRANS_DONE, TRANS_DONE);
    }
}
