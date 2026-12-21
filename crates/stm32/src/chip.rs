//! The STM32F103 and STM32F401 chips: memory map, peripherals, pins and
//! the run loop that keeps the core and the peripherals in step.

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::adc::Adc;
use crate::bus::Bus;
use crate::cpu::{Cpu, Halt};
use crate::gpio::{f1_signals, f4_signal, package_pins, pin_name, Drive, Mode, Port, Sig};
use crate::i2c::I2c;
use crate::image::Image;
use crate::rcc::{Clocks, Rcc};
use crate::spi::Spi;
use crate::timer::Timer;
use crate::usart::Usart;

/// Chip family.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Family {
    /// STM32F1 (Cortex-M3).
    F1,
    /// STM32F4 (Cortex-M4F).
    F4,
}

/// A part number.
#[derive(Debug)]
pub struct Variant {
    /// Part number, e.g. "STM32F103C8".
    pub name: &'static str,
    /// Family.
    pub family: Family,
    /// Flash and RAM sizes in bytes.
    pub flash: u32,
    /// RAM size in bytes.
    pub ram: u32,
    /// Crystal of the usual board (Blue Pill 8 MHz, Black Pill 25 MHz).
    pub hse: f64,
}

/// The parts modelled.
pub const VARIANTS: &[Variant] = &[
    Variant {
        name: "STM32F103C8",
        family: Family::F1,
        flash: 64 << 10,
        ram: 20 << 10,
        hse: 8e6,
    },
    Variant {
        name: "STM32F103CB",
        family: Family::F1,
        flash: 128 << 10,
        ram: 20 << 10,
        hse: 8e6,
    },
    Variant {
        name: "STM32F401CC",
        family: Family::F4,
        flash: 256 << 10,
        ram: 64 << 10,
        hse: 25e6,
    },
    Variant {
        name: "STM32F401CE",
        family: Family::F4,
        flash: 512 << 10,
        ram: 96 << 10,
        hse: 25e6,
    },
];

/// The part called `name` (case ignored).
pub fn by_name(name: &str) -> Option<&'static Variant> {
    VARIANTS.iter().find(|v| v.name.eq_ignore_ascii_case(name))
}

/// A pin changed what it drives, at time `t` (s).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PinEvent {
    /// Time of the change (s).
    pub t: f64,
    /// Pin index (see [`Stm32::pin_names`]).
    pub pin: usize,
    /// New drive.
    pub drive: Drive,
}

/// A peripheral in the memory map.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Periph {
    Rcc,
    Flash,
    Pwr,
    Gpio(usize),
    /// AFIO (F1) or SYSCFG (F4).
    Afio,
    Exti,
    Usart(usize),
    Timer(usize),
    Spi(usize),
    I2c(usize),
    Adc,
    AdcCommon,
}

/// (base, peripheral, clock enable register offset and bit).
type MapEntry = (u32, Periph, Option<(u32, u32)>);

const F1_MAP: &[MapEntry] = &[
    (0x4000_0000, Periph::Timer(1), Some((0x1c, 0))),
    (0x4000_0400, Periph::Timer(2), Some((0x1c, 1))),
    (0x4000_0800, Periph::Timer(3), Some((0x1c, 2))),
    (0x4000_3800, Periph::Spi(1), Some((0x1c, 14))),
    (0x4000_4400, Periph::Usart(1), Some((0x1c, 17))),
    (0x4000_4800, Periph::Usart(2), Some((0x1c, 18))),
    (0x4000_5400, Periph::I2c(0), Some((0x1c, 21))),
    (0x4000_5800, Periph::I2c(1), Some((0x1c, 22))),
    (0x4000_7000, Periph::Pwr, None),
    (0x4001_0000, Periph::Afio, Some((0x18, 0))),
    (0x4001_0400, Periph::Exti, None),
    (0x4001_0800, Periph::Gpio(0), Some((0x18, 2))),
    (0x4001_0c00, Periph::Gpio(1), Some((0x18, 3))),
    (0x4001_1000, Periph::Gpio(2), Some((0x18, 4))),
    (0x4001_1400, Periph::Gpio(3), Some((0x18, 5))),
    (0x4001_2400, Periph::Adc, Some((0x18, 9))),
    (0x4001_2c00, Periph::Timer(0), Some((0x18, 11))),
    (0x4001_3000, Periph::Spi(0), Some((0x18, 12))),
    (0x4001_3800, Periph::Usart(0), Some((0x18, 14))),
    (0x4002_1000, Periph::Rcc, None),
    (0x4002_2000, Periph::Flash, None),
];

const F4_MAP: &[MapEntry] = &[
    (0x4000_0000, Periph::Timer(1), Some((0x40, 0))),
    (0x4000_0400, Periph::Timer(2), Some((0x40, 1))),
    (0x4000_0800, Periph::Timer(3), Some((0x40, 2))),
    (0x4000_0c00, Periph::Timer(4), Some((0x40, 3))),
    (0x4000_3800, Periph::Spi(1), Some((0x40, 14))),
    (0x4000_3c00, Periph::Spi(2), Some((0x40, 15))),
    (0x4000_4400, Periph::Usart(1), Some((0x40, 17))),
    (0x4000_5400, Periph::I2c(0), Some((0x40, 21))),
    (0x4000_5800, Periph::I2c(1), Some((0x40, 22))),
    (0x4000_5c00, Periph::I2c(2), Some((0x40, 23))),
    (0x4000_7000, Periph::Pwr, None),
    (0x4001_0000, Periph::Timer(0), Some((0x44, 0))),
    (0x4001_1000, Periph::Usart(0), Some((0x44, 4))),
    (0x4001_1400, Periph::Usart(2), Some((0x44, 5))),
    (0x4001_2000, Periph::Adc, Some((0x44, 8))),
    (0x4001_2300, Periph::AdcCommon, None),
    (0x4001_3000, Periph::Spi(0), Some((0x44, 12))),
    (0x4001_3400, Periph::Spi(3), Some((0x44, 13))),
    (0x4001_3800, Periph::Afio, Some((0x44, 14))),
    (0x4001_3c00, Periph::Exti, None),
    (0x4001_4000, Periph::Timer(5), Some((0x44, 16))),
    (0x4001_4400, Periph::Timer(6), Some((0x44, 17))),
    (0x4001_4800, Periph::Timer(7), Some((0x44, 18))),
    (0x4002_0000, Periph::Gpio(0), Some((0x30, 0))),
    (0x4002_0400, Periph::Gpio(1), Some((0x30, 1))),
    (0x4002_0800, Periph::Gpio(2), Some((0x30, 2))),
    (0x4002_0c00, Periph::Gpio(3), Some((0x30, 3))),
    (0x4002_1000, Periph::Gpio(4), Some((0x30, 4))),
    (0x4002_1c00, Periph::Gpio(7), Some((0x30, 7))),
    (0x4002_3800, Periph::Rcc, None),
    (0x4002_3c00, Periph::Flash, None),
];

/// Kinds of interrupt source. Their lines do not overlap, so each kind's
/// lines are recomputed alone after an access to one of its peripherals.
#[derive(Debug, Clone, Copy)]
enum IrqGroup {
    Exti,
    Usart,
    Timer,
    Spi,
    I2c,
    Adc,
}

impl IrqGroup {
    const ALL: [Self; 6] = [
        Self::Exti,
        Self::Usart,
        Self::Timer,
        Self::Spi,
        Self::I2c,
        Self::Adc,
    ];
}

impl Periph {
    /// The interrupt source kind of the peripheral, if it has interrupts.
    fn irq_group(self) -> Option<IrqGroup> {
        match self {
            Periph::Exti => Some(IrqGroup::Exti),
            Periph::Usart(_) => Some(IrqGroup::Usart),
            Periph::Timer(_) => Some(IrqGroup::Timer),
            Periph::Spi(_) => Some(IrqGroup::Spi),
            Periph::I2c(_) => Some(IrqGroup::I2c),
            Periph::Adc | Periph::AdcCommon => Some(IrqGroup::Adc),
            Periph::Rcc | Periph::Flash | Periph::Pwr | Periph::Gpio(_) | Periph::Afio => None,
        }
    }
}

/// EXTI lines 0–15 to IRQ numbers (both families).
fn exti_irq(line: u32) -> u32 {
    match line {
        0..=4 => 6 + line,
        5..=9 => 23,
        _ => 40,
    }
}

/// The set bits of `mask`, lowest first.
fn bits(mut mask: u64) -> impl Iterator<Item = usize> {
    std::iter::from_fn(move || {
        let k = mask.trailing_zeros() as usize;
        mask &= mask.wrapping_sub(1);
        (k < 64).then_some(k)
    })
}

/// Memories and peripherals: the core's bus.
#[derive(Debug, Clone)]
pub(crate) struct System {
    v: &'static Variant,
    family: Family,
    /// Shared between speculative copies until the program writes flash.
    flash: Arc<Vec<u8>>,
    ram: Vec<u8>,
    /// Current HCLK cycle.
    now: u64,
    rcc: Rcc,
    clocks: Clocks,
    /// Time (s) at cycle `epoch.0`, since the clock last changed.
    epoch: (u64, f64),
    ports: Vec<Port>,
    afio: [u32; 8],
    exti: [u32; 6],
    flash_if: [u32; 8],
    flash_unlocked: bool,
    pwr: [u32; 2],
    other: BTreeMap<u32, u32>,
    usarts: Vec<Usart>,
    timers: Vec<Timer>,
    spis: Vec<Spi>,
    i2cs: Vec<I2c>,
    adc: Adc,
    /// Package pins (port * 16 + bit), and per pin: the outside level
    /// (`None`: not connected), the voltage, the drive and the level read.
    pins: Vec<u8>,
    ext: Vec<Option<bool>>,
    analog: Vec<f64>,
    drives: Vec<Drive>,
    levels: Vec<bool>,
    /// Signals of each pin under the current GPIO modes and remaps: pin
    /// `k` has `pin_sigs[sig_start[k]..sig_start[k + 1]]`. Rebuilt by
    /// `map_signals` whenever a GPIO configuration or AFIO register changes.
    pin_sigs: Vec<Sig>,
    sig_start: Vec<usize>,
    /// Pins in alternate-function mode (bit `k` for pin `k`), also kept
    /// by `map_signals`: only these follow peripheral outputs.
    alt_pins: u64,
    events: Vec<PinEvent>,
    /// Interrupt lines (`irq`) and their part from each `IrqGroup`.
    irq: u128,
    irq_parts: [u128; IrqGroup::ALL.len()],
    next: u64,
    vdd: f64,
    /// The clock tree changed: the run loop moves the epoch.
    clock_changed: bool,
}

impl System {
    fn new(v: &'static Variant, image: &Image, hse: f64) -> Result<Self, String> {
        let family = v.family;
        let mut flash = vec![0xff; v.flash as usize];
        let ranges = [(0x0800_0000, v.flash), (0, v.flash)];
        if let Some(a) = image.outside(&ranges) {
            return Err(format!(
                "program data at 0x{a:08x} is outside the {} KB flash of the {}",
                v.flash >> 10,
                v.name
            ));
        }
        image.load_into(0x0800_0000, &mut flash);
        image.load_into(0, &mut flash);
        let rcc = Rcc::new(family, hse);
        let clocks = rcc.clocks();
        let (usarts, timers, spis, i2cs) = match family {
            Family::F1 => (
                vec![
                    Usart::new(1, true),
                    Usart::new(2, false),
                    Usart::new(3, false),
                ],
                vec![
                    Timer::new(1, true, true, false, 4),
                    Timer::new(2, false, false, false, 4),
                    Timer::new(3, false, false, false, 4),
                    Timer::new(4, false, false, false, 4),
                ],
                vec![Spi::new(1, true), Spi::new(2, false)],
                vec![I2c::new(1), I2c::new(2)],
            ),
            Family::F4 => (
                vec![
                    Usart::new(1, true),
                    Usart::new(2, false),
                    Usart::new(6, true),
                ],
                vec![
                    Timer::new(1, true, true, false, 4),
                    Timer::new(2, false, false, true, 4),
                    Timer::new(3, false, false, false, 4),
                    Timer::new(4, false, false, false, 4),
                    Timer::new(5, false, false, true, 4),
                    Timer::new(9, true, false, false, 2),
                    Timer::new(10, true, false, false, 1),
                    Timer::new(11, true, false, false, 1),
                ],
                vec![
                    Spi::new(1, true),
                    Spi::new(2, false),
                    Spi::new(3, false),
                    Spi::new(4, true),
                ],
                vec![I2c::new(1), I2c::new(2), I2c::new(3)],
            ),
        };
        let pins = package_pins(family);
        let n = pins.len();
        // Pin sets are u64 masks.
        assert!(n <= 64);
        let mut flash_if = [0; 8];
        match family {
            Family::F1 => {
                flash_if[0] = 0x30;
                flash_if[4] = 0x80;
            }
            Family::F4 => {
                flash_if[4] = 0x8000_0000;
                flash_if[5] = 0x0fff_aaed;
            }
        }
        let mut s = Self {
            v,
            family,
            flash: Arc::new(flash),
            ram: vec![0; v.ram as usize],
            now: 0,
            rcc,
            clocks,
            epoch: (0, 0.0),
            ports: (0..8).map(|k| Port::new(family, k)).collect(),
            afio: [0; 8],
            exti: [0; 6],
            flash_if,
            flash_unlocked: false,
            pwr: [if family == Family::F4 { 0x4000 } else { 0 }, 0],
            other: BTreeMap::new(),
            usarts,
            timers,
            spis,
            i2cs,
            adc: Adc::new(family),
            pins,
            ext: vec![None; n],
            analog: vec![0.0; n],
            drives: vec![Drive::Float; n],
            levels: vec![false; n],
            pin_sigs: Vec::new(),
            sig_start: Vec::new(),
            alt_pins: 0,
            events: Vec::new(),
            irq: 0,
            irq_parts: [0; IrqGroup::ALL.len()],
            next: u64::MAX,
            vdd: 3.3,
            clock_changed: false,
        };
        s.map_signals();
        s.refresh(0);
        s.events.clear();
        Ok(s)
    }

    fn time_of(&self, cycle: u64) -> f64 {
        self.epoch.1 + (cycle as f64 - self.epoch.0 as f64) / self.clocks.hclk
    }

    fn cycle_at(&self, t: f64) -> u64 {
        let c = self.epoch.0 as f64 + ((t - self.epoch.1) * self.clocks.hclk - 1e-6).ceil();
        c.max(0.0) as u64
    }

    fn map(&self) -> &'static [MapEntry] {
        match self.family {
            Family::F1 => F1_MAP,
            Family::F4 => F4_MAP,
        }
    }

    /// The peripheral at `addr`: (peripheral, register offset, clocked).
    fn decode(&self, addr: u32) -> Option<(Periph, u32, bool)> {
        self.map().iter().find_map(|&(b, p, en)| {
            let size = match p {
                Periph::AdcCommon => 0x100,
                Periph::Adc if self.family == Family::F4 => 0x300,
                _ => 0x400,
            };
            if addr >= b && addr < b + size {
                let on = en.map_or(true, |(r, bit)| self.rcc.enabled(r, bit));
                Some((p, addr - b, on))
            } else {
                None
            }
        })
    }

    // ---- pins ------------------------------------------------------------

    fn usart(&self, n: u8) -> Option<&Usart> {
        self.usarts.iter().find(|u| u.n == n)
    }

    fn timer(&self, n: u8) -> Option<&Timer> {
        self.timers.iter().find(|t| t.n == n)
    }

    /// Output level of signal `s`, if its peripheral drives it.
    fn sig_out(&self, s: Sig) -> Option<bool> {
        match s {
            Sig::Tx(n) => self.usart(n).filter(|u| u.drives_tx()).map(|u| u.tx_level),
            Sig::Sck(n) => self
                .spis
                .iter()
                .find(|p| p.n == n && p.drives())
                .map(|p| p.sck),
            Sig::Mosi(n) => self
                .spis
                .iter()
                .find(|p| p.n == n && p.drives())
                .map(|p| p.mosi),
            Sig::Nss(n) => self.spis.iter().find(|p| p.n == n).and_then(Spi::nss),
            Sig::Scl(n) => self
                .i2cs
                .iter()
                .find(|p| p.n == n && p.enabled())
                .map(|p| p.scl),
            Sig::Sda(n) => self
                .i2cs
                .iter()
                .find(|p| p.n == n && p.enabled())
                .map(|p| p.sda),
            Sig::Ch(t, c) => self.timer(t).and_then(|t| t.output(c, false)),
            Sig::ChN(t, c) => self.timer(t).and_then(|t| t.output(c, true)),
            Sig::Rx(_) | Sig::Miso(_) => None,
        }
    }

    /// Rebuild the signals of every pin: on the F1 those of its remap when
    /// the pin is an input or alternate function, on the F4 that of its AF
    /// number in alternate-function mode.
    fn map_signals(&mut self) {
        self.pin_sigs.clear();
        self.sig_start.clear();
        self.alt_pins = 0;
        for (k, &p) in self.pins.iter().enumerate() {
            self.sig_start.push(self.pin_sigs.len());
            let mode = self.ports[usize::from(p / 16)].mode(self.family, u32::from(p % 16));
            if matches!(mode, Mode::Alt { .. }) {
                self.alt_pins |= 1 << k;
            }
            match (self.family, mode) {
                (Family::F1, Mode::Analog | Mode::Output { .. }) => {}
                // AFIO_MAPR.
                (Family::F1, _) => self.pin_sigs.extend(f1_signals(p, self.afio[1])),
                (Family::F4, Mode::Alt { af, .. }) => self.pin_sigs.extend(f4_signal(p, af)),
                (Family::F4, _) => {}
            }
        }
        self.sig_start.push(self.pin_sigs.len());
    }

    /// The signals of pin `k` (see `map_signals`).
    fn sigs(&self, k: usize) -> &[Sig] {
        &self.pin_sigs[self.sig_start[k]..self.sig_start[k + 1]]
    }

    /// Level of input signal `s`: that of the first pin carrying it (high
    /// when none does).
    fn pin_level(&self, s: Sig) -> bool {
        (0..self.pins.len())
            .find(|&k| self.sigs(k).contains(&s))
            .map_or(true, |k| self.levels[k])
    }

    /// Recompute every pin's drive and level at `cycle`; record changes and
    /// pass level changes to EXTI and the peripherals that read them.
    fn refresh(&mut self, cycle: u64) {
        self.refresh_pins(cycle, u64::MAX);
    }

    /// `refresh` for the pins in mask `which`.
    fn refresh_pins(&mut self, cycle: u64, which: u64) {
        let t = self.time_of(cycle);
        let mut changed = 0u64;
        let all = (1u64 << self.pins.len()) - 1;
        for k in bits(which & all) {
            let p = self.pins[k];
            let port = &self.ports[usize::from(p / 16)];
            let b = u32::from(p % 16);
            let mode = port.mode(self.family, b);
            let drive = match mode {
                Mode::Output { .. } => mode.drive(Some(port.odr(self.family) >> b & 1 != 0)),
                Mode::Alt { .. } => mode.drive(self.sigs(k).iter().find_map(|&s| self.sig_out(s))),
                _ => mode.drive(None),
            };
            if drive != self.drives[k] {
                self.drives[k] = drive;
                self.events.push(PinEvent { t, pin: k, drive });
            }
            let level = match drive {
                Drive::High => true,
                Drive::Low => false,
                Drive::PullUp => self.ext[k].unwrap_or(true),
                Drive::PullDown | Drive::Float => self.ext[k].unwrap_or(false),
            };
            if level != self.levels[k] {
                self.levels[k] = level;
                changed |= 1 << k;
            }
        }
        for k in bits(changed) {
            self.level_changed(k, cycle);
        }
    }

    fn level_changed(&mut self, k: usize, cycle: u64) {
        let p = self.pins[k];
        let level = self.levels[k];
        let (port, line) = (u32::from(p / 16), u32::from(p % 16));
        // EXTI: the line's port is chosen by EXTICR.
        let reg = self.afio[2 + (line / 4) as usize];
        if reg >> (4 * (line % 4)) & 15 == port {
            let edge = if level { self.exti[2] } else { self.exti[3] };
            if edge >> line & 1 != 0 {
                self.exti[5] |= 1 << line;
            }
        }
        // Peripheral inputs.
        for j in self.sig_start[k]..self.sig_start[k + 1] {
            match self.pin_sigs[j] {
                Sig::Rx(n) => {
                    if let Some(i) = self.usarts.iter().position(|u| u.n == n) {
                        let d = self.clocks.pclk_div(self.usarts[i].apb2);
                        self.usarts[i].rx_edge(level, cycle, d);
                    }
                }
                Sig::Ch(t, c) => {
                    if let Some(tm) = self.timers.iter_mut().find(|x| x.n == t) {
                        tm.input_edge(c, level, cycle);
                    }
                }
                _ => {}
            }
        }
    }

    // ---- events ----------------------------------------------------------

    /// The interrupt lines raised by the peripherals of kind `g`.
    fn group_irq(&self, g: IrqGroup) -> u128 {
        let mut irq = 0u128;
        let mut set = |n: u32| irq |= 1 << n;
        match g {
            IrqGroup::Exti => {
                let pr = self.exti[5] & self.exti[0];
                for line in 0..16 {
                    if pr >> line & 1 != 0 {
                        set(exti_irq(line));
                    }
                }
            }
            IrqGroup::Usart => {
                for u in self.usarts.iter().filter(|u| u.irq()) {
                    set(match u.n {
                        1 => 37,
                        2 => 38,
                        3 => 39,
                        _ => 71,
                    });
                }
            }
            IrqGroup::Timer => {
                for t in &self.timers {
                    let l = t.irq();
                    if l == 0 {
                        continue;
                    }
                    match t.n {
                        1 => {
                            for (bit, n) in [(1, 25), (2, 27), (4, 26), (8, 24)] {
                                if l & bit != 0 {
                                    set(n);
                                }
                            }
                        }
                        2 => set(28),
                        3 => set(29),
                        4 => set(30),
                        5 => set(50),
                        9 => set(24),
                        10 => set(25),
                        _ => set(26),
                    }
                }
            }
            IrqGroup::Spi => {
                for s in self.spis.iter().filter(|s| s.irq()) {
                    set(match s.n {
                        1 => 35,
                        2 => 36,
                        3 => 51,
                        _ => 84,
                    });
                }
            }
            IrqGroup::I2c => {
                for i in &self.i2cs {
                    let (ev, er) = i.irq();
                    let base = match i.n {
                        1 => 31,
                        2 => 33,
                        _ => 72,
                    };
                    if ev {
                        set(base);
                    }
                    if er {
                        set(base + 1);
                    }
                }
            }
            IrqGroup::Adc => {
                if self.adc.irq() {
                    set(18);
                }
            }
        }
        irq
    }

    /// Recompute the lines of peripheral kind `g`.
    fn update_irq_of(&mut self, g: IrqGroup) {
        self.irq_parts[g as usize] = self.group_irq(g);
        self.irq = self.irq_parts.iter().fold(0, |a, &b| a | b);
    }

    /// Recompute every interrupt line.
    fn update_irq(&mut self) {
        for g in IrqGroup::ALL {
            self.irq_parts[g as usize] = self.group_irq(g);
        }
        self.irq = self.irq_parts.iter().fold(0, |a, &b| a | b);
    }

    fn update_next(&mut self) {
        let mut n = self.adc.next_event();
        for u in &self.usarts {
            n = n.min(u.next_event());
        }
        for t in &self.timers {
            n = n.min(t.next_event());
        }
        for s in &self.spis {
            n = n.min(s.next_event());
        }
        for i in &self.i2cs {
            n = n.min(i.next_event());
        }
        self.next = n;
    }

    /// Handle every peripheral event due by `now`, in time order.
    fn service(&mut self, now: u64) {
        while self.next <= now {
            let at = self.next;
            let mut outputs = false;
            for i in 0..self.usarts.len() {
                if self.usarts[i].next_event() == at {
                    let rx = self.pin_level(Sig::Rx(self.usarts[i].n));
                    let d = self.clocks.pclk_div(self.usarts[i].apb2);
                    outputs |= self.usarts[i].service(at, d, rx);
                }
            }
            for i in 0..self.timers.len() {
                if self.timers[i].next_event() == at {
                    let d = self.clocks.timer_div(self.timers[i].apb2);
                    outputs |= self.timers[i].service(at, d);
                }
            }
            for i in 0..self.spis.len() {
                if self.spis[i].next_event() == at {
                    let miso = self.pin_level(Sig::Miso(self.spis[i].n));
                    let d = self.clocks.pclk_div(self.spis[i].apb2);
                    outputs |= self.spis[i].service(at, d, miso);
                }
            }
            for i in 0..self.i2cs.len() {
                if self.i2cs[i].next_event() == at {
                    let sda = self.pin_level(Sig::Sda(self.i2cs[i].n));
                    outputs |= self.i2cs[i].service(at, self.clocks.pclk_div(false), sda);
                }
            }
            if self.adc.next_event() == at {
                if let Some((_, ch)) = self.adc.sample_due() {
                    let v = self.adc_input(ch);
                    self.adc.sample(v);
                } else {
                    self.adc.service(at, self.adc_div(), self.vdd);
                }
            }
            if outputs {
                // Peripheral outputs reach only alternate-function pins.
                self.refresh_pins(at, self.alt_pins);
            }
            self.update_irq();
            self.update_next();
        }
    }

    fn adc_div(&self) -> u64 {
        let pre = match self.family {
            Family::F1 => self.rcc.adcpre(),
            Family::F4 => 2 * ((self.adc.ccr >> 16 & 3) + 1),
        };
        self.clocks.pclk_div(true) * u64::from(pre)
    }

    /// Voltage on ADC channel `ch`.
    fn adc_input(&self, ch: u8) -> f64 {
        let p = match ch {
            0..=7 => ch,
            8 | 9 => 16 + ch - 8,
            16.. => return self.adc.internal(ch, self.vdd),
            _ => 32 + ch - 10,
        };
        self.pins
            .iter()
            .position(|&q| q == p)
            .map_or(0.0, |k| self.analog[k].clamp(0.0, self.vdd))
    }

    // ---- registers -------------------------------------------------------

    fn periph_read(&mut self, p: Periph, off: u32) -> u32 {
        let now = self.now;
        match p {
            Periph::Rcc => self.rcc.read(off),
            Periph::Flash => {
                let k = (off / 4) as usize;
                let v = *self.flash_if.get(k).unwrap_or(&0);
                let lock_bit = if self.family == Family::F1 {
                    1 << 7
                } else {
                    1 << 31
                };
                if k == 4 && self.flash_unlocked {
                    v & !lock_bit
                } else {
                    v
                }
            }
            Periph::Pwr => match off {
                0 => self.pwr[0],
                4 => {
                    self.pwr[1]
                        | if self.family == Family::F4 {
                            1 << 14
                        } else {
                            0
                        }
                }
                _ => 0,
            },
            Periph::Gpio(n) => {
                let port = &self.ports[n];
                let idr = if self.family == Family::F1 { 8 } else { 0x10 };
                if off == idr {
                    let mut v = 0;
                    for (k, &q) in self.pins.iter().enumerate() {
                        let b = u32::from(q % 16);
                        if usize::from(q / 16) == n
                            && port.mode(self.family, b) != Mode::Analog
                            && self.levels[k]
                        {
                            v |= 1 << b;
                        }
                    }
                    v
                } else {
                    let k = match (self.family, off) {
                        (Family::F1, 0x00) => 0,
                        (Family::F1, 0x04) => 1,
                        (Family::F1, 0x0c) => 3,
                        (Family::F1, 0x18) => 6,
                        (Family::F4, 0..=0x0c) => (off / 4) as usize,
                        (Family::F4, 0x14) => 5,
                        (Family::F4, 0x1c) => 7,
                        (Family::F4, 0x20) => 8,
                        (Family::F4, 0x24) => 9,
                        _ => return 0,
                    };
                    port.r[k]
                }
            }
            Periph::Afio => *self.afio.get((off / 4) as usize).unwrap_or(&0),
            Periph::Exti => *self.exti.get((off / 4) as usize).unwrap_or(&0),
            Periph::Usart(i) => self.usarts[i].read(off),
            Periph::Timer(i) => self.timers[i].read(off, now),
            Periph::Spi(i) => self.spis[i].read(off),
            Periph::I2c(i) => {
                let d = self.clocks.pclk_div(false);
                self.i2cs[i].read(off, now, d)
            }
            Periph::Adc => self.adc.read(off),
            Periph::AdcCommon => match off {
                4 => self.adc.ccr,
                _ => 0,
            },
        }
    }

    /// Write a register; true if the pins were refreshed.
    fn periph_write(&mut self, p: Periph, off: u32, v: u32) -> bool {
        let now = self.now;
        let mut pins = false;
        match p {
            Periph::Rcc => {
                if self.rcc.write(off, v) {
                    self.clock_changed = true;
                }
            }
            Periph::Flash => self.flash_reg(off, v),
            Periph::Pwr => {
                if let Some(r) = self.pwr.get_mut((off / 4) as usize) {
                    *r = v;
                }
            }
            Periph::Gpio(n) => {
                let family = self.family;
                let port = &mut self.ports[n];
                match (family, off) {
                    (Family::F1, 0x00) => port.r[0] = v,
                    (Family::F1, 0x04) => port.r[1] = v,
                    (Family::F1, 0x0c) | (Family::F4, 0x14) => port.set_odr(family, v),
                    (Family::F1, 0x10) | (Family::F4, 0x18) => {
                        let odr = port.odr(family);
                        port.set_odr(family, (odr | v) & !(v >> 16) | v & 0xffff);
                    }
                    (Family::F1, 0x14) => {
                        let odr = port.odr(family);
                        port.set_odr(family, odr & !v);
                    }
                    (Family::F1, 0x18) => port.r[6] = v,
                    (Family::F4, 0..=0x0c) => port.r[(off / 4) as usize] = v,
                    (Family::F4, 0x1c) => port.r[7] = v,
                    (Family::F4, 0x20) => port.r[8] = v,
                    (Family::F4, 0x24) => port.r[9] = v,
                    _ => {}
                }
                // Pin modes and AF numbers decide which signals pins carry.
                if matches!(
                    (family, off),
                    (Family::F1, 0x00 | 0x04) | (Family::F4, 0x00 | 0x20 | 0x24)
                ) {
                    self.map_signals();
                }
                pins = true;
            }
            Periph::Afio => {
                if let Some(r) = self.afio.get_mut((off / 4) as usize) {
                    *r = v;
                }
                self.map_signals();
                pins = true;
            }
            Periph::Exti => match off {
                // Software interrupt: SWIER sets PR for enabled lines.
                0x10 => {
                    self.exti[4] = v;
                    self.exti[5] |= v & self.exti[0];
                }
                0x14 => {
                    self.exti[5] &= !v;
                    self.exti[4] &= !v;
                }
                _ => {
                    if let Some(r) = self.exti.get_mut((off / 4) as usize) {
                        *r = v;
                    }
                }
            },
            Periph::Usart(i) => {
                let d = self.clocks.pclk_div(self.usarts[i].apb2);
                let before = (self.usarts[i].drives_tx(), self.usarts[i].tx_level);
                self.usarts[i].write(off, v, now, d);
                pins = (self.usarts[i].drives_tx(), self.usarts[i].tx_level) != before;
            }
            Periph::Timer(i) => {
                let d = self.clocks.timer_div(self.timers[i].apb2);
                pins = self.timers[i].write(off, v, now, d);
            }
            Periph::Spi(i) => {
                let d = self.clocks.pclk_div(self.spis[i].apb2);
                pins = self.spis[i].write(off, v, now, d);
            }
            Periph::I2c(i) => {
                let d = self.clocks.pclk_div(false);
                let was = self.i2cs[i].enabled();
                pins = self.i2cs[i].write(off, v, now, d) || was != self.i2cs[i].enabled();
            }
            Periph::Adc => {
                let d = self.adc_div();
                self.adc.write(off, v, now, d);
            }
            Periph::AdcCommon => {
                if off == 4 {
                    self.adc.ccr = v;
                }
            }
        }
        if pins {
            self.refresh(now);
        }
        pins
    }

    /// Flash interface: unlock, program and erase.
    fn flash_reg(&mut self, off: u32, v: u32) {
        let k = (off / 4) as usize;
        match off {
            0x04 => {
                // KEYR: KEY1 then KEY2 unlocks.
                if v == 0x45670123 {
                    self.flash_if[1] = v;
                } else if v == 0xcdef89ab && self.flash_if[1] == 0x45670123 {
                    self.flash_unlocked = true;
                }
            }
            0x0c => self.flash_if[3] &= !v,
            0x10 => {
                let lock = if self.family == Family::F1 {
                    1 << 7
                } else {
                    1 << 31
                };
                if v & lock != 0 {
                    self.flash_unlocked = false;
                    self.flash_if[4] = v;
                    return;
                }
                if !self.flash_unlocked {
                    return;
                }
                self.flash_if[4] = v | lock;
                match self.family {
                    Family::F1 if v & 1 << 6 != 0 => {
                        // STRT: page erase (1 KB) or mass erase.
                        let flash = Arc::make_mut(&mut self.flash);
                        if v & 4 != 0 {
                            flash.fill(0xff);
                        } else if v & 2 != 0 {
                            let a = (self.flash_if[5] & 0x000f_fc00) as usize;
                            if let Some(page) = flash.get_mut(a..a + 1024) {
                                page.fill(0xff);
                            }
                        }
                        self.flash_if[3] |= 1 << 5;
                        self.flash_if[4] &= !(1 << 6);
                    }
                    Family::F4 if v & 1 << 16 != 0 => {
                        let flash = Arc::make_mut(&mut self.flash);
                        if v & 4 != 0 {
                            flash.fill(0xff);
                        } else if v & 2 != 0 {
                            let s = (v >> 3 & 15) as usize;
                            let (start, len) = match s {
                                0..=3 => (s << 14, 16 << 10),
                                4 => (64 << 10, 64 << 10),
                                _ => ((s - 4) << 17, 128 << 10),
                            };
                            if let Some(sec) = flash.get_mut(start..start + len) {
                                sec.fill(0xff);
                            }
                        }
                        self.flash_if[3] |= 1;
                        self.flash_if[4] &= !(1 << 16);
                    }
                    _ => {}
                }
            }
            0x14 if self.family == Family::F1 => self.flash_if[5] = v,
            _ => {
                if let Some(r) = self.flash_if.get_mut(k) {
                    *r = v;
                }
            }
        }
    }

    /// Program flash at `addr` (programming enabled and unlocked).
    fn program(&mut self, addr: u32, size: u32, v: u32) -> Option<()> {
        if !self.flash_unlocked || self.flash_if[4] & 1 == 0 {
            return None;
        }
        // Same mapping as reads: 0x0800_0000 and the boot alias at 0.
        let o = (addr & 0x00ff_ffff) as usize;
        let flash = Arc::make_mut(&mut self.flash);
        for k in 0..size as usize {
            let b = flash.get_mut(o + k)?;
            // Programming only clears bits.
            *b &= (v >> (8 * k)) as u8;
        }
        let eop = if self.family == Family::F1 { 1 << 5 } else { 1 };
        self.flash_if[3] |= eop;
        Some(())
    }

    fn sysmem(&self, addr: u32) -> u32 {
        let (fsize, uid) = match self.family {
            Family::F1 => (0x1fff_f7e0, 0x1fff_f7e8),
            Family::F4 => (0x1fff_7a22, 0x1fff_7a10),
        };
        if addr & !3 == fsize & !3 {
            let v = self.v.flash >> 10;
            return if fsize & 2 != 0 { v << 16 } else { v };
        }
        if (uid..uid + 12).contains(&addr) {
            return [0x0031_0058, 0x3135_4713, 0x3036_3937][((addr - uid) / 4) as usize];
        }
        0
    }
}

fn get(mem: &[u8], o: usize, size: u32) -> Option<u32> {
    let b = mem.get(o..o + size as usize)?;
    Some(b.iter().rev().fold(0, |v, x| v << 8 | u32::from(*x)))
}

impl Bus for System {
    fn read(&mut self, addr: u32, size: u32) -> Option<u32> {
        match addr >> 24 {
            0x00 | 0x08 => get(&self.flash, (addr & 0x00ff_ffff) as usize, size),
            0x1f => Some(self.sysmem(addr) >> ((addr & 3) * 8) & mask(size)),
            0x20 => get(&self.ram, (addr - 0x2000_0000) as usize, size),
            0x40..=0x5f => {
                let word = addr & !3;
                let v = match self.decode(word) {
                    Some((p, off, true)) => {
                        let v = self.periph_read(p, off);
                        // Reads can clear flags (status then data register).
                        if let Some(g) = p.irq_group() {
                            self.update_irq_of(g);
                        }
                        v
                    }
                    Some((_, _, false)) => 0,
                    None => *self.other.get(&word).unwrap_or(&0),
                };
                Some(v >> ((addr & 3) * 8) & mask(size))
            }
            _ => None,
        }
    }

    fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()> {
        match addr >> 24 {
            0x00 | 0x08 => self.program(addr, size, value),
            0x20 => {
                let o = (addr - 0x2000_0000) as usize;
                let b = self.ram.get_mut(o..o + size as usize)?;
                for (k, x) in b.iter_mut().enumerate() {
                    *x = (value >> (8 * k)) as u8;
                }
                Some(())
            }
            0x40..=0x5f => {
                let word = addr & !3;
                let shift = (addr & 3) * 8;
                let target = self.decode(word);
                let refreshed = match target {
                    Some((p @ Periph::Gpio(_), off, true)) if size < 4 => {
                        // GPIO takes byte and halfword writes (BSRR halves).
                        let v = (value & mask(size)) << shift;
                        let v = match (self.family, off) {
                            (Family::F1, 0x10 | 0x14) | (Family::F4, 0x18) => v,
                            _ => {
                                let old = self.periph_read(p, off);
                                old & !(mask(size) << shift) | v
                            }
                        };
                        self.periph_write(p, off, v)
                    }
                    Some((p, off, true)) => {
                        // APB peripherals see a byte or halfword on every lane.
                        let v = match size {
                            1 => (value & 0xff) * 0x0101_0101,
                            2 => (value & 0xffff) * 0x0001_0001,
                            _ => value,
                        };
                        self.periph_write(p, off, v)
                    }
                    Some((_, _, false)) => false,
                    None => {
                        self.other.insert(word, value << shift);
                        false
                    }
                };
                // A pin change reaches EXTI and peripheral inputs; otherwise
                // only the written peripheral's lines can change.
                if refreshed {
                    self.update_irq();
                } else if let Some((p, _, true)) = target {
                    if let Some(g) = p.irq_group() {
                        self.update_irq_of(g);
                    }
                }
                self.update_next();
                Some(())
            }
            _ => None,
        }
    }

    fn fetch(&mut self, addr: u32) -> Option<u16> {
        let o = match addr >> 24 {
            0x00 | 0x08 => (addr & 0x00ff_ffff) as usize,
            0x20 => {
                let o = (addr - 0x2000_0000) as usize;
                let b = self.ram.get(o..o + 2)?;
                return Some(u16::from_le_bytes([b[0], b[1]]));
            }
            _ => return None,
        };
        let b = self.flash.get(o..o + 2)?;
        Some(u16::from_le_bytes([b[0], b[1]]))
    }

    fn irq_lines(&self) -> u128 {
        self.irq
    }
}

fn mask(size: u32) -> u32 {
    if size >= 4 {
        u32::MAX
    } else {
        (1 << (8 * size)) - 1
    }
}

/// An STM32 with its program.
#[derive(Debug, Clone)]
pub struct Stm32 {
    cpu: Cpu,
    sys: System,
    /// Stop before every ADC sample so the host can supply the voltage.
    pub stop_on_sample: bool,
    sample_stop: bool,
    sample_allowed: bool,
}

impl Stm32 {
    /// Take the flash contents of `other` (what its program wrote), keeping
    /// everything else: for a reset, which keeps the flash.
    pub fn keep_flash_of(&mut self, other: &Self) {
        self.sys.flash = Arc::clone(&other.sys.flash);
    }

    /// Part `v` running `image`, with an `hse` crystal (Hz).
    pub fn new(v: &'static Variant, image: &Image, hse: f64) -> Result<Self, String> {
        let mut sys = System::new(v, image, hse)?;
        let m4 = v.family == Family::F4;
        let (irqs, calib) = if m4 { (86, 10500) } else { (43, 9000) };
        let mut cpu = Cpu::new(m4, irqs, calib);
        cpu.reset(&mut sys);
        Ok(Self {
            cpu,
            sys,
            stop_on_sample: false,
            sample_stop: false,
            sample_allowed: false,
        })
    }

    /// The part.
    pub fn variant(&self) -> &'static Variant {
        self.sys.v
    }

    /// Pin names, in pin index order ("PA0" …).
    pub fn pin_names(&self) -> Vec<String> {
        self.sys.pins.iter().map(|&p| pin_name(p)).collect()
    }

    /// Simulated time (s).
    pub fn time(&self) -> f64 {
        self.sys.time_of(self.cpu.cycles)
    }

    /// Core clock (Hz).
    pub fn hclk(&self) -> f64 {
        self.sys.clocks.hclk
    }

    /// What each pin drives.
    pub fn drives(&self) -> &[Drive] {
        &self.sys.drives
    }

    /// Pin changes since the last call.
    pub fn take_events(&mut self) -> Vec<PinEvent> {
        std::mem::take(&mut self.sys.events)
    }

    /// The level outside pin `k` (`None`: not connected).
    pub fn set_input(&mut self, k: usize, level: Option<bool>) {
        if k < self.sys.ext.len() && self.sys.ext[k] != level {
            self.sys.ext[k] = level;
            self.sys.now = self.cpu.cycles;
            self.sys.refresh(self.cpu.cycles);
            self.sys.update_irq();
            self.sys.update_next();
        }
    }

    /// Voltage on pin `k`, for the ADC.
    pub fn set_analog(&mut self, k: usize, v: f64) {
        if let Some(a) = self.sys.analog.get_mut(k) {
            *a = v;
        }
    }

    /// Supply voltage (ADC reference).
    pub fn set_vdd(&mut self, v: f64) {
        self.sys.vdd = v;
    }

    /// Whether the run stopped at an ADC sample (and clear it): the next
    /// run takes the sample with the voltages then set.
    pub fn take_sample_stop(&mut self) -> bool {
        let s = std::mem::take(&mut self.sample_stop);
        if s {
            self.sample_allowed = true;
        }
        s
    }

    /// Why the program stopped, if it did.
    pub fn halted(&self) -> Option<String> {
        self.cpu.halted().map(|h| match h {
            Halt::Lockup { pc, reason } => format!("{reason} (PC 0x{pc:08x})"),
            Halt::Breakpoint(pc) => format!("breakpoint at 0x{pc:08x}"),
        })
    }

    /// Bytes sent by the USARTs: (time, byte), in time order.
    pub fn serial_log(&self) -> Vec<(f64, u8)> {
        let mut v: Vec<(f64, u8)> = self
            .sys
            .usarts
            .iter()
            .flat_map(|u| u.log.iter().map(|&(c, b)| (self.sys.time_of(c), b)))
            .collect();
        v.sort_by(|a, b| a.0.total_cmp(&b.0));
        v
    }

    /// Forget serial bytes sent before `t`.
    pub fn forget_serial(&mut self, t: f64) {
        let c = self.sys.cycle_at(t);
        for u in &mut self.sys.usarts {
            u.log.retain(|e| e.0 >= c);
        }
    }

    /// Console bytes for the receiver of the console USART (USART1, or the
    /// first one with its receiver on).
    pub fn send_serial(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        let now = self.cpu.cycles;
        let sys = &mut self.sys;
        let k = sys
            .usarts
            .iter()
            .position(|u| u.n == 1 && u.enabled())
            .or_else(|| sys.usarts.iter().position(Usart::enabled))
            .unwrap_or(0);
        let d = sys.clocks.pclk_div(sys.usarts[k].apb2);
        sys.usarts[k].send(bytes, now, d);
        sys.update_next();
    }

    /// Run until time `t` (s), an ADC sample (with `stop_on_sample`) or a
    /// halt.
    pub fn run_until(&mut self, t: f64) {
        loop {
            let now = self.cpu.cycles;
            let until = self.sys.cycle_at(t);
            // The last instruction may end past `until`; what is due by then still happens.
            let due = now.min(until);
            if now >= until && self.sys.next > due || self.cpu.halted().is_some() {
                return;
            }
            if let Some((at, _)) = self.sys.adc.sample_due() {
                if at <= due && self.stop_on_sample && !self.sample_allowed {
                    self.sample_stop = true;
                    return;
                }
            }
            self.sys.now = now;
            if self.sys.next <= due {
                self.sys.service(due);
                self.sample_allowed = false;
                continue;
            }
            let bound = self.sys.next.min(until);
            self.cpu.step(&mut self.sys, bound);
            if self.cpu.scs.reset_request {
                self.system_reset();
            }
            if self.sys.clock_changed {
                // Cycles after this point run at the new clock.
                let c = self.cpu.cycles;
                let t0 = self.sys.time_of(c);
                self.sys.clocks = self.sys.rcc.clocks();
                self.sys.epoch = (c, t0);
                self.sys.clock_changed = false;
            }
        }
    }

    /// AIRCR.SYSRESETREQ: reset the core and the peripherals (RAM keeps
    /// its contents, the flash its program).
    fn system_reset(&mut self) {
        let t = self.time();
        let c = self.cpu.cycles;
        let flash = std::mem::take(&mut self.sys.flash);
        let ram = std::mem::take(&mut self.sys.ram);
        let ext = self.sys.ext.clone();
        let analog = self.sys.analog.clone();
        let drives = self.sys.drives.clone();
        let events = std::mem::take(&mut self.sys.events);
        let logs: Vec<Vec<(u64, u8)>> = self.sys.usarts.iter().map(|u| u.log.clone()).collect();
        let vdd = self.sys.vdd;
        let hse = self.sys.rcc.hse;
        let image = Image::default();
        let Ok(mut sys) = System::new(self.sys.v, &image, hse) else {
            return;
        };
        sys.flash = flash;
        sys.ram = ram;
        sys.ext = ext;
        sys.analog = analog;
        sys.vdd = vdd;
        sys.epoch = (c, t);
        sys.now = c;
        for (u, l) in sys.usarts.iter_mut().zip(logs) {
            u.log = l;
        }
        sys.events = events;
        sys.drives = drives;
        sys.refresh(c);
        self.sys = sys;
        self.cpu.cycles = c;
        self.cpu.reset(&mut self.sys);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Unlock, set PG and program a halfword through both flash addresses.
    fn program(part: &str, base: u32) {
        let mut s = System::new(by_name(part).unwrap(), &Image::default(), 8e6).unwrap();
        s.write(base + 0x04, 4, 0x4567_0123).unwrap();
        s.write(base + 0x04, 4, 0xcdef_89ab).unwrap();
        s.write(base + 0x10, 4, 1).unwrap(); // CR.PG
        s.write(0x0800_0400, 2, 0x1234).unwrap();
        assert_eq!(s.read(0x0800_0400, 2), Some(0x1234));
        assert_eq!(s.read(0x0000_0400, 2), Some(0x1234));
        // Programming only clears bits: 0x1234 & 0xff0f.
        s.write(0x0000_0400, 2, 0xff0f).unwrap();
        assert_eq!(s.read(0x0800_0400, 2), Some(0x1204));
        // Outside the flash still faults.
        assert_eq!(s.write(0x0800_0000 + s.v.flash, 2, 0), None);
    }

    fn pin_of(s: &System, port: u8, bit: u8) -> usize {
        s.pins.iter().position(|&p| p == port * 16 + bit).unwrap()
    }

    /// The cached pin signals follow GPIO configuration and remap writes.
    #[test]
    fn pin_signals_follow_configuration() {
        let mut s = System::new(by_name("STM32F103C8").unwrap(), &Image::default(), 8e6).unwrap();
        s.write(0x4002_1018, 4, 1 | 1 << 3).unwrap(); // AFIO and GPIOB clocks
        let pb9 = pin_of(&s, 1, 9);
        s.ext[pb9] = Some(true);
        s.refresh(0);
        // I2C1 SDA on PB7 (a floating input, low).
        assert!(!s.pin_level(Sig::Sda(1)));
        s.write(0x4001_0004, 4, 1 << 1).unwrap(); // AFIO_MAPR: I2C1 on PB8/PB9
        assert!(s.pin_level(Sig::Sda(1)));
        s.ext[pb9] = Some(false);
        s.refresh(0);
        assert!(!s.pin_level(Sig::Sda(1)));
        s.write(0x4001_0c04, 4, 0x4444_4424).unwrap(); // CRH: PB9 output
        assert!(s.pin_level(Sig::Sda(1)), "no pin carries SDA");

        let mut s = System::new(by_name("STM32F401CC").unwrap(), &Image::default(), 8e6).unwrap();
        s.write(0x4002_3830, 4, 2).unwrap(); // GPIOB clock
        let pb7 = pin_of(&s, 1, 7);
        s.ext[pb7] = Some(false);
        s.refresh(0);
        assert!(s.pin_level(Sig::Sda(1)));
        let moder = s.read(0x4002_0400, 4).unwrap();
        s.write(0x4002_0400, 4, moder | 2 << 14).unwrap(); // PB7 alternate function
        assert!(s.pin_level(Sig::Sda(1)), "AF0 is not I2C");
        s.write(0x4002_0420, 4, 4 << 28).unwrap(); // AFRL: PB7 AF4 (I2C1 SDA)
        assert!(!s.pin_level(Sig::Sda(1)));
        s.write(0x4002_0400, 4, moder).unwrap();
        assert!(s.pin_level(Sig::Sda(1)));
    }

    #[test]
    fn flash_programming() {
        program("STM32F103C8", 0x4002_2000);
        program("STM32F401CC", 0x4002_3c00);
    }
}
