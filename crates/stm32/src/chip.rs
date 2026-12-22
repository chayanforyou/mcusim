//! The STM32F103, STM32F401, STM32F446, PY32F002A and CH32V003 chips: memory map,
//! peripherals, pins and the run loop that keeps the core and the peripherals in step.

use std::collections::BTreeMap;
use std::sync::Arc;

use st_periph::{I2c, Spi, Timer, Usart};

use crate::adc::Adc;
use crate::bus::Bus;
use crate::cpu::{Core, Cpu, Halt};
use crate::gpio::{
    ch32_signals, f1_signals, f4_signal, package_pads, pin_name, py32_signal, Drive, Mode, Port,
    Sig,
};
use crate::image::Image;
use crate::rcc::{Clocks, Rcc};
use crate::rv::Rv;

/// Chip family.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Family {
    /// STM32F1 (Cortex-M3).
    F1,
    /// STM32F4 (Cortex-M4F).
    F4,
    /// Puya PY32F002A (Cortex-M0+), STM32F0-like peripherals.
    Py32,
    /// WCH CH32V003 (RISC-V QingKe V2A), STM32F1-like peripherals.
    Ch32,
}

impl Family {
    /// Whether GPIO, AFIO, EXTI and the ADC have the F1's registers.
    pub(crate) fn f1_like(self) -> bool {
        matches!(self, Self::F1 | Self::Ch32)
    }
}

/// Package: which port pins reach the outside, in what order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Package {
    /// The STM32s' 48-pin LQFP.
    Lqfp48,
    /// 64-pin LQFP (STM32F446RE).
    Lqfp64,
    /// TSSOP-20 (PY32F002AF15P, CH32V003F4P6).
    Tssop20,
    /// SOP-16 (CH32V003A4M6).
    Sop16,
    /// SOP-8 (PY32F002AL15S, CH32V003J4M6).
    Sop8,
}

/// A part number.
#[derive(Debug)]
pub struct Variant {
    /// Part number, e.g. "STM32F103C8".
    pub name: &'static str,
    /// Package.
    pub package: Package,
    /// Family.
    pub family: Family,
    /// Flash and RAM sizes in bytes.
    pub flash: u32,
    /// RAM size in bytes.
    pub ram: u32,
    /// Crystal of the usual board (Blue Pill 8 MHz, Black Pill 25 MHz; the
    /// PY32 normally runs from its HSI, so this is only a default).
    pub hse: f64,
    /// The STM32F446: more peripherals than the F401 and its own pin
    /// functions.
    pub f446: bool,
}

/// The parts modelled.
pub const VARIANTS: &[Variant] = &[
    Variant {
        name: "STM32F103C8",
        package: Package::Lqfp48,
        family: Family::F1,
        flash: 64 << 10,
        ram: 20 << 10,
        hse: 8e6,
        f446: false,
    },
    Variant {
        name: "STM32F103CB",
        package: Package::Lqfp48,
        family: Family::F1,
        flash: 128 << 10,
        ram: 20 << 10,
        hse: 8e6,
        f446: false,
    },
    Variant {
        name: "STM32F401CC",
        package: Package::Lqfp48,
        family: Family::F4,
        flash: 256 << 10,
        ram: 64 << 10,
        hse: 25e6,
        f446: false,
    },
    Variant {
        name: "STM32F401CE",
        package: Package::Lqfp48,
        family: Family::F4,
        flash: 512 << 10,
        ram: 96 << 10,
        hse: 25e6,
        f446: false,
    },
    // The Nucleo-64 board feeds HSE with 8 MHz from its ST-LINK.
    Variant {
        name: "STM32F446RE",
        package: Package::Lqfp64,
        family: Family::F4,
        flash: 512 << 10,
        ram: 128 << 10,
        hse: 8e6,
        f446: true,
    },
    Variant {
        name: "PY32F002A",
        package: Package::Tssop20,
        family: Family::Py32,
        flash: 20 << 10,
        ram: 3 << 10,
        hse: 8e6,
        f446: false,
    },
    Variant {
        name: "PY32F002AL15S",
        package: Package::Sop8,
        family: Family::Py32,
        flash: 20 << 10,
        ram: 3 << 10,
        hse: 8e6,
        f446: false,
    },
    ch32v003("CH32V003F4P6", Package::Tssop20),
    ch32v003("CH32V003A4M6", Package::Sop16),
    ch32v003("CH32V003J4M6", Package::Sop8),
];

/// A CH32V003: one die in three packages.
const fn ch32v003(name: &'static str, package: Package) -> Variant {
    Variant {
        name,
        package,
        family: Family::Ch32,
        flash: 16 << 10,
        ram: 2 << 10,
        hse: 24e6,
        f446: false,
    }
}

/// The part called `name` (case ignored).
pub fn by_name(name: &str) -> Option<&'static Variant> {
    VARIANTS.iter().find(|v| v.name.eq_ignore_ascii_case(name))
}

/// A pin changed what it drives, at time `t` (s).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PinEvent {
    /// Time of the change (s).
    pub time: f64,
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

/// What the STM32F446 has besides the F401's (RM0390 table 1). ADC2, ADC3,
/// the DAC, FMPI2C1, CAN, USB, SAI and the DMA are not modelled.
const F446_EXTRA_MAP: &[MapEntry] = &[
    (0x4000_1000, Periph::Timer(8), Some((0x40, 4))),
    (0x4000_1400, Periph::Timer(9), Some((0x40, 5))),
    (0x4000_1800, Periph::Timer(10), Some((0x40, 6))),
    (0x4000_1c00, Periph::Timer(11), Some((0x40, 7))),
    (0x4000_2000, Periph::Timer(12), Some((0x40, 8))),
    (0x4000_4800, Periph::Usart(3), Some((0x40, 18))),
    (0x4000_4c00, Periph::Usart(4), Some((0x40, 19))),
    (0x4000_5000, Periph::Usart(5), Some((0x40, 20))),
    (0x4001_0400, Periph::Timer(13), Some((0x44, 1))),
    (0x4002_1400, Periph::Gpio(5), Some((0x30, 5))),
    (0x4002_1800, Periph::Gpio(6), Some((0x30, 6))),
];

/// PY32F002A memory map (reference manual §2.2 and the vendor SVD).
/// The clock enables are RCC_IOPENR (0x34), APBENR1 (0x3c), APBENR2 (0x40).
const PY32_MAP: &[MapEntry] = &[
    (0x4000_5400, Periph::I2c(0), Some((0x3c, 21))),
    (0x4000_7000, Periph::Pwr, None),
    (0x4001_0000, Periph::Afio, Some((0x40, 0))),
    (0x4001_2400, Periph::Adc, Some((0x40, 20))),
    (0x4001_2c00, Periph::Timer(0), Some((0x40, 11))),
    (0x4001_3000, Periph::Spi(0), Some((0x40, 12))),
    (0x4001_3800, Periph::Usart(0), Some((0x40, 14))),
    (0x4001_4400, Periph::Timer(1), Some((0x40, 17))),
    (0x4002_1000, Periph::Rcc, None),
    (0x4002_1800, Periph::Exti, None),
    (0x4002_2000, Periph::Flash, None),
    (0x5000_0000, Periph::Gpio(0), Some((0x34, 0))),
    (0x5000_0400, Periph::Gpio(1), Some((0x34, 1))),
    (0x5000_1400, Periph::Gpio(5), Some((0x34, 5))),
];

/// CH32V003 memory map (reference manual V1.9: the F1's addresses). DMA, the
/// watchdogs and EXTEND are not modelled: their registers keep what is written.
const CH32_MAP: &[MapEntry] = &[
    (0x4000_0000, Periph::Timer(1), Some((0x1c, 0))),
    (0x4000_5400, Periph::I2c(0), Some((0x1c, 21))),
    (0x4000_7000, Periph::Pwr, None),
    (0x4001_0000, Periph::Afio, Some((0x18, 0))),
    (0x4001_0400, Periph::Exti, None),
    (0x4001_0800, Periph::Gpio(0), Some((0x18, 2))),
    (0x4001_1000, Periph::Gpio(2), Some((0x18, 4))),
    (0x4001_1400, Periph::Gpio(3), Some((0x18, 5))),
    (0x4001_2400, Periph::Adc, Some((0x18, 9))),
    (0x4001_2c00, Periph::Timer(0), Some((0x18, 11))),
    (0x4001_3000, Periph::Spi(0), Some((0x18, 12))),
    (0x4001_3800, Periph::Usart(0), Some((0x18, 14))),
    (0x4002_1000, Periph::Rcc, None),
    (0x4002_2000, Periph::Flash, None),
];
/// Bytes of the CH32V003's fast programming page, and the bits of its
/// FLASH_CTLR for it: lock, page programming and erase, buffer.
const FAST_PAGE: usize = 64;
const FLOCK: u32 = 1 << 15;
const FTPG: u32 = 1 << 16;
const FTER: u32 = 1 << 17;
const BUFLOAD: u32 = 1 << 18;
const BUFRST: u32 = 1 << 19;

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

/// EXTI lines 0–15 to IRQ numbers.
fn exti_irq(family: Family, line: u32) -> u32 {
    match (family, line) {
        (Family::Py32, 0 | 1) => 5,
        (Family::Py32, 2 | 3) => 6,
        (Family::Py32, _) => 7,
        (Family::Ch32, _) => 20,
        (_, 0..=4) => 6 + line,
        (_, 5..=9) => 23,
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
    variant: &'static Variant,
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
    /// IMR, EMR, RTSR, FTSR, SWIER, PR, and the PY32's EXTICR1–3.
    exti: [u32; 9],
    /// Flash interface registers by offset / 4.
    flash_if: [u32; 11],
    flash_unlocked: bool,
    /// CH32V003: the page buffer of fast programming.
    page: [u8; FAST_PAGE],
    /// CH32V003: an enabled EXTI event happened.
    event: bool,
    pwr: [u32; 2],
    other: BTreeMap<u32, u32>,
    usarts: Vec<Usart>,
    timers: Vec<Timer>,
    spis: Vec<Spi>,
    i2cs: Vec<I2c>,
    adc: Adc,
    /// Port pads (port * 16 + bit), and per pad: the package pin it is
    /// bonded to, the drive and the level read.
    pins: Vec<u8>,
    bond: Vec<usize>,
    pads: Vec<Drive>,
    levels: Vec<bool>,
    /// The levels as each port's IDR shows them: analog pads read 0.
    idr: [u32; 8],
    /// Per package pin: the outside level (`None`: not connected), the
    /// voltage, and the drive of all its pads together.
    outside_levels: Vec<Option<bool>>,
    analog: Vec<f64>,
    drives: Vec<Drive>,
    /// Signals of each pin under the current GPIO modes and remaps: pin
    /// `k` has `pin_sigs[sig_start[k]..sig_start[k + 1]]`. Rebuilt by
    /// `map_signals` whenever a GPIO configuration or AFIO register changes.
    pin_sigs: Vec<Sig>,
    sig_start: Vec<usize>,
    /// Pins in alternate-function mode (bit `k` for pin `k`), also kept
    /// by `map_signals`: only these follow peripheral outputs.
    alt_pins: u64,
    /// Pins in analog mode, likewise.
    analog_pins: u64,
    events: Vec<PinEvent>,
    /// Serial bytes sent before `epoch`: (time, byte).
    sent: Vec<(f64, u8)>,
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
        let riscv = family == Family::Ch32;
        if image.riscv.is_some_and(|r| r != riscv) {
            let core = if riscv { "RISC-V" } else { "ARM" };
            return Err(format!("the {} needs a program for {core}", v.name));
        }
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
        let (mut usarts, mut timers, spis, i2cs) = match family {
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
            Family::Py32 => (
                vec![Usart::new(1, true)],
                vec![
                    Timer::new(1, true, true, false, 4),
                    Timer::new(16, true, true, false, 1),
                ],
                vec![Spi::new(1, true)],
                vec![I2c::new(1)],
            ),
            Family::Ch32 => (
                vec![Usart::new(1, true)],
                vec![
                    Timer::new(1, true, true, false, 4),
                    Timer::new(2, false, false, false, 4),
                ],
                vec![Spi::new(1, true)],
                vec![I2c::new(1)],
            ),
        };
        if v.f446 {
            usarts.extend([3, 4, 5].map(|n| Usart::new(n, false)));
            timers.extend([
                Timer::new(6, false, false, false, 0),
                Timer::new(7, false, false, false, 0),
                Timer::new(12, false, false, false, 2),
                Timer::new(13, false, false, false, 1),
                Timer::new(14, false, false, false, 1),
                Timer::new(8, true, true, false, 4),
            ]);
        }
        let bonded = package_pads(v.package, family);
        let bond: Vec<usize> = (bonded.iter().enumerate())
            .flat_map(|(k, p)| p.iter().map(move |_| k))
            .collect();
        let pins = bonded.concat();
        let n = pins.len();
        // Pin sets are u64 masks.
        assert!(n <= 64);
        let mut flash_if = [0; 11];
        match family {
            Family::F1 => {
                flash_if[0] = 0x30;
                flash_if[4] = 0x80;
            }
            Family::F4 => {
                flash_if[4] = 0x8000_0000;
                flash_if[5] = 0x0fff_aaed;
            }
            // CR: LOCK and OPTLOCK.
            Family::Py32 => flash_if[5] = 0xc000_0000,
            // CTLR: LOCK and FLOCK; OBR of the factory option bytes.
            Family::Ch32 => {
                flash_if[4] = 0x8080;
                flash_if[7] = 0x03ff_ffdc;
                flash_if[8] = 0xffff_ffff;
            }
        }
        let mut exti = [0; 9];
        if family == Family::Py32 {
            exti[0] = 0xfff8_0000;
        }
        let mut s = Self {
            variant: v,
            family,
            flash: Arc::new(flash),
            ram: vec![0; v.ram as usize],
            now: 0,
            rcc,
            clocks,
            epoch: (0, 0.0),
            ports: (0..8).map(|k| Port::new(family, k)).collect(),
            afio: [0; 8],
            exti,
            flash_if,
            flash_unlocked: false,
            page: [0xff; FAST_PAGE],
            event: false,
            pwr: [
                match family {
                    Family::F4 if v.f446 => 0xc000,
                    Family::F4 => 0x4000,
                    _ => 0,
                },
                0,
            ],
            other: BTreeMap::new(),
            usarts,
            timers,
            spis,
            i2cs,
            adc: Adc::new(family),
            pins,
            bond,
            outside_levels: vec![None; bonded.len()],
            analog: vec![0.0; bonded.len()],
            drives: vec![Drive::Float; bonded.len()],
            pads: vec![Drive::Float; n],
            levels: vec![false; n],
            idr: [0; 8],
            pin_sigs: Vec::new(),
            sig_start: Vec::new(),
            alt_pins: 0,
            analog_pins: 0,
            events: Vec::new(),
            sent: Vec::new(),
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

    /// Bytes the USARTs sent since `epoch`: (time, byte).
    fn recent_serial(&self) -> impl Iterator<Item = (f64, u8)> + '_ {
        (self.usarts.iter()).flat_map(|u| u.log.iter().map(|&(c, b)| (self.time_of(c), b)))
    }

    /// Count cycles anew from cycle `c` on: the clock changes there.
    fn begin_epoch(&mut self, c: u64) {
        let t = self.time_of(c);
        let sent: Vec<_> = self.recent_serial().collect();
        self.sent.extend(sent);
        for u in &mut self.usarts {
            u.log.clear();
        }
        self.epoch = (c, t);
    }

    fn cycle_at(&self, t: f64) -> u64 {
        let c = self.epoch.0 as f64 + ((t - self.epoch.1) * self.clocks.hclk - 1e-6).ceil();
        c.max(0.0) as u64
    }

    fn map(&self) -> &'static [MapEntry] {
        match self.family {
            Family::F1 => F1_MAP,
            Family::F4 => F4_MAP,
            Family::Py32 => PY32_MAP,
            Family::Ch32 => CH32_MAP,
        }
    }

    /// Index in `exti` of the EXTI register at `off`.
    fn exti_reg(&self, off: u32) -> Option<usize> {
        match (self.family, off) {
            (Family::Py32, 0x00..=0x0c) => Some(2 + (off / 4) as usize),
            (Family::Py32, 0x60..=0x68) => Some(6 + ((off - 0x60) / 4) as usize),
            (Family::Py32, 0x80 | 0x84) => Some(((off - 0x80) / 4) as usize),
            (Family::Py32, _) => None,
            (_, 0x00..=0x14) => Some((off / 4) as usize),
            _ => None,
        }
    }

    /// The port whose pin drives EXTI line `line`.
    fn exti_port(&self, line: u32) -> u32 {
        if self.family == Family::Py32 {
            // EXTICR: one byte per line; 0 PA, 1 PB, 2 PF. Lines 9–15 are PA.
            if line > 8 {
                return 0;
            }
            let code = self.exti[6 + (line / 4) as usize] >> (8 * (line % 4)) & 3;
            return [0, 1, 5, 8][code as usize];
        }
        if self.family == Family::Ch32 {
            // AFIO_EXTICR: two bits per line; 0 PA, 2 PC, 3 PD.
            let code = self.afio[2] >> (2 * line) & 3;
            return if code == 1 { 8 } else { code };
        }
        self.afio[2 + (line / 4) as usize] >> (4 * (line % 4)) & 15
    }

    /// The peripheral at `addr`: (peripheral, register offset, clocked).
    fn decode(&self, addr: u32) -> Option<(Periph, u32, bool)> {
        let extra: &[MapEntry] = if self.variant.f446 {
            F446_EXTRA_MAP
        } else {
            &[]
        };
        self.map().iter().chain(extra).find_map(|&(b, p, en)| {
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
        self.usarts.iter().find(|u| u.number == n)
    }

    fn timer(&self, n: u8) -> Option<&Timer> {
        self.timers.iter().find(|t| t.number == n)
    }

    /// Output level of signal `s`, if its peripheral drives it.
    fn sig_out(&self, s: Sig) -> Option<bool> {
        match s {
            Sig::Tx(n) => self.usart(n).filter(|u| u.drives_tx()).map(|u| u.tx_level),
            Sig::Sck(n) => self
                .spis
                .iter()
                .find(|p| p.number == n && p.drives())
                .map(|p| p.sck),
            Sig::Mosi(n) => self
                .spis
                .iter()
                .find(|p| p.number == n && p.drives())
                .map(|p| p.mosi),
            Sig::Nss(n) => self.spis.iter().find(|p| p.number == n).and_then(Spi::nss),
            Sig::Scl(n) => self
                .i2cs
                .iter()
                .find(|p| p.number == n && p.enabled())
                .map(|p| p.scl),
            Sig::Sda(n) => self
                .i2cs
                .iter()
                .find(|p| p.number == n && p.enabled())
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
        self.analog_pins = 0;
        for (k, &p) in self.pins.iter().enumerate() {
            self.sig_start.push(self.pin_sigs.len());
            let mode = self.ports[usize::from(p / 16)].mode(self.family, u32::from(p % 16));
            match mode {
                Mode::Alt { .. } => self.alt_pins |= 1 << k,
                Mode::Analog => self.analog_pins |= 1 << k,
                _ => {}
            }
            match (self.family, mode) {
                (Family::F1 | Family::Ch32, Mode::Analog | Mode::Output { .. }) => {}
                // AFIO_MAPR.
                (Family::F1, _) => self.pin_sigs.extend(f1_signals(p, self.afio[1])),
                (Family::Ch32, _) => self.pin_sigs.extend(ch32_signals(p, self.afio[1])),
                (Family::F4, Mode::Alt { af, .. }) => {
                    self.pin_sigs.extend(f4_signal(p, af, self.variant.f446));
                }
                (Family::Py32, Mode::Alt { af, .. }) => {
                    self.pin_sigs.extend(py32_signal(p, af));
                }
                (Family::F4 | Family::Py32, _) => {}
            }
        }
        self.sig_start.push(self.pin_sigs.len());
    }

    /// The signals of pin `k` (see `map_signals`).
    fn signals_of(&self, k: usize) -> &[Sig] {
        &self.pin_sigs[self.sig_start[k]..self.sig_start[k + 1]]
    }

    /// Level of input signal `s`: that of the first pin carrying it (high
    /// when none does).
    fn pin_level(&self, s: Sig) -> bool {
        (0..self.pins.len())
            .find(|&k| self.signals_of(k).contains(&s))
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
        // Pads that share a package pin see each other's drive.
        let shared = self.pins.len() > self.drives.len();
        for k in bits(which & all) {
            let p = self.pins[k];
            let port = &self.ports[usize::from(p / 16)];
            let b = u32::from(p % 16);
            let mode = port.mode(self.family, b);
            let drive = match mode {
                Mode::Output { .. } => mode.drive(Some(port.odr(self.family) >> b & 1 != 0)),
                Mode::Alt { .. } => {
                    mode.drive(self.signals_of(k).iter().find_map(|&s| self.sig_out(s)))
                }
                _ => mode.drive(None),
            };
            if drive != self.pads[k] {
                self.pads[k] = drive;
                let pin = self.bond[k];
                let drive = if shared {
                    (0..self.pins.len())
                        .filter(|&j| self.bond[j] == pin)
                        .fold(Drive::Float, |d, j| d.with(self.pads[j]))
                } else {
                    drive
                };
                if drive != self.drives[pin] {
                    self.drives[pin] = drive;
                    self.events.push(PinEvent {
                        time: t,
                        pin,
                        drive,
                    });
                }
            }
        }
        for k in bits(if shared { all } else { which & all }) {
            let pin = self.bond[k];
            let ext = self.outside_levels[pin];
            let level = match self.drives[pin] {
                Drive::High => true,
                Drive::Low => false,
                Drive::PullUp => ext.unwrap_or(true),
                Drive::PullDown | Drive::Float => ext.unwrap_or(false),
            };
            if level != self.levels[k] {
                self.levels[k] = level;
                changed |= 1 << k;
            }
            let (port, bit) = (usize::from(self.pins[k] / 16), self.pins[k] % 16);
            let seen = level && self.analog_pins >> k & 1 == 0;
            self.idr[port] = self.idr[port] & !(1 << bit) | u32::from(seen) << bit;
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
        if self.exti_port(line) == port {
            let edge = if level { self.exti[2] } else { self.exti[3] };
            if edge >> line & 1 != 0 {
                self.exti[5] |= 1 << line;
                self.event |= self.exti[1] >> line & 1 != 0;
            }
        }
        // Peripheral inputs.
        for j in self.sig_start[k]..self.sig_start[k + 1] {
            match self.pin_sigs[j] {
                Sig::Rx(n) => {
                    if let Some(i) = self.usarts.iter().position(|u| u.number == n) {
                        let d = self.clocks.pclk_div(self.usarts[i].apb2);
                        self.usarts[i].rx_edge(level, cycle, d);
                    }
                }
                Sig::Ch(t, c) => {
                    if let Some(tm) = self.timers.iter_mut().find(|x| x.number == t) {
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
                        set(exti_irq(self.family, line));
                    }
                }
            }
            IrqGroup::Usart => {
                for u in self.usarts.iter().filter(|u| u.irq()) {
                    if self.family == Family::Py32 {
                        set(27);
                        continue;
                    }
                    if self.family == Family::Ch32 {
                        set(32);
                        continue;
                    }
                    set(match u.number {
                        1 => 37,
                        2 => 38,
                        3 => 39,
                        4 => 52,
                        5 => 53,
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
                    if self.family == Family::Py32 {
                        // TIM1: CC on 14, update, trigger, COM and break on 13.
                        if t.number != 1 {
                            set(21);
                            continue;
                        }
                        if l & 2 != 0 {
                            set(14);
                        }
                        if l & !2 != 0 {
                            set(13);
                        }
                        continue;
                    }
                    if self.family == Family::Ch32 {
                        // TIM1: update, compare, trigger and break apart.
                        let lines = [(1, 35), (2, 37), (4, 36), (8, 34)];
                        if t.number == 2 {
                            set(38);
                        } else {
                            lines.iter().filter(|e| l & e.0 != 0).for_each(|e| set(e.1));
                        }
                        continue;
                    }
                    // Update, compare, trigger and break lines.
                    let four = match t.number {
                        1 => Some([25, 27, 26, 24]),
                        8 => Some([44, 46, 45, 43]),
                        _ => None,
                    };
                    if let Some(lines) = four {
                        (lines.iter().enumerate())
                            .filter(|(b, _)| l >> b & 1 != 0)
                            .for_each(|(_, &n)| set(n));
                        continue;
                    }
                    match t.number {
                        2 => set(28),
                        3 => set(29),
                        4 => set(30),
                        5 => set(50),
                        6 => set(54),
                        7 => set(55),
                        12 => set(43),
                        13 => set(44),
                        14 => set(45),
                        9 => set(24),
                        10 => set(25),
                        _ => set(26),
                    }
                }
            }
            IrqGroup::Spi => {
                for s in self.spis.iter().filter(|s| s.irq()) {
                    if self.family == Family::Py32 {
                        set(25);
                        continue;
                    }
                    if self.family == Family::Ch32 {
                        set(33);
                        continue;
                    }
                    set(match s.number {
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
                    // PY32: one I2C1 line.
                    if self.family == Family::Py32 {
                        if ev || er {
                            set(23);
                        }
                        continue;
                    }
                    let base = match i.number {
                        _ if self.family == Family::Ch32 => 30,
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
                    set(match self.family {
                        Family::Py32 => 12,
                        Family::Ch32 => 29,
                        _ => 18,
                    });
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
                    let rx = self.pin_level(Sig::Rx(self.usarts[i].number));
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
                    let miso = self.pin_level(Sig::Miso(self.spis[i].number));
                    let d = self.clocks.pclk_div(self.spis[i].apb2);
                    outputs |= self.spis[i].service(at, d, miso);
                }
            }
            for i in 0..self.i2cs.len() {
                if self.i2cs[i].next_event() == at {
                    let sda = self.pin_level(Sig::Sda(self.i2cs[i].number));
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
            Family::Ch32 => self.rcc.ch32_adcpre(),
            Family::F4 => 2 * ((self.adc.ccr >> 16 & 3) + 1),
            Family::Py32 => {
                let (hsi, div) = self.adc.py32_clock();
                if hsi {
                    // HCLK cycles per ADC clock, rounded.
                    let f = self.rcc.hsi_hz() / div as f64;
                    return ((self.clocks.hclk / f).round() as u64).max(1);
                }
                return self.clocks.pclk_div(true) * div;
            }
        };
        self.clocks.pclk_div(true) * u64::from(pre)
    }

    /// Voltage on ADC channel `ch`.
    fn adc_input(&self, ch: u8) -> f64 {
        if self.family == Family::Py32 && ch >= 10 {
            return self.adc.internal(ch, self.vdd);
        }
        let p = match ch {
            // CH32V003: PA2, PA1, PC4, PD2, PD3, PD5, PD6, PD4.
            0..=7 if self.family == Family::Ch32 => [2, 1, 36, 50, 51, 53, 54, 52][usize::from(ch)],
            _ if self.family == Family::Ch32 => return self.adc.internal(ch, self.vdd),
            0..=7 => ch,
            8 | 9 => 16 + ch - 8,
            16.. => return self.adc.internal(ch, self.vdd),
            _ => 32 + ch - 10,
        };
        self.pins
            .iter()
            .position(|&q| q == p)
            .map_or(0.0, |k| self.analog[self.bond[k]].clamp(0.0, self.vdd))
    }

    // ---- registers -------------------------------------------------------

    fn periph_read(&mut self, periph: Periph, offset: u32) -> u32 {
        let now = self.now;
        match periph {
            Periph::Rcc => self.rcc.read(offset),
            Periph::Flash => {
                let k = (offset / 4) as usize;
                let v = *self.flash_if.get(k).unwrap_or(&0);
                let lock_bit = if self.family.f1_like() {
                    1 << 7
                } else {
                    1 << 31
                };
                let cr = if self.family == Family::Py32 { 5 } else { 4 };
                if k == cr && self.flash_unlocked {
                    v & !lock_bit
                } else {
                    v
                }
            }
            Periph::Pwr => match offset {
                0 => self.pwr[0],
                // VOSRDY; the F446's over-drive is ready when it is on.
                4 if self.family == Family::F4 => self.pwr[1] | 1 << 14 | self.pwr[0] & 3 << 16,
                4 => self.pwr[1],
                _ => 0,
            },
            Periph::Gpio(n) => {
                let port = &self.ports[n];
                let idr = if self.family.f1_like() { 8 } else { 0x10 };
                if offset == idr {
                    self.idr[n]
                } else {
                    let k = match (self.family, offset) {
                        (Family::F1 | Family::Ch32, 0x00) => 0,
                        (Family::F1 | Family::Ch32, 0x04) => 1,
                        (Family::F1 | Family::Ch32, 0x0c) => 3,
                        (Family::F1 | Family::Ch32, 0x18) => 6,
                        (Family::F4 | Family::Py32, 0..=0x0c) => (offset / 4) as usize,
                        (Family::F4 | Family::Py32, 0x14) => 5,
                        (Family::F4 | Family::Py32, 0x1c) => 7,
                        (Family::F4 | Family::Py32, 0x20) => 8,
                        (Family::F4 | Family::Py32, 0x24) => 9,
                        _ => return 0,
                    };
                    port.regs[k]
                }
            }
            Periph::Afio => *self.afio.get((offset / 4) as usize).unwrap_or(&0),
            Periph::Exti => self.exti_reg(offset).map_or(0, |k| self.exti[k]),
            Periph::Usart(i) => self.usarts[i].read(offset),
            Periph::Timer(i) => self.timers[i].read(offset, now),
            Periph::Spi(i) => self.spis[i].read(offset),
            Periph::I2c(i) => {
                let d = self.clocks.pclk_div(false);
                self.i2cs[i].read(offset, now, d)
            }
            Periph::Adc => self.adc.read(offset),
            Periph::AdcCommon => match offset {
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
                    (Family::F1 | Family::Ch32, 0x00) => port.regs[0] = v,
                    (Family::F1 | Family::Ch32, 0x04) => port.regs[1] = v,
                    (Family::F1 | Family::Ch32, 0x0c) | (Family::F4 | Family::Py32, 0x14) => {
                        port.set_odr(family, v);
                    }
                    (Family::F1 | Family::Ch32, 0x10) | (Family::F4 | Family::Py32, 0x18) => {
                        let odr = port.odr(family);
                        port.set_odr(family, (odr | v) & !(v >> 16) | v & 0xffff);
                    }
                    // BRR.
                    (Family::F1 | Family::Ch32, 0x14) | (Family::Py32, 0x28) => {
                        let odr = port.odr(family);
                        port.set_odr(family, odr & !v);
                    }
                    (Family::F1 | Family::Ch32, 0x18) => port.regs[6] = v,
                    (Family::F4 | Family::Py32, 0..=0x0c) => port.regs[(off / 4) as usize] = v,
                    (Family::F4 | Family::Py32, 0x1c) => port.regs[7] = v,
                    (Family::F4 | Family::Py32, 0x20) => port.regs[8] = v,
                    (Family::F4 | Family::Py32, 0x24) => port.regs[9] = v,
                    _ => {}
                }
                // Pin modes and AF numbers decide which signals pins carry.
                if matches!(
                    (family, off),
                    (Family::F1 | Family::Ch32, 0x00 | 0x04)
                        | (Family::F4 | Family::Py32, 0x00 | 0x20 | 0x24)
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
            Periph::Exti => match self.exti_reg(off) {
                // Software interrupt: SWIER sets PR for enabled lines.
                Some(4) => {
                    self.exti[4] = v;
                    self.exti[5] |= v & self.exti[0];
                }
                Some(5) => {
                    self.exti[5] &= !v;
                    self.exti[4] &= !v;
                }
                Some(k) => self.exti[k] = v,
                None => {}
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
    fn flash_reg(&mut self, offset: u32, value: u32) {
        if self.family == Family::Py32 {
            self.py32_flash_reg(offset, value);
            return;
        }
        let index = (offset / 4) as usize;
        match offset {
            0x04 => {
                // KEYR: KEY1 then KEY2 unlocks.
                if value == 0x45670123 {
                    self.flash_if[1] = value;
                } else if value == 0xcdef89ab && self.flash_if[1] == 0x45670123 {
                    self.flash_unlocked = true;
                }
            }
            // CH32V003 MODEKEYR: the same keys unlock fast programming.
            0x24 if self.family == Family::Ch32 => {
                if value == 0xcdef89ab && self.flash_if[9] == 0x45670123 {
                    self.flash_if[4] &= !FLOCK;
                }
                self.flash_if[9] = value;
            }
            0x0c => self.flash_if[3] &= !value,
            0x10 => {
                let lock = if self.family.f1_like() {
                    1 << 7
                } else {
                    1 << 31
                };
                if value & lock != 0 {
                    self.flash_unlocked = false;
                    self.flash_if[4] = value;
                    return;
                }
                if !self.flash_unlocked {
                    return;
                }
                let fast = self.flash_if[4] & FLOCK == 0 && value & FLOCK == 0;
                self.flash_if[4] = value | lock;
                match self.family {
                    Family::Ch32 if value & (FTPG | FTER) != 0 => {
                        self.flash_if[4] |= if fast { 0 } else { FLOCK };
                        if fast {
                            self.fast_page(value);
                        }
                    }
                    Family::F1 | Family::Ch32 if value & 1 << 6 != 0 => {
                        // STRT: page erase (1 KB) or mass erase.
                        let flash = Arc::make_mut(&mut self.flash);
                        if value & 4 != 0 {
                            flash.fill(0xff);
                        } else if value & 2 != 0 {
                            let page_start = (self.flash_if[5] & 0x000f_fc00) as usize;
                            if let Some(page) = flash.get_mut(page_start..page_start + 1024) {
                                page.fill(0xff);
                            }
                        }
                        self.flash_if[3] |= 1 << 5;
                        self.flash_if[4] &= !(1 << 6);
                    }
                    Family::F4 if value & 1 << 16 != 0 => {
                        let flash = Arc::make_mut(&mut self.flash);
                        if value & 4 != 0 {
                            flash.fill(0xff);
                        } else if value & 2 != 0 {
                            let s = (value >> 3 & 15) as usize;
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
            0x14 if self.family.f1_like() => self.flash_if[5] = value,
            _ => {
                if let Some(r) = self.flash_if.get_mut(index) {
                    *r = value;
                }
            }
        }
    }

    /// CH32V003 fast programming (reference manual §16.4.6 and §16.4.7), after
    /// a write of `v` to CTLR: erase the 64-byte page at ADDR, or clear the
    /// buffer, or program the buffer there. It is done at once.
    fn fast_page(&mut self, v: u32) {
        if v & FTPG != 0 && v & BUFRST != 0 {
            self.page = [0xff; FAST_PAGE];
        }
        if v & 1 << 6 != 0 {
            let a = self.flash_if[5] as usize & 0xffff & !(FAST_PAGE - 1);
            if let Some(page) = Arc::make_mut(&mut self.flash).get_mut(a..a + FAST_PAGE) {
                if v & FTER != 0 {
                    page.fill(0xff);
                } else {
                    page.iter_mut().zip(self.page).for_each(|(p, b)| *p &= b);
                }
            }
        }
        self.flash_if[3] |= 1 << 5;
        self.flash_if[4] &= !(1 << 6 | BUFRST | BUFLOAD);
    }

    /// PY32 flash interface (reference manual §4.8): KEYR at 0x08, SR at
    /// 0x10, CR at 0x14 (LOCK bit 31).
    fn py32_flash_reg(&mut self, off: u32, v: u32) {
        match off {
            0x08 => {
                if v == 0x45670123 {
                    self.flash_if[2] = v;
                } else if v == 0xcdef89ab && self.flash_if[2] == 0x45670123 {
                    self.flash_unlocked = true;
                }
            }
            // SR: EOP, WRPERR and OPTVERR clear when written 1.
            0x10 => self.flash_if[4] &= !v,
            0x14 => {
                if v & 1 << 31 != 0 {
                    self.flash_unlocked = false;
                    self.flash_if[2] = 0;
                    self.flash_if[5] = v | 1 << 30;
                } else if self.flash_unlocked {
                    // PGSTRT and OPTSTRT end at once.
                    self.flash_if[5] = v & !(1 << 19 | 1 << 17) | 1 << 31;
                }
            }
            _ => {
                if let Some(r) = self.flash_if.get_mut((off / 4) as usize) {
                    *r = v;
                }
            }
        }
    }

    /// PY32: a word write with CR.PG programs it at once; with PER, SER or
    /// MER it erases the 128-byte page, the 4 KB sector or all the flash.
    /// The real part programs a whole page from a 32-word buffer
    /// (PGSTRT before the last word); doing each word at once is assumed
    /// to be equivalent for programs that follow that sequence.
    fn py32_program(&mut self, addr: u32, size: u32, v: u32) -> Option<()> {
        let cr = self.flash_if[5];
        if !self.flash_unlocked || size != 4 || cr & (1 | 1 << 1 | 1 << 2 | 1 << 11) == 0 {
            return None;
        }
        let o = (addr & 0x00ff_ffff) as usize;
        let flash = Arc::make_mut(&mut self.flash);
        let erase = |len: usize, flash: &mut Vec<u8>| {
            let start = o & !(len - 1);
            if let Some(b) = flash.get_mut(start..start + len) {
                b.fill(0xff);
            }
        };
        if cr & 1 << 2 != 0 {
            flash.fill(0xff);
        } else if cr & 1 << 11 != 0 {
            erase(4096, flash);
        } else if cr & 1 << 1 != 0 {
            erase(128, flash);
        } else {
            let b = flash.get_mut(o..o + 4)?;
            for (k, x) in b.iter_mut().enumerate() {
                *x &= (v >> (8 * k)) as u8;
            }
        }
        self.flash_if[4] |= 1;
        Some(())
    }

    /// Program flash at `addr` (programming enabled and unlocked).
    fn program(&mut self, addr: u32, size: u32, v: u32) -> Option<()> {
        if self.family == Family::Py32 {
            return self.py32_program(addr, size, v);
        }
        if self.family == Family::Ch32 && self.flash_unlocked && self.flash_if[4] & FTPG != 0 {
            // Fast programming fills the page buffer.
            let o = addr as usize % FAST_PAGE;
            let bytes = v.to_le_bytes();
            self.page[o..o + size as usize].copy_from_slice(&bytes[..size as usize]);
            return Some(());
        }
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
        let eop = if self.family.f1_like() { 1 << 5 } else { 1 };
        self.flash_if[3] |= eop;
        Some(())
    }

    fn sysmem(&self, addr: u32) -> u32 {
        let (fsize, uid) = match self.family {
            // The factory option bytes, each beside its complement: no read
            // protection, PD7 as NRST, nothing write-protected.
            Family::Ch32 if addr & !63 == 0x1fff_f800 => {
                return if addr & 60 == 0 {
                    0x08f7_5aa5
                } else {
                    0x00ff_00ff
                };
            }
            Family::F1 | Family::Ch32 => (0x1fff_f7e0, 0x1fff_f7e8),
            Family::F4 => (0x1fff_7a22, 0x1fff_7a10),
            Family::Py32 => {
                // HSI trim words (4, 8, 16, 22.12, 24 MHz) at 0x1fff0f00:
                // the factory values are not known, so one plausible trim.
                if (0x1fff_0f00..0x1fff_0f14).contains(&addr) {
                    return 0x10ff;
                }
                (0x1fff_0ffc, 0x1fff_0e00)
            }
        };
        if addr & !3 == fsize & !3 {
            let v = self.variant.flash >> 10;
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
            0x1f => Some(self.sysmem(addr) >> ((addr & 3) * 8) & size_mask(size)),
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
                Some(v >> ((addr & 3) * 8) & size_mask(size))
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
                        let v = (value & size_mask(size)) << shift;
                        let v = match (self.family, off) {
                            (Family::F1 | Family::Ch32, 0x10 | 0x14)
                            | (Family::F4 | Family::Py32, 0x18)
                            | (Family::Py32, 0x28) => v,
                            _ => {
                                let old = self.periph_read(p, off);
                                old & !(size_mask(size) << shift) | v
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

    fn wait_states(&self, addr: u32) -> u32 {
        // CH32V003 FLASH_ACTLR.LATENCY; the ARM cores do not ask.
        let flash = matches!(addr >> 24, 0x00 | 0x08);
        if flash {
            self.flash_if[0] & 3
        } else {
            0
        }
    }

    fn take_event(&mut self) -> bool {
        std::mem::take(&mut self.event)
    }
}

fn size_mask(size: u32) -> u32 {
    if size >= 4 {
        u32::MAX
    } else {
        (1 << (8 * size)) - 1
    }
}

/// The processor of a chip.
#[derive(Debug, Clone)]
enum Processor {
    Arm(Box<Cpu>),
    Riscv(Box<Rv>),
}

impl Processor {
    fn cycles(&self) -> u64 {
        match self {
            Self::Arm(c) => c.cycles,
            Self::Riscv(c) => c.cycles,
        }
    }

    fn halted(&self) -> Option<&Halt> {
        match self {
            Self::Arm(c) => c.halted(),
            Self::Riscv(c) => c.halted(),
        }
    }

    fn step(&mut self, sys: &mut System, bound: u64) {
        match self {
            Self::Arm(c) => {
                c.step(sys, bound);
            }
            Self::Riscv(c) => c.step(sys, bound),
        }
    }

    /// The program asked for a system reset.
    fn wants_reset(&self) -> bool {
        match self {
            Self::Arm(c) => c.scs.reset_request,
            Self::Riscv(c) => c.pfic.reset_request,
        }
    }

    /// Start over at `cycle`.
    fn reset(&mut self, sys: &mut System, cycle: u64) {
        match self {
            Self::Arm(c) => {
                c.cycles = cycle;
                c.reset(sys);
            }
            Self::Riscv(c) => {
                c.cycles = cycle;
                c.reset();
            }
        }
    }
}

/// An STM32 with its program.
#[derive(Debug, Clone)]
pub struct Stm32 {
    cpu: Processor,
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
        // SysTick calibration: 1 ms of HCLK / 8 at the reset clock.
        let arm = |core, irqs, calib| Processor::Arm(Box::new(Cpu::new(core, irqs, calib)));
        let mut cpu = match v.family {
            Family::F1 => arm(Core::M3, 43, 9000),
            Family::F4 if v.f446 => arm(Core::M4F, 97, 22500),
            Family::F4 => arm(Core::M4F, 86, 10500),
            Family::Py32 => arm(Core::M0Plus, 32, 1000),
            Family::Ch32 => Processor::Riscv(Box::default()),
        };
        cpu.reset(&mut sys, 0);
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
        self.sys.variant
    }

    /// Pin names, in pin index order ("PA0" …; "PD6/PA1" for a pin with two
    /// pads).
    pub fn pin_names(&self) -> Vec<String> {
        let mut names = vec![String::new(); self.sys.drives.len()];
        for (&p, &k) in self.sys.pins.iter().zip(&self.sys.bond) {
            if !names[k].is_empty() {
                names[k].push('/');
            }
            names[k] += &pin_name(p);
        }
        names
    }

    /// Simulated time (s).
    pub fn time(&self) -> f64 {
        self.sys.time_of(self.cpu.cycles())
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
        if k < self.sys.outside_levels.len() && self.sys.outside_levels[k] != level {
            self.sys.outside_levels[k] = level;
            self.sys.now = self.cpu.cycles();
            self.sys.refresh(self.cpu.cycles());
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
        let mut v = self.sys.sent.clone();
        v.extend(self.sys.recent_serial());
        v.sort_by(|a, b| a.0.total_cmp(&b.0));
        v
    }

    /// Forget serial bytes sent before `t`.
    pub fn forget_serial(&mut self, t: f64) {
        let c = self.sys.cycle_at(t);
        for u in &mut self.sys.usarts {
            u.log.retain(|e| e.0 >= c);
        }
        self.sys.sent.retain(|e| e.0 >= t);
    }

    /// Console bytes for the receiver of the console USART (USART1, or the
    /// first one with its receiver on).
    pub fn send_serial(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        let now = self.cpu.cycles();
        let sys = &mut self.sys;
        let k = sys
            .usarts
            .iter()
            .position(|u| u.number == 1 && u.enabled())
            .or_else(|| sys.usarts.iter().position(Usart::enabled))
            .unwrap_or(0);
        let d = sys.clocks.pclk_div(sys.usarts[k].apb2);
        sys.usarts[k].send(bytes, now, d);
        sys.update_next();
    }

    /// Run until time `t` (s), an ADC sample (with `stop_on_sample`) or a
    /// halt.
    pub fn run_until(&mut self, t: f64) {
        let mut until = self.sys.cycle_at(t);
        loop {
            let now = self.cpu.cycles();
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
            if self.cpu.wants_reset() {
                self.system_reset();
            }
            if self.sys.clock_changed {
                // Cycles after this point run at the new clock.
                self.sys.begin_epoch(self.cpu.cycles());
                self.sys.clocks = self.sys.rcc.clocks();
                self.sys.clock_changed = false;
                until = self.sys.cycle_at(t);
            }
        }
    }

    /// AIRCR.SYSRESETREQ: reset the core and the peripherals (RAM keeps
    /// its contents, the flash its program).
    fn system_reset(&mut self) {
        let c = self.cpu.cycles();
        self.sys.begin_epoch(c);
        let flash = std::mem::take(&mut self.sys.flash);
        let ram = std::mem::take(&mut self.sys.ram);
        let ext = self.sys.outside_levels.clone();
        let analog = self.sys.analog.clone();
        let pad_drives = self.sys.pads.clone();
        let drives = self.sys.drives.clone();
        let events = std::mem::take(&mut self.sys.events);
        let sent = std::mem::take(&mut self.sys.sent);
        let epoch = self.sys.epoch;
        let vdd = self.sys.vdd;
        let hse = self.sys.rcc.hse;
        let image = Image::default();
        let Ok(mut sys) = System::new(self.sys.variant, &image, hse) else {
            return;
        };
        sys.flash = flash;
        sys.ram = ram;
        sys.outside_levels = ext;
        sys.analog = analog;
        sys.vdd = vdd;
        sys.epoch = epoch;
        sys.now = c;
        sys.sent = sent;
        sys.events = events;
        sys.pads = pad_drives;
        sys.drives = drives;
        sys.refresh(c);
        self.sys = sys;
        self.cpu.reset(&mut self.sys, c);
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
        assert_eq!(s.write(0x0800_0000 + s.variant.flash, 2, 0), None);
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
        s.outside_levels[pb9] = Some(true);
        s.refresh(0);
        // I2C1 SDA on PB7 (a floating input, low).
        assert!(!s.pin_level(Sig::Sda(1)));
        s.write(0x4001_0004, 4, 1 << 1).unwrap(); // AFIO_MAPR: I2C1 on PB8/PB9
        assert!(s.pin_level(Sig::Sda(1)));
        s.outside_levels[pb9] = Some(false);
        s.refresh(0);
        assert!(!s.pin_level(Sig::Sda(1)));
        s.write(0x4001_0c04, 4, 0x4444_4424).unwrap(); // CRH: PB9 output
        assert!(s.pin_level(Sig::Sda(1)), "no pin carries SDA");

        let mut s = System::new(by_name("STM32F401CC").unwrap(), &Image::default(), 8e6).unwrap();
        s.write(0x4002_3830, 4, 2).unwrap(); // GPIOB clock
        let pb7 = pin_of(&s, 1, 7);
        s.outside_levels[pb7] = Some(false);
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

    /// IDR follows the levels outside and the modes: an analog pin reads 0.
    #[test]
    fn input_register_follows_levels_and_modes() {
        for (part, clock, idr, mode, analog, input) in [
            (
                "STM32F103C8",
                (0x4002_1018, 4),
                0x4001_0808,
                0x4001_0800,
                0x4444_4404,
                0x4444_4444,
            ),
            (
                "STM32F446RE",
                (0x4002_3830, 1),
                0x4002_0010,
                0x4002_0000,
                0xa800_000c,
                0xa800_0000,
            ),
        ] {
            let mut s = System::new(by_name(part).unwrap(), &Image::default(), 8e6).unwrap();
            s.write(clock.0, 4, clock.1).unwrap();
            let pa1 = pin_of(&s, 0, 1);
            let read = |s: &mut System| s.read(idr, 4).unwrap() >> 1 & 1;
            assert_eq!(read(&mut s), 0, "{part}");
            s.outside_levels[pa1] = Some(true);
            s.refresh(0);
            assert_eq!(read(&mut s), 1, "{part}");
            s.write(mode, 4, analog).unwrap();
            assert_eq!(read(&mut s), 0, "{part} analog");
            s.write(mode, 4, input).unwrap();
            assert_eq!(read(&mut s), 1, "{part} input again");
        }
    }

    #[test]
    fn flash_programming() {
        program("STM32F103C8", 0x4002_2000);
        program("STM32F401CC", 0x4002_3c00);
    }

    #[test]
    fn py32_sop8_pins() {
        let s = System::new(by_name("PY32F002AL15S").unwrap(), &Image::default(), 8e6).unwrap();
        let names: Vec<String> = s.pins.iter().map(|&p| pin_name(p)).collect();
        assert_eq!(names, ["PA4", "PA3", "PA14", "PA13", "PA2", "PA1"]);
    }

    #[test]
    fn py32_flash_and_exti() {
        let mut s = System::new(by_name("PY32F002A").unwrap(), &Image::default(), 8e6).unwrap();
        // Locked: a write faults.
        assert_eq!(s.write(0x0800_1000, 4, 0), None);
        s.write(0x4002_2008, 4, 0x4567_0123).unwrap();
        s.write(0x4002_2008, 4, 0xcdef_89ab).unwrap();
        assert_eq!(s.read(0x4002_2014, 4).unwrap() >> 31, 0);
        s.write(0x4002_2014, 4, 1).unwrap(); // PG
        s.write(0x0800_1000, 4, 0x1234_5678).unwrap();
        assert_eq!(s.read(0x0800_1000, 4), Some(0x1234_5678));
        assert_eq!(
            s.write(0x0800_1004, 2, 0),
            None,
            "halfword programming faults"
        );
        s.write(0x4002_2014, 4, 2).unwrap(); // PER
        s.write(0x0800_1040, 4, 0).unwrap();
        assert_eq!(s.read(0x0800_1000, 4), Some(0xffff_ffff));
        assert_eq!(s.read(0x4002_2010, 4).unwrap() & 1, 1);

        // PB3 falling edge on EXTI3 (EXTICR1 field 3 = PB) raises IRQ 6.
        s.write(0x4002_1034, 4, 2).unwrap(); // GPIOB clock
        s.write(0x5000_0400, 4, !(3 << 6)).unwrap(); // PB3 input
        let pb3 = pin_of(&s, 1, 3);
        s.outside_levels[pb3] = Some(true);
        s.refresh(0);
        s.write(0x4002_1860, 4, 1 << 24).unwrap();
        s.write(0x4002_1804, 4, 1 << 3).unwrap(); // FTSR
        s.write(0x4002_1880, 4, 1 << 3).unwrap(); // IMR
        s.outside_levels[pb3] = Some(false);
        s.refresh(0);
        s.update_irq();
        assert_eq!(s.irq, 1 << 6);
        s.write(0x4002_180c, 4, 1 << 3).unwrap();
        assert_eq!(s.irq, 0);
    }
}
