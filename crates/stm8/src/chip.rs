//! The chip: memory map, clock, interrupts, low-power modes and the run
//! loop. Time is counted in fMASTER cycles; `epoch` ties them to seconds,
//! since the program may change the clock and HALT stops it.

use st_periph::{I2c, Spi};

use crate::adc::Adc;
use crate::cpu::{Bus, Cpu, State, MASKED};
use crate::memory::{Memory, Programmer};
use crate::pins::{analog_pin, pin_of, pins_at, Drive, Port, Signal, PADS, PINS, PIN_NAMES};
use crate::registers::{i2c_read, i2c_write, spi_read, spi_write, ByteTimer, ByteUart};

const RAM: usize = 0x400;
/// Internal oscillators (Hz).
const HSI: f64 = 16e6;
const LSI: f64 = 128e3;

// Clock controller: offsets from 0x50C0 and values of SWR.
const ICKR: usize = 0;
const ECKR: usize = 1;
const CMSR: usize = 3;
const SWR: usize = 4;
const SWCR: usize = 5;
const CKDIVR: usize = 6;
const PCKENR1: usize = 7;
const PCKENR2: usize = 10;
const USE_HSI: u8 = 0xe1;
const USE_LSI: u8 = 0xd2;
const USE_HSE: u8 = 0xb4;

// Reset flags (RST_SR).
const ILLOPF: u8 = 1 << 2;
const IWDGF: u8 = 1 << 1;
const WWDGF: u8 = 1;

/// Most outputs that can share a pin.
const TAKERS: usize = 2;
/// Sets of pins, a bit for each.
const ALL_PINS: u32 = (1 << PINS) - 1;

/// Interrupt numbers of the ports' external interrupts start here.
const EXTI0: u32 = 3;

/// A change of what a pin drives.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PinEvent {
    /// Time (s).
    pub time: f64,
    /// Pin index, as in [`PIN_NAMES`](crate::PIN_NAMES).
    pub pin: usize,
    /// What it drives from now on.
    pub drive: Drive,
}

/// Independent watchdog: LSI / 4 to / 256, 8 bits.
#[derive(Clone, Debug)]
struct Iwdg {
    /// Seconds at which it resets the chip, once started.
    due: f64,
    prescaler: u8,
    reload: u8,
    /// PR and RLR may be written.
    open: bool,
}

/// Everything around the core.
#[derive(Clone, Debug)]
struct System {
    memory: Memory,
    programmer: Programmer,
    ram: Vec<u8>,
    ports: [Port; 6],
    tim: [ByteTimer; 3],
    uart: ByteUart,
    spi: Spi,
    i2c: I2c,
    adc: Adc,

    /// Crystal or external clock on OSCIN (Hz).
    hse: f64,
    clk: [u8; 16],
    master: f64,
    /// The core's cycles in fMASTER cycles, as a power of two.
    cpu_shift: u32,
    /// Cycle and second at which the present clock began.
    epoch: (u64, f64),
    now: u64,
    next: u64,
    clock_changed: bool,
    /// Interrupt requests, to be worked out again when something changed.
    requests: u32,
    stale: bool,
    /// The core stands still until this cycle (flash programming).
    stopped_until: u64,

    /// EXTI_CR1 and CR2, requests latched by port, software priorities.
    exti: [u8; 2],
    exti_seen: u8,
    priority: [u8; 8],
    /// The core's I bits: EXTI_CR1 and CR2 are written only at level 3.
    masked: bool,

    reset_flags: u8,
    reset_due: Option<u8>,
    iwdg: Iwdg,
    /// WWDG_CR, WWDG_WR and the cycle at which the counter last changed.
    wwdg: [u8; 2],
    wwdg_from: u64,
    /// AWU_CSR, APR, TBR; when it wakes the chip (s).
    awu: [u8; 3],
    awu_at: f64,
    beep: u8,
    beep_level: bool,
    beep_at: f64,

    ext: [Option<bool>; PINS],
    analog: [f64; PINS],
    levels: [bool; PINS],
    takers: [[Option<Signal>; TAKERS]; PINS],
    drives: [Drive; PINS],
    events: Vec<PinEvent>,
    /// Serial bytes sent before `epoch`: (time, byte).
    sent: Vec<(f64, u8)>,
    vdd: f64,
}

impl System {
    fn new(memory: Memory, hse: f64) -> Self {
        let mut clk = [0; 16];
        clk[ICKR] = 0x01;
        clk[CMSR] = USE_HSI;
        clk[SWR] = USE_HSI;
        clk[CKDIVR] = 0x18;
        clk[PCKENR1] = 0xff;
        clk[PCKENR2] = 0xff;
        let mut ports = [Port::default(); 6];
        ports[3].regs[3] = 0x02;
        let mut s = Self {
            memory,
            programmer: Programmer::default(),
            ram: vec![0; RAM],
            ports,
            tim: [1, 2, 4].map(ByteTimer::new),
            uart: ByteUart::new(),
            spi: Spi::new(1, true),
            i2c: I2c::new(1),
            adc: Adc::default(),
            hse,
            clk,
            master: HSI / 8.0,
            cpu_shift: 0,
            epoch: (0, 0.0),
            now: 0,
            next: 0,
            clock_changed: false,
            requests: 0,
            stale: true,
            stopped_until: 0,
            exti: [0; 2],
            exti_seen: 0,
            priority: [0xff; 8],
            masked: true,
            reset_flags: 0,
            reset_due: None,
            iwdg: Iwdg {
                due: f64::INFINITY,
                prescaler: 0,
                reload: 0xff,
                open: false,
            },
            wwdg: [0x7f; 2],
            wwdg_from: 0,
            awu: [0, 0x3f, 0],
            awu_at: f64::INFINITY,
            beep: 0x1f,
            beep_level: false,
            beep_at: f64::INFINITY,
            ext: [None; PINS],
            analog: [0.0; PINS],
            levels: [false; PINS],
            takers: Default::default(),
            drives: [Drive::Float; PINS],
            events: vec![],
            sent: vec![],
            vdd: 5.0,
        };
        // The option bytes may start the independent watchdog.
        if s.memory.option(3) & 2 != 0 {
            s.start_iwdg();
        }
        s.list_takers();
        s.refresh(0, ALL_PINS);
        s
    }

    fn time_of(&self, cycle: u64) -> f64 {
        self.epoch.1 + (cycle as f64 - self.epoch.0 as f64) / self.master
    }

    /// From now on, which is second `t`, cycles count anew.
    fn begin_epoch(&mut self, t: f64) {
        let log = std::mem::take(&mut self.uart.usart.log);
        let sent = log
            .into_iter()
            .map(|(c, b)| (self.time_of(c), b))
            .collect::<Vec<_>>();
        self.sent.extend(sent);
        self.epoch = (self.now, t);
    }

    fn cycle_at(&self, t: f64) -> u64 {
        if t.is_infinite() {
            return u64::MAX;
        }
        let c = self.epoch.0 as f64 + ((t - self.epoch.1) * self.master - 1e-6).ceil();
        c.max(0.0) as u64
    }

    // ---- clock -------------------------------------------------------------

    /// Frequency of fMASTER from the clock registers.
    fn master_clock(&self) -> f64 {
        match self.clk[CMSR] {
            USE_LSI => LSI,
            USE_HSE => self.hse,
            _ => HSI / f64::from(1u8 << (self.clk[CKDIVR] >> 3 & 3)),
        }
    }

    fn clock_read(&self, off: usize) -> u8 {
        let v = self.clk[off];
        match off {
            // The oscillators are ready as soon as they are on.
            ICKR => v & !0x12 | (v & 0x09) << 1,
            ECKR => v & 1 | (v & 1) << 1,
            _ => v,
        }
    }

    fn clock_write(&mut self, off: usize, v: u8) {
        match off {
            CMSR => {}
            SWR => {
                if [USE_HSI, USE_LSI, USE_HSE].contains(&v) {
                    self.clk[SWR] = v;
                    match v {
                        USE_HSI => self.clk[ICKR] |= 1,
                        USE_LSI => self.clk[ICKR] |= 8,
                        _ => self.clk[ECKR] |= 1,
                    }
                    // Automatic switching, or ready for SWEN.
                    self.clk[SWCR] |= 8;
                    self.switch_clock();
                }
            }
            SWCR => {
                self.clk[SWCR] = v & (self.clk[SWCR] | !8) & 0x0e;
                self.switch_clock();
            }
            CKDIVR => {
                self.clk[CKDIVR] = v & 0x1f;
                self.clock_changed = true;
            }
            _ => {
                self.clk[off] = v;
                if off == PCKENR1 {
                    for (t, bit) in self.tim.iter_mut().zip([7, 5, 4]) {
                        t.set_clock(v >> bit & 1 != 0, self.now);
                    }
                }
            }
        }
    }

    fn switch_clock(&mut self) {
        if self.clk[SWCR] & 2 != 0 && self.clk[SWR] != self.clk[CMSR] {
            self.clk[CMSR] = self.clk[SWR];
            self.clock_changed = true;
        }
    }

    // ---- pins --------------------------------------------------------------

    fn output(&self, s: Signal) -> Option<bool> {
        let [tim1, tim2, _] = &self.tim;
        match s {
            Signal::Channel(1, c) => tim1.timer.output(c, false),
            Signal::Channel(_, c) => tim2.timer.output(c, false),
            Signal::ChannelN(c) => tim1.timer.output(c, true),
            Signal::Tx => self
                .uart
                .usart
                .drives_tx()
                .then_some(self.uart.usart.tx_level),
            Signal::Sck => self.spi.drives().then_some(self.spi.sck),
            Signal::Mosi => self.spi.drives().then_some(self.spi.mosi),
            Signal::Scl => self.i2c.enabled().then_some(self.i2c.scl),
            Signal::Sda => self.i2c.enabled().then_some(self.i2c.sda),
            Signal::Beep => (self.beep & 0x20 != 0).then_some(self.beep_level),
            Signal::Rx | Signal::Miso => None,
        }
    }

    /// The outputs that may take a pin; the first to do so wins (assumed for
    /// PD4, which the beeper and TIM2 share).
    const OUTPUTS: [Signal; 15] = [
        Signal::Beep,
        Signal::Tx,
        Signal::Sck,
        Signal::Mosi,
        Signal::Scl,
        Signal::Sda,
        Signal::Channel(2, 1),
        Signal::Channel(2, 2),
        Signal::Channel(2, 3),
        Signal::Channel(1, 1),
        Signal::Channel(1, 2),
        Signal::Channel(1, 3),
        Signal::Channel(1, 4),
        Signal::ChannelN(1),
        Signal::ChannelN(2),
    ];

    fn afr(&self) -> u8 {
        self.memory.option(2)
    }

    fn level_of(&self, s: Signal) -> bool {
        pin_of(s, self.afr()).map_or(true, |k| self.levels[k])
    }

    /// The outputs that may take each pin under the present AFR bits.
    fn list_takers(&mut self) {
        let afr = self.afr();
        self.takers = Default::default();
        for s in Self::OUTPUTS {
            if let Some(k) = pin_of(s, afr) {
                if let Some(free) = self.takers[k].iter_mut().find(|t| t.is_none()) {
                    *free = Some(s);
                }
            }
        }
    }

    /// Recompute what the pins in `which` (bit `k`: pin `k`) drive and read at
    /// `cycle`, and pass level changes on to the interrupts and peripherals.
    fn refresh(&mut self, cycle: u64, which: u32) {
        // The ADC disconnects the pin it looks at from its port.
        let (analog, blind) = self.adc.pins();
        let mut set = which & ALL_PINS;
        while set != 0 {
            let k = set.trailing_zeros() as usize;
            set &= set - 1;
            let (port, bit) = PADS[k];
            let drive = if analog >> k & 1 != 0 {
                Drive::Float
            } else {
                let taken = self.takers[k].iter().flatten().find_map(|&s| {
                    // Timer, UART and beeper outputs are push-pull whatever
                    // CR1 says (assumed: RM0016 §11.8.1 only says that it
                    // depends on the peripheral); the SPI's follow CR1.
                    let push_pull = !matches!(s, Signal::Sck | Signal::Mosi);
                    self.output(s).map(|level| (level, push_pull))
                });
                self.ports[port].drive(bit, taken, port == 1)
            };
            if drive != self.drives[k] {
                self.drives[k] = drive;
                let time = self.time_of(cycle);
                self.events.push(PinEvent {
                    time,
                    pin: k,
                    drive,
                });
            }
            let level = blind >> k & 1 == 0
                && match drive {
                    Drive::High => true,
                    Drive::Low => false,
                    Drive::PullUp => self.ext[k].unwrap_or(true),
                    Drive::Float => self.ext[k].unwrap_or(false),
                };
            if level != self.levels[k] {
                self.levels[k] = level;
                self.level_changed(k, level, cycle);
            }
        }
    }

    fn level_changed(&mut self, k: usize, level: bool, cycle: u64) {
        let (port, bit) = PADS[k];
        if self.ports[port].interrupts(bit) {
            // Sensitivity: falling (and low), rising, falling, both.
            let wanted = match self.exti[0] >> (2 * port) & 3 {
                1 => level,
                3 => true,
                _ => !level,
            };
            if wanted {
                self.exti_seen |= 1 << port;
            }
        }
        let afr = self.afr();
        let on = |s| pin_of(s, afr) == Some(k);
        if on(Signal::Rx) {
            self.uart.usart.rx_edge(level, cycle, 1);
        }
        for (n, channels) in [(1, 4), (2, 3)] {
            for c in 1..=channels {
                if on(Signal::Channel(n, c)) {
                    self.tim[usize::from(n) - 1].input_edge(c, level, cycle);
                }
            }
        }
    }

    // ---- interrupts --------------------------------------------------------

    /// Requests by interrupt number.
    fn requests(&mut self) -> u32 {
        if std::mem::take(&mut self.stale) {
            self.requests = self.find_requests();
        }
        self.requests
    }

    fn find_requests(&mut self) -> u32 {
        let (tx, rx) = self.uart.irq();
        let [t1, t2, t4] = [0, 1, 2].map(|k| self.tim[k].timer.irq());
        let (event, error) = self.i2c.irq();
        let mut exti = u32::from(self.exti_seen);
        // "Falling edge and low level" asks for as long as a pin is Low.
        for (port, p) in self.ports.iter().enumerate().take(4) {
            let on = p.regs[4] & !p.regs[2];
            if on != 0 && self.exti[0] >> (2 * port) & 3 == 0 {
                let mut set = pins_at(port, on);
                while set != 0 {
                    if !self.levels[set.trailing_zeros() as usize] {
                        exti |= 1 << port;
                    }
                    set &= set - 1;
                }
            }
        }
        [
            (1, self.awu[0] & 0x20 != 0),
            (2, self.clk[SWCR] & 0x0c == 0x0c),
            (10, self.spi.irq()),
            (11, t1 & !2 != 0),
            (12, t1 & 2 != 0),
            (13, t2 & !2 != 0),
            (14, t2 & 2 != 0),
            (17, tx),
            (18, rx),
            (19, event || error),
            (22, self.adc.irq()),
            (23, t4 != 0),
            (24, self.programmer.irq()),
        ]
        .into_iter()
        .filter(|r| r.1)
        .fold(exti << EXTI0, |set, r| set | 1 << r.0)
    }

    /// The I bits that interrupt `n` runs with.
    fn level(&self, n: u32) -> u8 {
        let v = self.priority[(n / 4) as usize] >> (2 * (n % 4));
        // Bit 1 is I1 (CC bit 5), bit 0 is I0 (bit 3).
        (v & 2) << 4 | (v & 1) << 3
    }

    // ---- events ------------------------------------------------------------

    /// Look again at what comes next, after any change.
    fn update_next(&mut self) {
        self.stale = true;
        let beep = self.cycle_at(self.beep_at);
        let awu = self.cycle_at(self.awu_at);
        let iwdg = self.cycle_at(self.iwdg.due);
        self.next = [
            self.tim[0].next_event(),
            self.tim[1].next_event(),
            self.tim[2].next_event(),
            self.uart.usart.next_event(),
            self.spi.next_event(),
            self.i2c.next_event(),
            self.adc.next_event(),
            self.wwdg_due(),
            beep,
            awu,
            iwdg,
        ]
        .into_iter()
        .fold(u64::MAX, u64::min);
    }

    /// Serve every peripheral event due by `now`, in time order.
    fn service(&mut self, now: u64) {
        while self.next <= now {
            let at = self.next;
            let mut outputs = false;
            for t in &mut self.tim {
                if t.next_event() <= at {
                    outputs |= t.service(at);
                }
            }
            if self.uart.usart.next_event() <= at {
                let rx = self.level_of(Signal::Rx);
                outputs |= self.uart.usart.service(at, 1, rx);
            }
            if self.spi.next_event() <= at {
                let miso = self.level_of(Signal::Miso);
                outputs |= self.spi.service(at, 1, miso);
            }
            if self.i2c.next_event() <= at {
                let sda = self.level_of(Signal::Sda);
                outputs |= self.i2c.service(at, 1, sda);
            }
            if self.adc.next_event() <= at {
                if let Some(channel) = self.adc.sample_due() {
                    let v = analog_pin(channel).map_or(0.0, |k| self.analog[k]);
                    self.adc.take_sample(v / self.vdd);
                } else {
                    self.adc.service(at);
                    outputs = true;
                }
            }
            if self.wwdg_due() <= at {
                self.reset_due = Some(WWDGF);
                self.wwdg[0] = 0x7f;
            }
            outputs |= self.slow_events(at);
            if outputs {
                self.refresh(at, ALL_PINS);
            }
            self.update_next();
        }
    }

    /// Events of what runs from the LSI, due by cycle `at`; true if an
    /// output changed.
    fn slow_events(&mut self, at: u64) -> bool {
        if self.cycle_at(self.iwdg.due) <= at {
            self.reset_due = Some(IWDGF);
            self.iwdg.due = f64::INFINITY;
        }
        if self.cycle_at(self.awu_at) <= at {
            self.awu[0] |= 0x20;
            self.awu_at = f64::INFINITY;
        }
        let beep = self.cycle_at(self.beep_at) <= at;
        if beep {
            self.beep_level = !self.beep_level;
            self.beep_at += self.beep_half();
        }
        beep
    }

    // ---- slow peripherals --------------------------------------------------

    /// Half a period of the beeper (s).
    fn beep_half(&self) -> f64 {
        let div = f64::from((self.beep & 31) + 2);
        let ratio = [8.0, 4.0, 2.0, 2.0][usize::from(self.beep >> 6)];
        ratio * div / LSI / 2.0
    }

    fn write_beep(&mut self, v: u8) {
        let was = self.beep & 0x20 != 0;
        self.beep = v;
        if v & 0x20 == 0 || v & 31 == 31 {
            self.beep_level = false;
            self.beep_at = f64::INFINITY;
        } else if !was || self.beep_at.is_infinite() {
            self.beep_at = self.time_of(self.now) + self.beep_half();
        }
    }

    /// Start the interval of the auto-wakeup, on entering WFI or HALT.
    fn arm_awu(&mut self) {
        let [csr, apr, tbr] = self.awu;
        if csr & 0x10 == 0 || tbr & 15 == 0 {
            return;
        }
        let ratio = match tbr & 15 {
            14 => 5 << 11,
            15 => 30 << 11,
            n => 1u32 << (n - 1),
        };
        let interval = f64::from(ratio) * f64::from((apr & 63) + 2) / LSI;
        self.awu_at = self.time_of(self.now) + interval;
    }

    /// (Re)start the independent watchdog.
    fn start_iwdg(&mut self) {
        // T = 2 · TLSI · P · R, and 6 LSI periods from the refresh on.
        let prescaler = 4u32 << self.iwdg.prescaler.min(6);
        let periods = 2 * prescaler * (u32::from(self.iwdg.reload) + 1) + 6;
        self.iwdg.due = self.time_of(self.now) + f64::from(periods) / LSI;
    }

    fn write_iwdg(&mut self, off: u32, v: u8) {
        match (off, v) {
            (0, 0xcc) => self.start_iwdg(),
            (0, 0x55) => self.iwdg.open = true,
            (0, _) => {
                self.iwdg.open = false;
                if v == 0xaa && self.iwdg.due.is_finite() {
                    self.start_iwdg();
                }
            }
            (1, _) if self.iwdg.open => self.iwdg.prescaler = v & 7,
            (2, _) if self.iwdg.open => self.iwdg.reload = v,
            _ => {}
        }
    }

    /// fMASTER cycles per count of the window watchdog.
    fn wwdg_step(&self) -> u64 {
        12288 << self.cpu_shift
    }

    /// Its counter now.
    fn wwdg_count(&self) -> u8 {
        let steps = (self.now.saturating_sub(self.wwdg_from)) / self.wwdg_step();
        ((self.wwdg[0] & 0x7f).wrapping_sub(steps as u8)) & 0x7f
    }

    /// When the counter leaves 0x40, if the watchdog is on.
    fn wwdg_due(&self) -> u64 {
        if self.wwdg[0] & 0x80 == 0 {
            return u64::MAX;
        }
        let left = u64::from(self.wwdg[0] & 0x3f) + 1;
        self.wwdg_from + left * self.wwdg_step()
    }

    fn write_wwdg(&mut self, v: u8) {
        let on = self.wwdg[0] & 0x80;
        // A refresh above the window, or without T6, resets the chip.
        if on != 0 && self.wwdg_count() > self.wwdg[1] & 0x7f || (v | on) & 0xc0 == 0x80 {
            self.reset_due = Some(WWDGF);
        }
        self.wwdg[0] = v | on;
        self.wwdg_from = self.now;
    }

    // ---- registers ---------------------------------------------------------

    /// Whether the clock of the peripheral at `a` is on (CLK_PCKENR).
    fn clocked(&self, a: u32) -> bool {
        let (register, bit) = match a {
            0x5200..=0x520f => (PCKENR1, 1),
            0x5210..=0x522f => (PCKENR1, 0),
            0x5230..=0x523f => (PCKENR1, 3),
            0x5250..=0x52ff => (PCKENR1, 7),
            0x5300..=0x533f => (PCKENR1, 5),
            0x5340..=0x53df => (PCKENR1, 4),
            0x53e0..=0x54ff => (PCKENR2, 3),
            _ => return true,
        };
        self.clk[register] >> bit & 1 != 0
    }

    fn read_register(&mut self, a: u32) -> u8 {
        if !self.clocked(a) {
            return 0;
        }
        // Reading may clear flags.
        self.stale = true;
        let now = self.now;
        let off = |base: u32| (a - base) as u16;
        match a {
            0x5000..=0x501d => {
                let (port, r) = ((a - 0x5000) / 5, (a - 0x5000) % 5);
                if r != 1 {
                    return self.ports[port as usize].regs[r as usize];
                }
                (PADS.iter().zip(self.levels))
                    .filter(|(p, level)| p.0 == port as usize && *level)
                    .fold(0, |v, (p, _)| v | 1 << p.1)
            }
            0x505a..=0x5064 => self.programmer.read(off(0x505a)),
            0x50a0 | 0x50a1 => self.exti[(a - 0x50a0) as usize],
            0x50b3 => self.reset_flags,
            0x50c0..=0x50cd => self.clock_read((a - 0x50c0) as usize),
            0x50d1 => self.wwdg[0] & 0x80 | self.wwdg_count(),
            0x50d2 => self.wwdg[1],
            0x50e1 => self.iwdg.prescaler,
            0x50e2 => self.iwdg.reload,
            0x50f0 => {
                let v = self.awu[0];
                self.awu[0] &= !0x20;
                v
            }
            0x50f1 | 0x50f2 => self.awu[(a - 0x50f0) as usize],
            0x50f3 => self.beep,
            0x5200..=0x5207 => spi_read(&mut self.spi, off(0x5200)),
            0x5210..=0x521e => i2c_read(&mut self.i2c, off(0x5210), now),
            0x5230..=0x523a => self.uart.read(off(0x5230)),
            0x5250..=0x526f => self.tim[0].read(off(0x5250), now),
            0x5300..=0x5316 => self.tim[1].read(off(0x5300), now),
            0x5340..=0x5348 => self.tim[2].read(off(0x5340), now),
            0x53e0..=0x540f => self.adc.read(off(0x53e0)),
            0x7f70..=0x7f77 => self.priority[(a - 0x7f70) as usize],
            _ => 0,
        }
    }

    fn write_register(&mut self, a: u32, v: u8) {
        if !self.clocked(a) {
            return;
        }
        let now = self.now;
        let off = |base: u32| (a - base) as u16;
        let mut pins = false;
        match a {
            0x5000..=0x501d => {
                let (port, r) = ((a - 0x5000) / 5, (a - 0x5000) % 5);
                let old = std::mem::replace(&mut self.ports[port as usize].regs[r as usize], v);
                self.refresh(now, pins_at(port as usize, old ^ v));
            }
            0x505a..=0x5064 => self.programmer.write(off(0x505a), v),
            0x50a0 | 0x50a1 if self.masked => self.exti[(a - 0x50a0) as usize] = v,
            0x50b3 => self.reset_flags &= !v,
            0x50c0..=0x50cd => self.clock_write((a - 0x50c0) as usize, v),
            0x50d1 => self.write_wwdg(v),
            0x50d2 => self.wwdg[1] = v & 0x7f,
            0x50e0..=0x50e2 => self.write_iwdg(a - 0x50e0, v),
            0x50f0 => self.awu[0] = self.awu[0] & 0x20 | v & 0x11,
            0x50f1 => self.awu[1] = v & 0x3f,
            0x50f2 => self.awu[2] = v & 0x0f,
            0x50f3 => {
                self.write_beep(v);
                pins = true;
            }
            0x5200..=0x5207 => pins = spi_write(&mut self.spi, off(0x5200), v, now),
            0x5210..=0x521e => pins = i2c_write(&mut self.i2c, off(0x5210), v, now),
            0x5230..=0x523a => {
                let u = |s: &Self| (s.uart.usart.drives_tx(), s.uart.usart.tx_level);
                let before = u(self);
                self.uart.write(off(0x5230), v, now);
                pins = u(self) != before;
            }
            0x5250..=0x526f => pins = self.tim[0].write(off(0x5250), v, now),
            0x5300..=0x5316 => pins = self.tim[1].write(off(0x5300), v, now),
            0x5340..=0x5348 => {
                self.tim[2].write(off(0x5340), v, now);
            }
            0x53e0..=0x540f => {
                // tSTAB: 7 µs, at least a conversion's 14 ADC clocks.
                let wake = (7e-6 * self.master).ceil() as u64;
                self.adc.write(off(0x53e0), v, now, wake);
                pins = true;
            }
            0x7f70..=0x7f77 => self.write_priority((a - 0x7f70) as usize, v),
            _ => {}
        }
        if pins {
            self.refresh(now, ALL_PINS);
        }
        self.update_next();
    }

    /// ITC_SPR: priority 10 (level 0) is refused, and the TLI and the unused
    /// vectors stay at 11.
    fn write_priority(&mut self, k: usize, v: u8) {
        let mut new = 0;
        for shift in [0, 2, 4, 6] {
            let fixed = k == 0 && shift == 0 || k == 7 && shift >= 4;
            let kept = if fixed {
                3
            } else {
                self.priority[k] >> shift & 3
            };
            let wanted = v >> shift & 3;
            new |= if fixed || wanted == 2 { kept } else { wanted } << shift;
        }
        self.priority[k] = new;
    }
}

impl Bus for System {
    #[inline]
    fn read(&mut self, a: u32) -> u8 {
        if let Some(&v) = self.ram.get(a as usize) {
            return v;
        }
        match a {
            0x5000..=0x7fff => self.read_register(a),
            _ => self.memory.get(a).unwrap_or(0),
        }
    }

    #[inline]
    fn write(&mut self, a: u32, v: u8) {
        if let Some(b) = self.ram.get_mut(a as usize) {
            *b = v;
            return;
        }
        match a {
            0x5000..=0x7fff => self.write_register(a, v),
            _ if self.memory.get(a).is_some() => {
                let stop = self.programmer.program(&mut self.memory, a, v);
                if (0x4803..0x4805).contains(&a) {
                    self.list_takers();
                    self.refresh(self.now, ALL_PINS);
                }
                if stop > 0.0 {
                    self.stopped_until = self.now + (stop * self.master) as u64;
                }
            }
            _ => {}
        }
    }

    #[inline]
    fn fetch(&mut self, a: u32) -> u8 {
        (self.memory.get(a)).unwrap_or_else(|| self.ram.get(a as usize).copied().unwrap_or(0))
    }
}

/// An STM8S003F3P6 running a program.
#[derive(Clone, Debug)]
pub struct Stm8 {
    cpu: Cpu,
    sys: System,
    /// Stop [`run_until`](Self::run_until) before each ADC sample, so the
    /// caller can bring the pin voltages up to date.
    pub stop_on_sample: bool,
    sample_stop: bool,
    sample_allowed: bool,
}

impl Stm8 {
    /// A chip with memory contents `memory` (see
    /// [`parse_hex`](crate::parse_hex)) and an external clock or crystal of
    /// `hse` Hz, which the program may choose.
    pub fn new(memory: Memory, hse: f64) -> Self {
        Self {
            cpu: Cpu::default(),
            sys: System::new(memory, hse),
            stop_on_sample: false,
            sample_stop: false,
            sample_allowed: false,
        }
    }

    /// Start over after a reset by the source `flag` of RST_SR.
    fn reset(&mut self, flag: u8) {
        let old = &mut self.sys;
        let t = old.time_of(old.now);
        old.begin_epoch(t);
        let mut sys = System::new(old.memory.clone(), old.hse);
        sys.ram = std::mem::take(&mut old.ram);
        sys.epoch = old.epoch;
        sys.now = old.now;
        sys.wwdg_from = old.now;
        if sys.iwdg.due.is_finite() {
            sys.start_iwdg();
        }
        sys.reset_flags = old.reset_flags | flag;
        sys.ext = old.ext;
        sys.analog = old.analog;
        sys.vdd = old.vdd;
        sys.drives = old.drives;
        sys.events = std::mem::take(&mut old.events);
        sys.sent = std::mem::take(&mut old.sent);
        sys.refresh(sys.now, ALL_PINS);
        sys.exti_seen = 0;
        sys.update_next();
        self.cpu = Cpu::default();
        self.sys = sys;
    }

    /// Follow a change of the clock registers.
    fn change_clock(&mut self) {
        let sys = &mut self.sys;
        sys.clock_changed = false;
        sys.begin_epoch(sys.time_of(sys.now));
        sys.master = sys.master_clock();
        sys.cpu_shift = u32::from(sys.clk[CKDIVR] & 7);
        sys.update_next();
    }

    /// Serve the most urgent interrupt above the present level; false if
    /// there is none.
    fn interrupt(&mut self) -> bool {
        let set = self.sys.requests();
        if set == 0 {
            return false;
        }
        // I1 I0: 10 is level 0, 01 level 1, 00 level 2, 11 level 3.
        let rank = |cc: u8| match cc & MASKED {
            0x20 => 0,
            0x08 => 1,
            0x00 => 2,
            _ => 3,
        };
        let best = (0..32)
            .filter(|n| set >> n & 1 != 0)
            .max_by_key(|&n| (rank(self.sys.level(n)), 32 - n))
            .unwrap_or(0);
        let level = self.sys.level(best);
        if rank(level) <= rank(self.cpu.cc) {
            return false;
        }
        if (EXTI0..EXTI0 + 5).contains(&best) {
            self.sys.exti_seen &= !(1 << (best - EXTI0));
            self.sys.stale = true;
        }
        let cycles = self.cpu.enter(&mut self.sys, best + 2, level);
        self.spend(cycles);
        true
    }

    /// Let the core's `cycles` pass.
    fn spend(&mut self, cycles: u32) {
        self.sys.now += u64::from(cycles) << self.sys.cpu_shift;
    }

    /// Run until time `t` (s), or an ADC sample (with `stop_on_sample`).
    pub fn run_until(&mut self, t: f64) {
        loop {
            let until = self.sys.cycle_at(t);
            let now = self.sys.now;
            // The last instruction may end past `until`; what is due by then
            // still happens.
            let due = now.min(until);
            if self.cpu.state != State::Halt {
                if self.sys.next <= due {
                    let sample = self.sys.adc.sample_due().is_some()
                        && self.sys.adc.next_event() == self.sys.next;
                    if sample && self.stop_on_sample && !self.sample_allowed {
                        self.sample_stop = true;
                        return;
                    }
                    if sample {
                        self.sample_allowed = false;
                    }
                    self.sys.service(self.sys.next);
                    continue;
                }
                if now >= until {
                    return;
                }
            }
            if let Some(flag) = self.sys.reset_due.take() {
                self.reset(flag);
                continue;
            }
            if self.sys.stopped_until > now {
                self.sys.now = self.sys.stopped_until.min(self.sys.next).min(until);
                continue;
            }
            if self.interrupt() {
                continue;
            }
            match self.cpu.state {
                State::Run => {}
                State::Wait => {
                    self.sys.now = self.sys.next.min(until).max(now + 1);
                    continue;
                }
                State::Halt => {
                    if !self.halt(t) {
                        return;
                    }
                    continue;
                }
            }
            self.sys.masked = self.cpu.cc & MASKED == MASKED;
            let cycles = self.cpu.step(&mut self.sys);
            self.spend(cycles);
            if self.cpu.illegal.take().is_some() {
                self.reset(ILLOPF);
            }
            if self.sys.clock_changed {
                self.change_clock();
            }
            if self.cpu.state != State::Run {
                self.sys.arm_awu();
                self.sys.update_next();
            }
        }
    }

    /// HALT: only the LSI runs, so the clock stands still while time goes
    /// on, up to its next event or `t`; false if `t` came first.
    fn halt(&mut self, t: f64) -> bool {
        let sys = &mut self.sys;
        let now = sys.now;
        let start = sys.time_of(now);
        let event = sys.awu_at.min(sys.iwdg.due).min(sys.beep_at);
        sys.begin_epoch(event.min(t).max(start));
        if event <= t && sys.slow_events(now) {
            sys.refresh(now, ALL_PINS);
        }
        sys.update_next();
        event <= t
    }

    /// Time run so far (s).
    pub fn time(&self) -> f64 {
        self.sys.time_of(self.sys.now)
    }

    /// Frequency of fMASTER (Hz).
    pub fn master_clock(&self) -> f64 {
        self.sys.master
    }

    /// The core's registers.
    pub fn cpu(&self) -> &Cpu {
        &self.cpu
    }

    /// The memories that keep their contents without power.
    pub fn memory(&self) -> &Memory {
        &self.sys.memory
    }

    /// Take over the memory contents of `other`, as after a power cycle.
    pub fn keep_memory_of(&mut self, other: &Self) {
        self.sys.memory = other.sys.memory.clone();
        self.sys.list_takers();
    }

    /// RAM byte `a`.
    pub fn ram(&self, a: usize) -> u8 {
        self.sys.ram[a]
    }

    /// What each pin drives now.
    pub fn drives(&self) -> &[Drive; PINS] {
        &self.sys.drives
    }

    /// Index of the pin called `name`.
    pub fn pin(name: &str) -> Option<usize> {
        PIN_NAMES.iter().position(|&n| n == name)
    }

    /// Pin changes since the last call.
    pub fn take_events(&mut self) -> Vec<PinEvent> {
        std::mem::take(&mut self.sys.events)
    }

    /// The level outside pin `k` (`None`: not connected).
    pub fn set_input(&mut self, k: usize, level: Option<bool>) {
        if k < PINS && self.sys.ext[k] != level {
            self.sys.ext[k] = level;
            self.sys.refresh(self.sys.now, 1 << k);
            self.sys.update_next();
        }
    }

    /// Voltage on pin `k`, for the ADC.
    pub fn set_analog(&mut self, k: usize, volts: f64) {
        if let Some(a) = self.sys.analog.get_mut(k) {
            *a = volts;
        }
    }

    /// Supply voltage, the ADC's reference (V).
    pub fn set_vdd(&mut self, volts: f64) {
        self.sys.vdd = volts;
    }

    /// Whether the run stopped at an ADC sample (and clear it): the next run
    /// takes the sample with the voltages then set.
    pub fn take_sample_stop(&mut self) -> bool {
        let s = std::mem::take(&mut self.sample_stop);
        self.sample_allowed |= s;
        s
    }

    /// Bytes sent by the UART: (time, byte), in time order.
    pub fn serial_log(&self) -> Vec<(f64, u8)> {
        let sys = &self.sys;
        let recent = sys.uart.usart.log.iter().map(|&(c, b)| (sys.time_of(c), b));
        sys.sent.iter().copied().chain(recent).collect()
    }

    /// Forget serial bytes sent before `t`.
    pub fn forget_serial(&mut self, t: f64) {
        let from = self.sys.cycle_at(t);
        self.sys.uart.usart.log.retain(|e| e.0 >= from);
        self.sys.sent.retain(|e| e.0 >= t);
    }

    /// Bytes for the UART's receiver.
    pub fn send_serial(&mut self, bytes: &[u8]) {
        if !bytes.is_empty() {
            self.sys.uart.usart.send(bytes, self.sys.now, 1);
            self.sys.update_next();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// No pin has more takers than the table holds, whatever the AFR bits.
    #[test]
    fn every_output_finds_its_place() {
        for afr in 0..=255 {
            for (k, name) in PIN_NAMES.iter().enumerate() {
                let n = System::OUTPUTS
                    .iter()
                    .filter(|&&s| pin_of(s, afr) == Some(k))
                    .count();
                assert!(n <= TAKERS, "AFR {afr:02x}: {n} outputs on {name}");
            }
        }
    }
}
