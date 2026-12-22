//! The ESP32: both CPUs, memory map, the interrupt matrices, clocks, UARTs,
//! timer groups, GPIO, SPI flash, the I2C and SPI2 / SPI3 controllers, the
//! LED PWM controller, and the run loop that hands ROM addresses to the native ROM (see
//! [`crate::rom`]).
//!
//! CPUs: the PRO CPU starts at the image's entry; the APP CPU is held in
//! reset until the program releases it (DPORT APPCPU_CTRL_A..C) and has
//! given `ets_set_appcpu_boot_addr`, then starts there as the ROM would.
//! The CPUs take turns, the one behind in cycles going next, so that each
//! sees the other's memory writes in time order (one instruction apart); a
//! CPU waiting in WAITI naps meanwhile (see [`Esp32::run_until`]).
//! Each has its own interrupt matrix (PRO at 0x3FF00104, APP at
//! 0x3FF00218), flash MMU table and GPIO interrupt enable. A source mapped
//! to one of the CPU's internal interrupts (6, 7, 11, 15, 16, 29) drives
//! nothing.
//!
//! Timer groups (see [`crate::timg`]): T0, T1 and the LACT of each, on
//! interrupt sources 14–21 (level) and 58–65 (edge).
//!
//! Memory: internal SRAM0 as IRAM at 0x40070000 (192 KB), SRAM2 + SRAM1
//! as DRAM at 0x3FFAE000–0x3FFFFFFF (328 KB), RTC fast memory at
//! 0x3FF80000 (data) and 0x400C0000 (instructions), RTC slow memory at
//! 0x50000000, flash through the cache windows (see [`crate::image`]),
//! peripherals at 0x3FF00000 (and the UARTs' AHB window at 0x60000000).
//! Unmodelled peripheral registers read back what was written; the ROM's
//! data area reads as zeros.
//!
//! Flash cache: each CPU's MMU table (PRO at DPORT 0x3FF10000, APP at
//! 0x3FF12000; 64 KB pages:
//! entries 0–63 DROM0 at 0x3F400000, 64–127 IRAM0 at 0x400D0000…, 128–191
//! IRAM1 at 0x40400000, 192–255 IROM0 at 0x40800000; bit 8 marks an entry
//! invalid), set at reset as the bootloader leaves it for the image. The
//! cache itself is not modelled (always enabled, never stale, idle).
//!
//! RTC: the slow clock (150 kHz RC, 32.768 kHz crystal or 8.5 MHz / 256 by
//! ANA_CLK_RTC_SEL; nominal) counts RTC time (TIME_UPDATE latches it in
//! TIME0 / TIME1); the timer groups' RTC calibration is ready at once with
//! the nominal count; RTC_CNTL STORE4 / STORE5 hold the crystal and APB
//! frequencies as the bootloader leaves them; the internal analog I2C
//! (PLL) registers are kept, without effect.
//!
//! I2C: I2C0 at 0x3FF53000 and I2C1 at 0x3FF67000 (the FIFO also through
//! the AHB window, 0x60013000 / 0x60027000), as masters (see
//! [`crate::i2c`]) on GPIO matrix signals 29 / 30 and 95 / 96, interrupt
//! sources 49 / 50; DPORT PERIP_RST_EN bits 7 / 18 reset them.
//!
//! SPI: SPI2 (HSPI) at 0x3FF64000 and SPI3 (VSPI) at 0x3FF65000 as
//! masters (see [`crate::spi`]): CLK, D (MOSI), CS0–CS2 out and Q (MISO)
//! in on GPIO matrix signals 8, 10, 11, 61, 62 / 9 and 63, 65, 68, 69, 70
//! / 64, or IO_MUX function 2 of their native pins; interrupt sources
//! 30 / 31; DPORT PERIP_RST_EN bits 6 / 16 reset them.
//!
//! LEDC: the LED PWM controller at 0x3FF59000 (see [`crate::ledc`]) on GPIO
//! matrix signals 71–78 (high-speed channels) and 79–86 (low-speed),
//! interrupt source 43; DPORT PERIP_RST_EN bit 11 resets it.
//!
//! ADC / DAC: SENS at 0x3FF48800 and RTCIO PAD_DAC1 / PAD_DAC2 (see
//! [`crate::analog`]): one-shot conversions of both SAR ADCs, sampling the
//! voltage given by [`Esp32::set_analog`] (with `stop_on_sample` the run
//! stops before each sample so the host can give the voltage of that
//! instant), and the two DACs, which drive GPIO25 / GPIO26 as
//! [`Drive::Analog`]. eFuse BLK0 word 4 holds an ADC Vref of 1100 mV
//! (ADC_VREF = 0x10, "−0" steps of 7 mV from 1100; assumed), so ESP-IDF's
//! line-fitting calibration works; no two-point values are burnt.
//!
//! Clocks: PLL with CPU_PER_CONF selecting 80 / 160 / 240 MHz and APB at
//! 80 MHz, as the second-stage bootloader leaves them; with RTC_CNTL
//! SOC_CLK_SEL = XTAL, 40 MHz for both. Not modelled: Wi-Fi / Bluetooth,
//! the watchdogs, RMT, MCPWM, I2S, the hall sensor, touch pads, the ADCs'
//! digital (DMA) controller, the DACs' cosine generator, the rest of RTCIO
//! (RTC GPIO), the SRAM1 instruction alias, PSRAM, sleep modes.

use std::cell::Cell;
use std::collections::BTreeMap;

use esp8266::uart::Uart;
use esp8266::{Drive, PinEvent};
use xtensa::{Bus, Cpu, Halt, ESP32, ESP32_APP};

use crate::analog::{self, Analog, DAC_PINS};
use crate::gpio::{Gpio, PINS, UART_SIG};
use crate::i2c::I2c;
use crate::image::Image;
use crate::ledc::Ledc;
use crate::rom::{self, Step, ROM};
use crate::spi::Spi;
use crate::spiflash::{SpiFlash, FLASH_SIZE};
use crate::timg::Group;

const IRAM: u32 = 0x4007_0000;
const IRAM_END: u32 = 0x400a_0000;
const DRAM: u32 = 0x3ffa_e000;
const RTC_FAST: u32 = 0x3ff8_0000;
const RTC_FAST_I: u32 = 0x400c_0000;
const RTC_SLOW: u32 = 0x5000_0000;
const RTC_SIZE: u32 = 0x2000;

/// Interrupt sources (ESP-IDF `soc/interrupts.h`).
/// TG0_T0_LEVEL (then T1, WDT, LACT, and the same for TG1).
const SRC_TG0_T0: usize = 14;
/// TG0_T0_EDGE (then as above).
const SRC_TG0_T0_EDGE: usize = 58;
const SRC_GPIO: usize = 22;
const SRC_FROM_CPU0: usize = 24;
const SRC_SPI2: usize = 30;
const SRC_UART0: usize = 34;
const SRC_LEDC: usize = 43;
const SRC_I2C0: usize = 49;
/// GPIO matrix signals (SCL, SDA) of I2C0 and I2C1.
const I2C_SIG: [[u32; 2]; 2] = [[29, 30], [95, 96]];
/// GPIO matrix output signals (CLK, D, CS0, CS1, CS2) of SPI2 and SPI3.
const SPI_SIG: [[u32; 5]; 2] = [[8, 10, 11, 61, 62], [63, 65, 68, 69, 70]];
/// GPIO matrix output signals of the LEDC channels (high-speed 0–7, then
/// low-speed 0–7).
const LEDC_SIG: std::ops::Range<u32> = 71..87;
/// The MISO (Q) input signal of SPI2 and SPI3, and its IO_MUX pin.
const SPI_MISO: [(u32, usize); 2] = [(9, 12), (64, 19)];
/// The ROM's flash chip description (`g_rom_flashchip`).
pub(crate) const G_ROM_FLASHCHIP: u32 = 0x3ffa_e270;
/// The ROM's CPU ticks per µs of the PRO and APP CPUs
/// (`g_ticks_per_us_pro` / `_app`, in the ROM's data area in DRAM).
/// ESP-IDF's `esp_rom_set_cpu_ticks_per_us` writes both directly, so the
/// ROM functions must read them there.
const G_TICKS_PER_US: [u32; 2] = [0x3ffe_01e0, 0x3ffe_40f0];
/// Number of sources.
pub(crate) const SOURCES: usize = 68;
/// Edge-triggered CPU interrupts (the matrix raises them on a rising
/// source), and the NMI.
const EDGE_INTS: u32 = 1 << 10 | 1 << 22 | 1 << 28 | 1 << 30;
const NMI_INT: u32 = 1 << 14;
/// The CPU's internal interrupts (CCOMPARE0–2 timers 6 / 15 / 16,
/// software 7 / 29, profiling 11): the matrix cannot drive them, so a
/// source mapped to one is disconnected (ESP-IDF parks unused sources on
/// 6, `ETS_INVALID_INUM`).
const INTERNAL_INTS: u32 = 1 << 6 | 1 << 7 | 1 << 11 | 1 << 15 | 1 << 16 | 1 << 29;

/// Everything but the core.
#[derive(Debug, Clone)]
pub(crate) struct System {
    iram: Vec<u8>,
    dram: Vec<u8>,
    rtc_fast: Vec<u8>,
    rtc_slow: Vec<u8>,
    /// The flash chip, behind SPI1.
    spi1: SpiFlash,
    /// Flash MMU tables of the PRO and APP CPUs.
    mmu: [Vec<u32>; 2],
    pub uarts: [Uart; 3],
    gpio: Gpio,
    timg: [Group; 2],
    /// Timer-group edge-interrupt pulses being given (see `service`).
    pulses: [u32; 2],
    i2c: [I2c; 2],
    /// SPI2 and SPI3.
    spi: [Spi; 2],
    ledc: Ledc,
    analog: Analog,
    /// Interrupt matrix of each CPU: source → CPU interrupt (≥ 32: none).
    matrix: [[u32; SOURCES]; 2],
    /// DPORT APPCPU_CTRL_A..C (reset, clock gate, run-stall).
    app_ctrl: [u32; 3],
    /// The APP CPU's boot address (`ets_set_appcpu_boot_addr`).
    pub app_boot: u32,
    /// The CPU now accessing the bus (0 PRO, 1 APP).
    pub active_core: usize,
    from_cpu: [u32; 4],
    per_conf: u32,
    clk_conf: u32,
    other: BTreeMap<u32, u32>,
    /// Internal analog I2C registers (PLL, …): (block << 8 | reg) → value.
    pub regi2c: BTreeMap<u32, u32>,
    /// Level outside each pin (`None`: not connected).
    outside_levels: Vec<Option<bool>>,
    drives: Vec<Drive>,
    levels: u64,
    /// The pins that follow a peripheral's output signal (bit k: GPIOk).
    routed: u64,
    /// A peripheral's output signals changed, and nothing else that the
    /// pins depend on (that is `dirty`).
    signals_changed: bool,
    uart_rx: [bool; 3],
    events: Vec<PinEvent>,
    /// The (clock, data) pins on which a transfer may go as a [`Burst`].
    links: Vec<(usize, usize)>,
    bursts: Vec<Burst>,
    /// Matrix lines last seen by each CPU (for the edge interrupts).
    lines: [u32; 2],
    /// `matrix_lines` of each CPU, computed when first asked for after a
    /// change: the core reads them before every instruction. Everything
    /// that can change a source or the matrix clears it (`irqs_changed`).
    irq_cache: Cell<[Option<u32>; 2]>,
    /// Counts `irqs_changed` calls: a CPU napping in WAITI (see
    /// [`Esp32::run_until`]) may sleep on while it stays the same.
    irq_epoch: Cell<u64>,
    edges: [u32; 2],
    nmi: [bool; 2],
    dirty: bool,
    /// (cycle, time, CPU Hz) at each change of the CPU clock, oldest first.
    epochs: Vec<(u64, f64, f64)>,
    pub now: u64,
    pub next: u64,
    // ROM state.
    /// Per CPU: its unfinished `ets_delay_us` calls ((call key, end
    /// cycle); see `rom::delay`), its `ets_intr_lock` PS.
    pub delays: [Vec<(u64, u64)>; 2],
    pub saved_ps: [u32; 2],
    /// Print each ROM call to stderr (development aid).
    pub trace: bool,
}

fn size_mask(size: u32) -> u32 {
    if size >= 4 {
        u32::MAX
    } else {
        (1 << (8 * size)) - 1
    }
}

fn get(mem: &[u8], o: u32, size: u32) -> Option<u32> {
    let b = mem.get(o as usize..(o + size) as usize)?;
    Some(b.iter().rev().fold(0, |v, &x| v << 8 | u32::from(x)))
}

fn put(mem: &mut [u8], o: u32, size: u32, v: u32) -> Option<()> {
    let b = mem.get_mut(o as usize..(o + size) as usize)?;
    for (k, x) in b.iter_mut().enumerate() {
        *x = (v >> (8 * k)) as u8;
    }
    Some(())
}

/// The MMU table entry of cache address `addr`.
pub(crate) fn mmu_entry(addr: u32) -> Option<usize> {
    let base = match addr {
        0x3f40_0000..=0x3f7f_ffff => 0,
        0x400d_0000..=0x403f_ffff => 64,
        0x4040_0000..=0x407f_ffff => 128,
        0x4080_0000..=0x40bf_ffff => 192,
        _ => return None,
    };
    Some(base + (addr as usize & 0x3f_ffff) / 0x1_0000)
}

/// The MMU table the bootloader leaves for `pages` (all else invalid).
fn mmu_table(pages: &[(u32, u32)]) -> Vec<u32> {
    let mut t = vec![0x100; 384];
    for &(vaddr, flash) in pages {
        if let Some(e) = mmu_entry(vaddr) {
            t[e] = flash >> 16;
        }
    }
    t
}

impl System {
    pub(crate) fn new(image: &Image) -> Result<Self, String> {
        let mut s = Self {
            iram: vec![0; (IRAM_END - IRAM) as usize],
            dram: vec![0; (0x4000_0000 - DRAM) as usize],
            rtc_fast: vec![0; RTC_SIZE as usize],
            rtc_slow: vec![0; RTC_SIZE as usize],
            spi1: SpiFlash::new(&image.flash),
            mmu: [mmu_table(&image.pages), vec![0x100; 384]],
            uarts: [Uart::esp32(), Uart::esp32(), Uart::esp32()],
            gpio: Gpio::new(),
            timg: [Group::new(), Group::new()],
            pulses: [0; 2],
            i2c: [I2c::new(), I2c::new()],
            spi: [Spi::new(), Spi::new()],
            ledc: Ledc::new(80, 1),
            analog: Analog::new(),
            matrix: [[16; SOURCES]; 2],
            // The APP CPU held in reset with its clock gated.
            app_ctrl: [1, 0, 0],
            app_boot: 0,
            active_core: 0,
            from_cpu: [0; 4],
            per_conf: 0,
            // SOC_CLK_SEL = PLL.
            clk_conf: 1 << 27,
            other: BTreeMap::new(),
            regi2c: BTreeMap::new(),
            outside_levels: vec![None; PINS],
            drives: vec![Drive::Float; PINS],
            levels: 0,
            routed: 0,
            signals_changed: false,
            links: Vec::new(),
            bursts: Vec::new(),
            uart_rx: [true; 3],
            events: Vec::new(),
            lines: [0; 2],
            irq_cache: Cell::new([None; 2]),
            irq_epoch: Cell::new(0),
            edges: [0; 2],
            nmi: [false; 2],
            dirty: true,
            epochs: vec![(0, 0.0, 80e6)],
            now: 0,
            next: 0,
            delays: [Vec::new(), Vec::new()],
            saved_ps: [0; 2],
            trace: false,
        };
        // eFuse BLK0: MAC 24:0A:C4:12:34:56 (Espressif OUI), chip
        // ESP32-D0WDQ6 revision 1. Assumed values.
        // ADC Vref 1100 mV (BLK0 word 4 bits 8–12; assumed, see above).
        for (off, v) in [
            (0x04, 0xc412_3456u32),
            (0x08, 0x0000_240a),
            (0x0c, 1 << 15),
            (0x10, 0x10 << 8),
        ] {
            s.other.insert(0x3ff5_a000 + off, v);
        }
        // What the bootloader stores in RTC_CNTL STORE4 / STORE5: crystal
        // MHz and APB Hz >> 12, each in both halves.
        s.other.insert(0x3ff4_80b0, 40 << 16 | 40);
        s.other.insert(0x3ff4_80b4, (80_000_000 >> 12) * 0x1_0001);
        // g_rom_flashchip (esp_rom_spiflash_chip_t), as the bootloader leaves
        // it: JEDEC ID, size, block, sector and page sizes, status mask.
        for (k, v) in [0x00ef_4016, FLASH_SIZE, 0x1_0000, 0x1000, 0x100, 0xffff]
            .into_iter()
            .enumerate()
        {
            s.write(G_ROM_FLASHCHIP + 4 * k as u32, 4, v);
        }
        // 80 MHz, as the bootloader leaves the CPU.
        for a in G_TICKS_PER_US {
            s.write(a, 4, 80);
        }
        for (addr, bytes) in &image.ram {
            for (k, &b) in bytes.iter().enumerate() {
                s.write(addr + k as u32, 1, u32::from(b))
                    .ok_or_else(|| format!("segment at 0x{addr:08x} is outside RAM"))?;
            }
        }
        s.refresh(0);
        s.events.clear();
        s.update_next();
        Ok(s)
    }

    // --- Clocks -------------------------------------------------------

    fn pll(&self) -> bool {
        self.clk_conf >> 27 & 3 == 1
    }

    pub fn cpu_mhz(&self) -> u32 {
        if !self.pll() {
            return 40;
        }
        match self.per_conf & 3 {
            0 => 80,
            1 => 160,
            _ => 240,
        }
    }

    /// RTC_SLOW_CLK (Hz) for ANA_CLK_RTC_SEL `sel`: the 150 kHz RC
    /// oscillator, a 32.768 kHz crystal, or 8.5 MHz / 256. Nominal values.
    fn slow_hz_of(&self, sel: u32) -> f64 {
        [150e3, 32768.0, 8.5e6 / 256.0, 150e3][sel as usize & 3]
    }

    fn slow_hz(&self) -> f64 {
        self.slow_hz_of(self.clk_conf >> 30)
    }

    fn cpu_hz(&self) -> f64 {
        f64::from(self.cpu_mhz()) * 1e6
    }

    /// CPU cycles per APB cycle.
    pub fn cpu_div(&self) -> u64 {
        let apb = if self.pll() { 80 } else { 40 };
        u64::from(self.cpu_mhz() / apb)
    }

    fn time_of(&self, c: u64) -> f64 {
        let &(c0, t0, hz) = self
            .epochs
            .iter()
            .rev()
            .find(|e| e.0 <= c)
            .unwrap_or(&self.epochs[0]);
        t0 + c.saturating_sub(c0) as f64 / hz
    }

    fn cycle_at(&self, t: f64) -> u64 {
        let &(c0, t0, hz) = self
            .epochs
            .iter()
            .rev()
            .find(|e| e.1 <= t)
            .unwrap_or(&self.epochs[0]);
        let dt = (t - t0) * hz;
        c0 + if dt > 0.0 { dt.round() as u64 } else { 0 }
    }

    /// Change a clock register: keep the timers' counts, and run the cycles
    /// from here at the new clock.
    fn set_clock(&mut self, f: impl FnOnce(&mut Self)) {
        let (now, old) = (self.now, self.cpu_div());
        for g in &mut self.timg {
            g.rebase(now, old);
        }
        let before = self.cpu_hz();
        f(self);
        // REF_TICK stays 1 MHz: APB cycles per tick.
        let apb = if self.pll() { 80 } else { 40 };
        let (mhz, d) = (u64::from(self.cpu_mhz()), self.cpu_div());
        for u in &mut self.uarts {
            u.ref_tick = Some(apb);
            u.rescale(now, old, d);
        }
        self.ledc.set_clocks(now, mhz, d);
        if self.cpu_hz() != before {
            let t = self.time_of(now);
            self.epochs.push((now, t, self.cpu_hz()));
        }
    }

    // --- ROM helpers -------------------------------------------------

    /// The ROM's CPU ticks per µs for the CPU now running.
    pub fn ticks_per_us(&mut self) -> u32 {
        self.read(G_TICKS_PER_US[self.active_core], 4).unwrap_or(0)
    }

    /// `ets_update_cpu_frequency`: set it for the CPU now running.
    pub fn set_ticks_per_us(&mut self, v: u32) {
        self.write(G_TICKS_PER_US[self.active_core], 4, v);
    }

    pub fn uart_putc(&mut self, n: usize, b: u8) {
        self.irqs_changed();
        let d = self.cpu_div();
        if self.uarts[n].tx_room() {
            self.uarts[n].write(0, u32::from(b), self.now, d);
            self.dirty = true;
            self.update_next();
        }
    }

    pub fn uart_getc(&mut self, n: usize) -> Option<u8> {
        self.irqs_changed();
        self.uarts[n].pop_rx()
    }

    /// The flash byte at `off`.
    pub fn flash_at(&self, off: u32) -> Option<u8> {
        self.spi1.at(off)
    }

    /// Program one flash byte.
    pub fn flash_program(&mut self, off: u32, b: u8) {
        self.spi1.program(off, b);
    }

    /// Erase `len` bytes of flash from `off`.
    pub fn flash_erase(&mut self, off: u32, len: u32) {
        self.spi1.erase(off, len);
    }

    /// `size` bytes at cache address `addr` (little-endian), all in one MMU
    /// page; `None` if the page is not mapped.
    fn flash_read(&self, addr: u32, size: u32) -> Option<u32> {
        let e = self.mmu[self.active_core][mmu_entry(addr)?];
        if e & 0x100 != 0 {
            return None;
        }
        let o = (e & 0xff) << 16 | addr & 0xffff;
        let byte = |k| u32::from(self.flash_at(o + k).unwrap_or(0xff));
        Some(match size {
            1 => byte(0),
            2 => byte(0) | byte(1) << 8,
            3 => byte(0) | byte(1) << 8 | byte(2) << 16,
            _ => byte(0) | byte(1) << 8 | byte(2) << 16 | byte(3) << 24,
        })
    }

    /// Does an access of `size` bytes at `addr` stay in one MMU page?
    fn in_page(addr: u32, size: u32) -> bool {
        addr & 0xffff <= 0x1_0000 - size
    }

    /// The pins SPI `n`'s clock and data go to, if they are a quiet link and
    /// go nowhere else.
    fn quiet_link(&self, n: usize) -> Option<(usize, usize)> {
        if self.links.is_empty() {
            return None;
        }
        let asked = Cell::new(None);
        let mut pins = [None; 2];
        for k in (0..PINS).filter(|k| self.routed >> k & 1 != 0) {
            asked.set(None);
            let drive = self.gpio.drive(k, |sig| {
                asked.set(Some(sig));
                self.signal(sig)
            });
            let line = asked
                .get()
                .and_then(|sig| SPI_SIG[n][..2].iter().position(|&s| s == sig));
            if let Some(line) = line {
                if pins[line].is_some() || !matches!(drive, Drive::High | Drive::Low) {
                    return None;
                }
                pins[line] = Some(k);
            }
        }
        let link = (pins[0]?, pins[1]?);
        self.links.contains(&link).then_some(link)
    }

    /// The bytes of the DMA descriptor chain (`lldesc_t`) from `first`:
    /// word 0 holds the length (bits 12-23) and the end mark (bit 30), then
    /// come the buffer's address and the next descriptor's. An end mark, a
    /// null pointer or memory outside the DRAM ends it.
    fn dma_chain(&self, first: u32) -> Vec<u8> {
        /// The most one transaction can send (its length has 24 bits).
        const LONGEST: usize = 1 << 21;
        let word = |addr: u32| get(&self.dram, addr.checked_sub(DRAM)?, 4);
        let mut bytes = Vec::new();
        let mut next = Some(first);
        while let Some(at) = next.filter(|_| bytes.len() < LONGEST) {
            let (Some(head), Some(buffer), Some(link)) = (word(at), word(at + 4), word(at + 8))
            else {
                break;
            };
            let length = head >> 12 & 0xfff;
            let start = buffer.wrapping_sub(DRAM) as usize;
            let Some(data) = self.dram.get(start..start.saturating_add(length as usize)) else {
                break;
            };
            bytes.extend_from_slice(data);
            next = Some(link).filter(|&link| link != 0 && length > 0 && head & 1 << 30 == 0);
        }
        bytes
    }

    // --- Pins and interrupts -----------------------------------------

    /// Recompute what the pins drive and their levels; record changes and
    /// raise GPIO interrupts and UART receive edges.
    fn refresh(&mut self, now: u64) {
        self.dirty = false;
        self.routed = 0;
        self.refresh_pins(now, u64::MAX);
    }

    /// [`Self::refresh`] for the pins in `pins`, when nothing changed that
    /// the others depend on.
    fn refresh_pins(&mut self, now: u64, pins: u64) {
        self.irqs_changed();
        self.signals_changed = false;
        let time = self.time_of(now);
        let mut levels = self.levels & !pins;
        for k in (0..PINS).filter(|k| pins >> k & 1 != 0) {
            let asked = Cell::new(false);
            let dac = DAC_PINS.iter().position(|&p| p == k);
            let d = match dac.and_then(|n| self.analog.dac(n)) {
                Some(code) => Drive::Analog(u16::from(code) << 8),
                None => self.gpio.drive(k, |sig| {
                    asked.set(true);
                    self.signal(sig)
                }),
            };
            self.routed |= u64::from(asked.get()) << k;
            if d != self.drives[k] {
                self.drives[k] = d;
                // Driving low pulls a connected line low; how fast it rises
                // after a release is for the outside to say (`set_input`).
                if d == Drive::Low && self.outside_levels[k].is_some() {
                    self.outside_levels[k] = Some(false);
                }
                self.events.push(PinEvent {
                    time,
                    pin: k,
                    drive: d,
                });
            }
            let lvl = match d {
                Drive::High => true,
                Drive::Low => false,
                Drive::PullUp => self.outside_levels[k].unwrap_or(true),
                Drive::PullDown | Drive::Float => self.outside_levels[k].unwrap_or(false),
                Drive::Analog(n) => self.outside_levels[k].unwrap_or(n >= 0x8000),
            };
            levels |= u64::from(lvl) << k;
        }
        let changed = levels ^ self.levels;
        self.levels = levels;
        self.gpio.edges(levels, changed);
        let d = self.cpu_div();
        for n in 0..3 {
            let rx = self.gpio.uart_rx(n, levels);
            if rx != self.uart_rx[n] {
                self.uart_rx[n] = rx;
                self.uarts[n].rx_edge(rx, now, d);
            }
        }
        for n in 0..2 {
            if self.i2c_lines(n).0 {
                self.i2c[n].scl_high(now);
            }
        }
    }

    /// The level of peripheral output signal `sig` of the GPIO matrix
    /// (`None`: not modelled).
    fn signal(&self, sig: u32) -> Option<bool> {
        let find = |table: &[u32]| table.iter().position(|&s| s == sig);
        if let Some(n) = find(&UART_SIG) {
            return Some(self.uarts[n].tx_level);
        }
        if LEDC_SIG.contains(&sig) {
            return Some(self.ledc.signal((sig - LEDC_SIG.start) as usize));
        }
        (0..2).find_map(|n| {
            let (i, p) = (&self.i2c[n], &self.spi[n]);
            let i2c = find(&I2C_SIG[n]).map(|k| [i.scl, i.sda][k]);
            i2c.or_else(|| find(&SPI_SIG[n]).map(|k| [p.sck, p.mosi, p.cs[0], p.cs[1], p.cs[2]][k]))
        })
    }

    /// The MISO level SPI `n` sees.
    fn spi_miso(&self, n: usize) -> bool {
        let (sig, pin) = SPI_MISO[n];
        self.gpio.input_or_pin(sig, pin, self.levels)
    }

    /// The (SCL, SDA) levels I2C `n` sees: high when not routed to a pin.
    fn i2c_lines(&self, n: usize) -> (bool, bool) {
        let line = |sig| self.gpio.input(sig, self.levels).unwrap_or(true);
        (line(I2C_SIG[n][0]), line(I2C_SIG[n][1]))
    }

    /// A source or the matrix may have changed: forget the cached lines.
    fn irqs_changed(&self) {
        self.irq_cache.set([None; 2]);
        self.irq_epoch.set(self.irq_epoch.get() + 1);
    }

    /// `matrix_lines(core)`, cached.
    fn cached_lines(&self, core: usize) -> u32 {
        let mut c = self.irq_cache.get();
        let lines = *c[core].get_or_insert_with(|| self.matrix_lines(core));
        self.irq_cache.set(c);
        debug_assert_eq!(lines, self.matrix_lines(core), "stale interrupt lines");
        lines
    }

    /// Interrupt lines of the CPU interrupts the matrix drives for `core`.
    fn matrix_lines(&self, core: usize) -> u32 {
        let map = &self.matrix[core];
        let mut lines = 0;
        let mut src = |s: usize, on: bool| {
            if on && map[s] < 32 {
                lines |= 1 << map[s] & !INTERNAL_INTS;
            }
        };
        for (g, t) in self.timg.iter().enumerate() {
            for k in 0..4 {
                src(SRC_TG0_T0 + 4 * g + k, t.levels() >> k & 1 != 0);
                src(SRC_TG0_T0_EDGE + 4 * g + k, self.pulses[g] >> k & 1 != 0);
            }
        }
        src(SRC_GPIO, self.gpio.irq(core));
        for (k, v) in self.from_cpu.iter().enumerate() {
            src(SRC_FROM_CPU0 + k, v & 1 != 0);
        }
        for (n, u) in self.uarts.iter().enumerate() {
            src(SRC_UART0 + n, u.irq());
        }
        for (n, i) in self.i2c.iter().enumerate() {
            src(SRC_I2C0 + n, i.irq());
        }
        for (n, p) in self.spi.iter().enumerate() {
            src(SRC_SPI2 + n, p.irq());
        }
        src(SRC_LEDC, self.ledc.irq());
        lines
    }

    /// Latch rising edges of the edge-triggered interrupts and the NMI.
    fn update_irqs(&mut self) {
        for core in 0..2 {
            let lines = self.matrix_lines(core);
            let rising = lines & !self.lines[core];
            self.lines[core] = lines;
            self.edges[core] |= rising & EDGE_INTS;
            if rising & NMI_INT != 0 {
                self.nmi[core] = true;
            }
        }
        self.irq_cache.set(self.lines.map(Some));
    }

    /// Is the APP CPU out of reset, clocked and not stalled?
    pub fn app_released(&self) -> bool {
        self.app_ctrl[0] & 1 == 0 && self.app_ctrl[1] & 1 != 0 && self.app_ctrl[2] & 1 == 0
    }

    // --- Events -------------------------------------------------------

    fn update_next(&mut self) {
        let d = self.cpu_div();
        self.next = self
            .uarts
            .iter()
            .map(Uart::next_event)
            .chain(self.timg.iter().map(|g| g.next_event(d)))
            .chain(self.i2c.iter().map(I2c::next_event))
            .chain(self.spi.iter().map(Spi::next_event))
            .chain([self.ledc.next_event()])
            .chain(self.analog.sample_due())
            .min()
            .unwrap_or(u64::MAX);
    }

    /// Handle everything due at `now`.
    fn service(&mut self, now: u64) {
        self.irqs_changed();
        let d = self.cpu_div();
        for (g, p) in self.timg.iter_mut().zip(&mut self.pulses) {
            g.service(now, d);
            *p = g.take_pulses();
        }
        for n in 0..3 {
            if self.uarts[n].service(now, d, self.uart_rx[n]) {
                self.dirty = true;
            }
        }
        for n in 0..2 {
            let (scl, sda) = self.i2c_lines(n);
            self.dirty |= self.i2c[n].service(now, d, scl, sda);
            let miso = self.spi_miso(n);
            self.signals_changed |= self.spi[n].service(now, miso);
        }
        self.dirty |= self.ledc.service(now);
        self.analog.sample(now);
        if self.dirty {
            self.refresh(now);
        } else if self.signals_changed {
            self.refresh_pins(now, self.routed);
        }
        self.update_irqs();
        if self.pulses != [0; 2] {
            // An edge source pulses: rising now, low again at once.
            self.pulses = [0; 2];
            self.update_irqs();
        }
        self.update_next();
    }

    // --- Peripherals -------------------------------------------------

    fn uart_at(addr: u32) -> Option<(usize, u32)> {
        let off = addr & 0xff;
        match addr & !0xff {
            0x3ff4_0000 => Some((0, off)),
            0x3ff5_0000 => Some((1, off)),
            0x3ff6_e000 => Some((2, off)),
            _ => None,
        }
    }

    fn read_periph(&mut self, addr: u32) -> u32 {
        // Reads may pop a FIFO or clear a flag.
        self.irqs_changed();
        let (now, d) = (self.now, self.cpu_div());
        if let Some((n, off)) = Self::uart_at(addr) {
            return self.uarts[n].read(off, now, d);
        }
        match addr {
            0x3ff0_003c => self.per_conf,
            0x3ff0_00dc..=0x3ff0_00e8 => self.from_cpu[(addr as usize - 0x3ff0_00dc) / 4],
            0x3ff0_002c..=0x3ff0_0034 => self.app_ctrl[(addr as usize - 0x3ff0_002c) / 4],
            // PRO / APP DCACHE_DBUG0: the cache state machine is idle (1).
            0x3ff0_03f0 | 0x3ff0_0418 => 1 << 7,
            0x3ff0_0104..=0x3ff0_0213 => self.matrix[0][(addr as usize - 0x3ff0_0104) / 4],
            0x3ff0_0218..=0x3ff0_0327 => self.matrix[1][(addr as usize - 0x3ff0_0218) / 4],
            0x3ff1_0000..=0x3ff1_05ff => self.mmu[0][(addr as usize - 0x3ff1_0000) / 4],
            0x3ff1_2000..=0x3ff1_25ff => self.mmu[1][(addr as usize - 0x3ff1_2000) / 4],
            0x3ff4_2000..=0x3ff4_20ff => self.spi1.read(addr & 0xff),
            // SPI0 (the cache's port): commands finish at once.
            0x3ff4_3000 => 0,
            0x3ff4_4000..=0x3ff4_4fff => self.gpio.read(addr & 0xfff, self.levels),
            0x3ff4_8070 => self.clk_conf,
            // RTC_CNTL TIME_UPDATE: the latched time is always valid.
            0x3ff4_800c => 1 << 30,
            0x3ff5_f068 | 0x3ff6_0068 => self.other.get(&addr).copied().unwrap_or(0) | 1 << 15,
            0x3ff5_f06c | 0x3ff6_006c => self.other.get(&addr).copied().unwrap_or(0),
            0x3ff4_9000..=0x3ff4_90ff => self.gpio.read_mux(addr & 0xff),
            0x3ff5_3000..=0x3ff5_30ff => self.i2c[0].read(addr & 0xff),
            0x3ff6_7000..=0x3ff6_70ff => self.i2c[1].read(addr & 0xff),
            0x3ff6_4000..=0x3ff6_5fff => self.spi[(addr >> 12 & 1) as usize].read(addr & 0xfff),
            0x3ff5_9000..=0x3ff5_91ff => self.ledc.read(addr & 0x1ff, now),
            a if analog::SENS.contains(&a) => self.analog.read(a & 0xff, now),
            0x3ff4_8484..=0x3ff4_84b0 => self.gpio.read_rtc(addr & 0xff),
            0x3ff5_f000..=0x3ff5_f0ff => self.timg[0].read(addr & 0xff),
            0x3ff6_0000..=0x3ff6_00ff => self.timg[1].read(addr & 0xff),
            _ => self.other.get(&addr).copied().unwrap_or(0),
        }
    }

    fn write_periph(&mut self, addr: u32, v: u32) {
        self.irqs_changed();
        let (now, d) = (self.now, self.cpu_div());
        if let Some((n, off)) = Self::uart_at(addr) {
            self.dirty |= self.uarts[n].write(off, v, now, d);
        } else {
            match addr {
                0x3ff0_003c => self.set_clock(|s| s.per_conf = v),
                0x3ff0_00dc..=0x3ff0_00e8 => {
                    self.from_cpu[(addr as usize - 0x3ff0_00dc) / 4] = v;
                }
                0x3ff0_002c..=0x3ff0_0034 => {
                    self.app_ctrl[(addr as usize - 0x3ff0_002c) / 4] = v;
                }
                0x3ff0_0104..=0x3ff0_0213 => {
                    self.matrix[0][(addr as usize - 0x3ff0_0104) / 4] = v & 31;
                }
                0x3ff0_0218..=0x3ff0_0327 => {
                    self.matrix[1][(addr as usize - 0x3ff0_0218) / 4] = v & 31;
                }
                0x3ff1_0000..=0x3ff1_05ff => {
                    self.mmu[0][(addr as usize - 0x3ff1_0000) / 4] = v & 0x1ff
                }
                0x3ff1_2000..=0x3ff1_25ff => {
                    self.mmu[1][(addr as usize - 0x3ff1_2000) / 4] = v & 0x1ff
                }
                0x3ff4_2000..=0x3ff4_20ff => self.spi1.write(addr & 0xff, v),
                0x3ff4_4000..=0x3ff4_4fff => {
                    self.gpio.write(addr & 0xfff, v);
                    self.dirty = true;
                }
                0x3ff4_8070 => self.set_clock(|s| s.clk_conf = v),
                0x3ff4_800c if v & 1 << 31 != 0 => {
                    // Latch the RTC time (slow clock cycles, 48 bits).
                    let t = (self.time_of(now) * self.slow_hz()) as u64;
                    self.other.insert(0x3ff4_8010, t as u32);
                    self.other.insert(0x3ff4_8014, (t >> 32) as u32 & 0xffff);
                }
                0x3ff5_f068 | 0x3ff6_0068 => {
                    // RTC slow clock calibration: XTAL cycles in MAX cycles of
                    // the selected clock, ready at once.
                    self.other.insert(addr, v);
                    if v & 1 << 31 != 0 {
                        let hz = match v >> 13 & 3 {
                            0 => self.slow_hz_of(0),
                            1 => 8.5e6 / 256.0,
                            _ => 32768.0,
                        };
                        let n = f64::from(v >> 16 & 0x7fff) * 40e6 / hz;
                        self.other.insert(addr + 4, (n as u32) << 7);
                    }
                }
                0x3ff4_9000..=0x3ff4_90ff => {
                    self.gpio.write_mux(addr & 0xff, v);
                    self.dirty = true;
                }
                // DPORT PERIP_RST_EN: I2C0 / I2C1 (bits 7 / 18), SPI2 /
                // SPI3 (bits 6 / 16), LEDC (bit 11).
                0x3ff0_00c4 => {
                    if v & 1 << 11 != 0 {
                        self.ledc = Ledc::new(u64::from(self.cpu_mhz()), d);
                    }
                    for n in 0..2 {
                        if v & 1 << [7, 18][n] != 0 {
                            self.i2c[n] = I2c::new();
                        }
                        if v & 1 << [6, 16][n] != 0 {
                            self.spi[n] = Spi::new();
                        }
                    }
                    self.dirty = true;
                    self.other.insert(addr, v);
                }
                0x3ff5_3000..=0x3ff5_30ff => {
                    self.dirty |= self.i2c[0].write(addr & 0xff, v, now, d);
                }
                0x3ff6_7000..=0x3ff6_70ff => {
                    self.dirty |= self.i2c[1].write(addr & 0xff, v, now, d);
                }
                0x3ff6_4000..=0x3ff6_5fff => {
                    let n = (addr >> 12 & 1) as usize;
                    if let Some(first) = Spi::starts_dma(addr & 0xfff, v) {
                        let bytes = self.dma_chain(first);
                        self.spi[n].load_dma(bytes);
                    }
                    let link = self.quiet_link(n);
                    self.spi[n].quiet = link.is_some();
                    self.dirty |= self.spi[n].write(addr & 0xfff, v, now, d);
                    if let (Some(b), Some(pins)) = (self.spi[n].burst.take(), link) {
                        let first = self.time_of(b.first);
                        self.bursts.push(Burst {
                            at: self.time_of(b.at),
                            first,
                            period: self.time_of(b.first + b.period) - first,
                            bits: b.bits,
                            count: b.count,
                            pins,
                        });
                    }
                }
                0x3ff5_9000..=0x3ff5_91ff => {
                    self.dirty |= self.ledc.write(addr & 0x1ff, v, now);
                }
                a if analog::SENS.contains(&a) => {
                    let mhz = u64::from(self.cpu_mhz());
                    self.dirty |= self.analog.write(a & 0xff, v, now, mhz);
                }
                0x3ff4_8484..=0x3ff4_84b0 => {
                    if let Some(n) = analog::PAD_DAC.iter().position(|&a| a == addr) {
                        self.analog.write_pad_dac(n, v);
                    }
                    self.gpio.write_rtc(addr & 0xff, v);
                    self.dirty = true;
                }
                0x3ff5_f000..=0x3ff5_f0ff => self.timg[0].write(addr & 0xff, v, now, d),
                0x3ff6_0000..=0x3ff6_00ff => self.timg[1].write(addr & 0xff, v, now, d),
                _ => {
                    self.other.insert(addr, v);
                }
            }
        }
        if self.dirty {
            self.refresh(now);
        }
        self.update_irqs();
        self.update_next();
    }

    fn periph(addr: u32) -> Option<u32> {
        match addr {
            0x3ff0_0000..=0x3ff7_ffff => Some(addr),
            // The UARTs' AHB window (FIFO access).
            0x6000_0000..=0x6003_ffff => Some(addr - 0x6000_0000 + 0x3ff4_0000),
            _ => None,
        }
    }
}

impl Bus for System {
    fn read(&mut self, addr: u32, size: u32) -> Option<u32> {
        match addr {
            IRAM..IRAM_END => get(&self.iram, addr - IRAM, size),
            DRAM..=0x3fff_ffff => get(&self.dram, addr - DRAM, size),
            RTC_FAST..0x3ff8_2000 => get(&self.rtc_fast, addr - RTC_FAST, size),
            RTC_FAST_I..0x400c_2000 => get(&self.rtc_fast, addr - RTC_FAST_I, size),
            RTC_SLOW..0x5000_2000 => get(&self.rtc_slow, addr - RTC_SLOW, size),
            a if mmu_entry(a).is_some() => {
                if Self::in_page(a, size) {
                    self.flash_read(a, size)
                } else {
                    (0..size)
                        .rev()
                        .try_fold(0, |v, k| Some(v << 8 | self.flash_read(addr + k, 1)?))
                }
            }
            // ROM data and code (literal pools): not present.
            0x3ff9_0000..=0x3ff9_ffff | 0x4000_0000..=0x4006_ffff => Some(0),
            a => {
                let p = System::periph(a)?;
                let w = self.read_periph(p & !3);
                Some(w >> (8 * (p & 3)) & size_mask(size))
            }
        }
    }

    fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()> {
        match addr {
            IRAM..IRAM_END => put(&mut self.iram, addr - IRAM, size, value),
            DRAM..=0x3fff_ffff => put(&mut self.dram, addr - DRAM, size, value),
            RTC_FAST..0x3ff8_2000 => put(&mut self.rtc_fast, addr - RTC_FAST, size, value),
            RTC_FAST_I..0x400c_2000 => put(&mut self.rtc_fast, addr - RTC_FAST_I, size, value),
            RTC_SLOW..0x5000_2000 => put(&mut self.rtc_slow, addr - RTC_SLOW, size, value),
            a => {
                let p = System::periph(a)?;
                self.write_periph(p & !3, value << (8 * (p & 3)));
                Some(())
            }
        }
    }

    fn fetch(&mut self, addr: u32) -> Option<u8> {
        match addr {
            IRAM..IRAM_END => self.iram.get((addr - IRAM) as usize).copied(),
            RTC_FAST_I..0x400c_2000 => self.rtc_fast.get((addr - RTC_FAST_I) as usize).copied(),
            a if a >= 0x400d_0000 && mmu_entry(a).is_some() => {
                self.flash_read(a, 1).map(|b| b as u8)
            }
            // ROM code is run natively; the core never decodes it.
            _ => None,
        }
    }

    fn fetch_insn(&mut self, addr: u32) -> (u32, u32) {
        let mem = match addr {
            IRAM..IRAM_END => &self.iram[(addr - IRAM) as usize..],
            RTC_FAST_I..0x400c_2000 => &self.rtc_fast[(addr - RTC_FAST_I) as usize..],
            // Flash: one MMU lookup unless the instruction crosses a page.
            a if a >= 0x400d_0000 && Self::in_page(a, 3) => {
                return self.flash_read(a, 3).map_or((0, 0), |v| (v, 3));
            }
            _ => {
                let mut v = 0;
                for k in 0..3 {
                    match self.fetch(addr.wrapping_add(k)) {
                        Some(b) => v |= u32::from(b) << (8 * k),
                        None => return (v, k),
                    }
                }
                return (v, 3);
            }
        };
        match *mem {
            [b0, b1, b2, ..] => (u32::from_le_bytes([b0, b1, b2, 0]), 3),
            // At the end of the memory.
            _ => (
                mem.iter().rev().fold(0, |v, &x| v << 8 | u32::from(x)),
                mem.len() as u32,
            ),
        }
    }

    fn irq_lines(&self) -> u32 {
        self.cached_lines(self.active_core) & !(EDGE_INTS | NMI_INT)
    }

    fn take_edges(&mut self) -> u32 {
        std::mem::take(&mut self.edges[self.active_core])
    }
}

/// An SPI transfer told as a whole instead of edge by edge (see
/// [`Esp32::set_links`]). Times in seconds.
#[derive(Debug, Clone)]
pub struct Burst {
    /// When the program started it.
    pub at: f64,
    /// The first rising clock edge and the clock period.
    pub first: f64,
    /// See `first`.
    pub period: f64,
    /// The bits, from the top bit of the first byte on, and how many.
    pub bits: std::sync::Arc<[u8]>,
    /// See `bits`.
    pub count: u32,
    /// The clock and the data pin.
    pub pins: (usize, usize),
}

/// An ESP32 with its program.
#[derive(Debug, Clone)]
pub struct Esp32 {
    /// The PRO and APP CPUs.
    cpus: [Cpu; 2],
    /// Has the APP CPU been started?
    app_on: bool,
    sys: System,
    fault: Option<String>,
    /// The last (core, PC) pairs run, when recording (development aid).
    history: Option<std::collections::VecDeque<(usize, u32)>>,
    /// A CPU sleeping in WAITI ahead of the other (see `run_until`).
    nap: Option<Nap>,
    /// Stop before every ADC sample so the host can supply the voltage.
    pub stop_on_sample: bool,
    sample_stop: bool,
    sample_allowed: bool,
}

/// A CPU in WAITI whose last check found no interrupt to take, moved ahead
/// to `wake` while the other CPU runs (see `Esp32::run_until`).
#[derive(Debug, Clone, Copy)]
struct Nap {
    core: usize,
    /// Its cycle when it fell asleep.
    from: u64,
    /// Its cycle had it gone on stepping: where its next step is due.
    due_cycle: u64,
    /// The next event, the end of the run or its own CCOMPARE match,
    /// whichever comes first: where it may find something without the
    /// other CPU's doing.
    wake: u64,
    /// `irq_epoch` when it fell asleep.
    epoch: u64,
}

/// The ROM's stacks of the PRO and APP CPUs. The PRO one is IDF's
/// SOC_ROM_STACK_START; the APP one is assumed.
const ROM_STACK: [u32; 2] = [0x3ffe_3f20, 0x3ffe_7f20];

/// Call `entry` the way the ROM calls an application entry point: with
/// CALLX8 from a frame on `stack`, whose own caller's stack pointer sits in
/// its base save area so that window overflows can spill it.
fn rom_call(cpu: &mut Cpu, sys: &mut System, stack: u32) {
    let sp = stack - 32;
    sys.write(sp - 12, 4, stack);
    cpu.set_reg(1, sp);
    cpu.set_reg(8, 2 << 30);
    // UM, WOE, CALLINC 2, interrupts masked.
    cpu.set_ps(0x20 | 1 << 18 | 2 << 16);
}

impl Esp32 {
    /// Take the flash contents of `other` (what its program wrote), keeping
    /// everything else: for a reset, which keeps the flash. RAM stays as
    /// loaded from the original image (the boot ROM's reload of changed
    /// code from flash is not modelled).
    pub fn keep_flash_of(&mut self, other: &Self) {
        self.sys.spi1.keep_contents_of(&other.sys.spi1);
    }

    /// The chip running `image`, entered as the second-stage bootloader
    /// would: CPU at 80 MHz, VECBASE at the ROM, the APP CPU held in reset.
    pub fn new(image: &Image) -> Result<Self, String> {
        let mut sys = System::new(image)?;
        let mut pro = Cpu::with_config(&ESP32, image.entry, 0x4000_0000);
        rom_call(&mut pro, &mut sys, ROM_STACK[0]);
        Ok(Self {
            cpus: [pro, Cpu::with_config(&ESP32_APP, 0, 0x4000_0000)],
            app_on: false,
            sys,
            fault: None,
            history: None,
            nap: None,
            stop_on_sample: false,
            sample_stop: false,
            sample_allowed: false,
        })
    }

    /// The PRO CPU.
    fn cpu(&self) -> &Cpu {
        &self.cpus[0]
    }

    /// Program counter (for diagnostics).
    pub fn pc(&self) -> u32 {
        self.cpu().pc()
    }

    /// Program counters of the PRO and APP CPUs (for diagnostics).
    pub fn pcs(&self) -> [u32; 2] {
        [self.cpus[0].pc(), self.cpus[1].pc()]
    }

    /// Keep the last `n` (core, PC) pairs run (for diagnostics). Every
    /// check of a CPU waiting in WAITI is recorded: it does not nap then
    /// (see [`Esp32::run_until`]).
    pub fn record(&mut self, n: usize) {
        self.history = Some(std::collections::VecDeque::with_capacity(n));
    }

    /// The (core, PC) pairs recorded, oldest first.
    pub fn history(&self) -> Vec<(usize, u32)> {
        self.history.iter().flatten().copied().collect()
    }

    /// The word at `addr` (for diagnostics).
    pub fn peek(&mut self, addr: u32) -> Option<u32> {
        self.sys.read(addr, 4)
    }

    /// Register `n` (a0–a15) of CPU `core` (for diagnostics).
    pub fn reg(&self, core: usize, n: usize) -> u32 {
        self.cpus[core].reg(n)
    }

    /// Print each ROM call to stderr.
    pub fn trace_rom(&mut self, on: bool) {
        self.sys.trace = on;
    }

    /// Pin names, in pin index order (GPIOn is pin n).
    pub fn pin_names() -> Vec<String> {
        (0..PINS).map(|k| format!("GPIO{k}")).collect()
    }

    /// Simulated time (s).
    pub fn time(&self) -> f64 {
        self.sys.time_of(self.cpu().cycles)
    }

    /// CPU clock (Hz).
    pub fn cpu_hz(&self) -> f64 {
        self.sys.cpu_hz()
    }

    /// What each pin drives.
    pub fn drives(&self) -> &[Drive] {
        &self.sys.drives
    }

    /// Transfers on these (clock, data) pins started from now on stay off the
    /// pins and are told as [`Burst`]s.
    pub fn set_links(&mut self, links: &[(usize, usize)]) {
        self.sys.links = links.to_vec();
    }

    /// Bursts started since the last call.
    pub fn take_bursts(&mut self) -> Vec<Burst> {
        std::mem::take(&mut self.sys.bursts)
    }

    /// Pin changes since the last call.
    pub fn take_events(&mut self) -> Vec<PinEvent> {
        std::mem::take(&mut self.sys.events)
    }

    /// The level outside pin `k` (`None`: not connected). A connected pin
    /// that drives low reads low from then on, after a release too, until
    /// this gives the line's new level (an open-drain line rises at the
    /// pace of its pull-up).
    pub fn set_input(&mut self, k: usize, level: Option<bool>) {
        if k < PINS && self.sys.outside_levels[k] != level {
            self.sys.outside_levels[k] = level;
            let now = self.cpu().cycles;
            self.sys.now = now;
            self.sys.refresh(now);
            self.sys.update_irqs();
            self.sys.update_next();
        }
    }

    /// Voltage on pin `k`, for the ADCs.
    pub fn set_analog(&mut self, k: usize, v: f64) {
        if let Some(x) = self.sys.analog.volts.get_mut(k) {
            *x = v;
        }
    }

    /// Whether the run stopped at an ADC sample (and clear it): the next
    /// run takes the sample with the voltage then set.
    pub fn take_sample_stop(&mut self) -> bool {
        let s = std::mem::take(&mut self.sample_stop);
        self.sample_allowed |= s;
        s
    }

    /// Why the program stopped, if it did.
    pub fn halted(&self) -> Option<String> {
        if let Some(f) = &self.fault {
            return Some(f.clone());
        }
        let (k, h) = (0..2).find_map(|k| Some((k, self.cpus[k].halted()?)))?;
        let core = ["", "APP CPU: "][k];
        Some(match h {
            Halt::Stuck { pc, reason } => format!("{core}{reason} (PC 0x{pc:08x})"),
            Halt::Breakpoint(pc) => {
                let (cause, epc, vaddr) = self.cpus[k].exception_state();
                format!(
                    "{core}breakpoint at 0x{pc:08x} (last exception: cause {cause} at 0x{epc:08x}, EXCVADDR 0x{vaddr:08x})"
                )
            }
        })
    }

    /// Bytes sent by the UARTs: (time, byte), in time order.
    pub fn serial_log(&self) -> Vec<(f64, u8)> {
        let mut v: Vec<(f64, u8)> = self
            .sys
            .uarts
            .iter()
            .flat_map(|u| u.log.iter().map(|&(c, b)| (self.sys.time_of(c), b)))
            .collect();
        v.sort_by(|a, b| a.0.total_cmp(&b.0));
        v
    }

    /// Forget serial bytes sent before `t`.
    pub fn forget_serial(&mut self, t: f64) {
        let c = self.sys.cycle_at(t);
        for u in &mut self.sys.uarts {
            u.log.retain(|e| e.0 >= c);
        }
    }

    /// Console bytes for UART0's receiver.
    pub fn send_serial(&mut self, bytes: &[u8]) {
        if !bytes.is_empty() {
            let d = self.sys.cpu_div();
            self.sys.uarts[0].send(bytes, self.cpu().cycles, d);
            self.sys.irqs_changed();
            self.sys.update_next();
        }
    }

    /// Run until time `t` (s), an ADC sample (with `stop_on_sample`) or a
    /// halt. The two CPUs take turns, the one behind going next (the PRO
    /// CPU at equal cycles), so that neither runs more than an instruction
    /// ahead of a running other.
    ///
    /// A CPU waiting in WAITI checks for an interrupt at each turn, sleeping
    /// just past the running other CPU, which may wake it. Once such a check
    /// finds nothing, the CPU naps instead (`Nap`): it moves ahead to the
    /// next point where it may find something by itself, and the other CPU
    /// runs alone while `Nap::due_cycle` follows where the checks would be. They
    /// find nothing as long as no interrupt line, edge or event changes
    /// (`irq_epoch`); once one does, the nap ends at `due_cycle`, where the next
    /// check sees it. So the run is cycle for cycle the same as with every
    /// check made. While recording (`record`) the CPUs do not nap.
    pub fn run_until(&mut self, t: f64) {
        self.run(t);
        self.end_nap();
    }

    fn run(&mut self, t: f64) {
        // The cycle of `t` and the clock epochs it was found with: it only
        // changes with the clock.
        let mut end = (0, 0);
        while self.fault.is_none() {
            if !self.app_on && self.sys.app_released() && self.sys.app_boot != 0 {
                self.start_app();
            }
            if self.cpus.iter().any(|c| c.halted().is_some()) {
                return;
            }
            self.nap_on();
            let k = usize::from(self.app_on && self.cpus[1].cycles < self.cpus[0].cycles);
            let now = self.cpus[k].cycles;
            if end.0 != self.sys.epochs.len() {
                end = (self.sys.epochs.len(), self.sys.cycle_at(t));
            }
            let until = end.1;
            // The last instruction may end past `until`; what is due by then still happens.
            let due = now.min(until);
            if now >= until && self.sys.next > due {
                return;
            }
            if self.sys.analog.sample_due().is_some_and(|at| at <= due)
                && self.stop_on_sample
                && !self.sample_allowed
            {
                self.sample_stop = true;
                return;
            }
            self.sys.now = now;
            self.sys.active_core = k;
            if self.sys.next <= due {
                // Each event happens at its own cycle, even when the last
                // instruction ran past it.
                let at = self.sys.next;
                self.sys.now = at;
                self.sys.service(at);
                self.sample_allowed = false;
                continue;
            }
            self.step_core(k, until);
        }
    }

    /// Make the checks a napping CPU would have made by now (each finds
    /// nothing and sleeps on, as `step_core` would), or end the nap.
    fn nap_on(&mut self) {
        let Some(mut nap) = self.nap else {
            return;
        };
        if self.sys.irq_epoch.get() == nap.epoch {
            let other = &self.cpus[1 - nap.core];
            let c = other.cycles;
            if c > nap.due_cycle || c == nap.due_cycle && nap.core == 0 {
                self.sys.now = nap.due_cycle;
                self.sys.active_core = nap.core;
                nap.due_cycle = if other.waiting() {
                    nap.wake
                } else {
                    nap.wake.min(c + 1)
                };
            }
            if nap.due_cycle < nap.wake {
                self.nap = Some(nap);
                return;
            }
        }
        self.nap = None;
        self.wake_at(nap);
    }

    /// End a nap where the checks have got to.
    fn end_nap(&mut self) {
        if let Some(nap) = self.nap.take() {
            self.wake_at(nap);
        }
    }

    /// Put a napping CPU at `nap.at`, counting the cycles from where it
    /// fell asleep as its sleeps would have (latching a CCOMPARE match at
    /// `wake`).
    fn wake_at(&mut self, nap: Nap) {
        let cpu = &mut self.cpus[nap.core];
        cpu.cycles = nap.from;
        cpu.stall(nap.due_cycle - nap.from);
    }

    /// How far CPU `k` may sleep in WAITI: to the next event, or just past
    /// a running other CPU, which may wake it.
    fn sleep_bound(&self, k: usize, until: u64) -> u64 {
        let other = &self.cpus[1 - k];
        let bound = self.sys.next.min(until);
        if self.app_on && !other.waiting() {
            bound.min(other.cycles + 1)
        } else {
            bound
        }
    }

    /// Run one step of CPU `k`: an instruction, a ROM function, taking an
    /// interrupt or a sleep in WAITI.
    fn step_core(&mut self, k: usize, until: u64) {
        debug_assert!(
            self.nap.map_or(true, |n| n.core != k),
            "stepped while napping"
        );
        if std::mem::take(&mut self.sys.nmi[k]) {
            self.cpus[k].nmi();
        }
        let bound = self.sleep_bound(k, until);
        let cpu = &mut self.cpus[k];
        if let Some(h) = &mut self.history {
            if h.len() == h.capacity() {
                h.pop_front();
            }
            h.push_back((k, cpu.pc()));
        }
        if ROM.contains(&cpu.pc()) {
            let step = rom::call(cpu, &mut self.sys, bound);
            // Pins the call changed (a byte started on TX) change now, before the time it takes.
            if self.sys.dirty {
                self.sys.refresh(self.sys.now);
            }
            match step {
                Ok(Step::Return(c)) => cpu.stall(c),
                Ok(Step::Stay(n)) => {
                    if !cpu.poll_interrupt(&mut self.sys) {
                        cpu.stall(n);
                    }
                }
                Ok(Step::Trap) => {}
                Err(e) => self.fault = Some(format!("{}{e}", ["", "APP CPU: "][k])),
            }
        } else if cpu.waiting() && self.history.is_none() {
            let timer = cpu.cycles + cpu.cycles_to_timer();
            cpu.step(&mut self.sys, bound);
            // Still waiting: it found nothing. Nap if the other CPU runs
            // (the sleep ended just past it) and the timer has not matched.
            let wake = self.sys.next.min(until).min(timer);
            if cpu.waiting() && cpu.cycles < wake {
                self.nap = Some(Nap {
                    core: k,
                    from: cpu.cycles,
                    due_cycle: cpu.cycles,
                    wake,
                    epoch: self.sys.irq_epoch.get(),
                });
                cpu.cycles = wake;
            }
        } else {
            cpu.step(&mut self.sys, bound);
        }
    }

    /// Start the APP CPU at its boot address, as the ROM does once the
    /// PRO CPU releases it, at the PRO CPU's time.
    fn start_app(&mut self) {
        let mut app = Cpu::with_config(&ESP32_APP, self.sys.app_boot, 0x4000_0000);
        rom_call(&mut app, &mut self.sys, ROM_STACK[1]);
        app.stall(self.cpus[0].cycles);
        self.cpus[1] = app;
        self.app_on = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A reset copy (the power-on state) takes the flash writes of the
    /// running chip and nothing else.
    #[test]
    fn keep_flash_of_takes_only_the_flash() {
        let image = Image {
            ram: Vec::new(),
            flash: Vec::new(),
            pages: Vec::new(),
            entry: 0x4008_0000,
        };
        let pristine = Esp32::new(&image).unwrap();
        let mut run = pristine.clone();
        run.sys.flash_erase(0x10_0000, 0x1000);
        run.sys.flash_program(0x10_0000, 0x5a);
        run.sys.dram[0] = 0x77;
        let mut reset = pristine.clone();
        reset.keep_flash_of(&run);
        assert_eq!(reset.sys.flash_at(0x10_0000), Some(0x5a));
        assert_eq!(reset.sys.dram[0], pristine.sys.dram[0]);
        assert_eq!(pristine.sys.flash_at(0x10_0000), Some(0xff));
    }

    /// SPI DMA gathers the bytes of a descriptor chain up to its end mark.
    #[test]
    fn dma_follows_the_descriptor_chain() {
        let mut s = system();
        let (first, second, data) = (DRAM + 0x100, DRAM + 0x200, DRAM + 0x300);
        for k in 0..5 {
            s.write(data + k, 1, k + 1);
        }
        let end = 1 << 30;
        for (at, head, buffer, next) in [
            (first, 3 << 12, data, second),
            (second, 2 << 12 | end, data + 3, first),
        ] {
            s.write(at, 4, head);
            s.write(at + 4, 4, buffer);
            s.write(at + 8, 4, next);
        }
        assert_eq!(s.dma_chain(first), [1, 2, 3, 4, 5]);
        // A buffer outside the DRAM ends it.
        s.write(second + 4, 4, 0x3ff0_0000);
        assert_eq!(s.dma_chain(first), [1, 2, 3]);
    }

    fn system() -> System {
        let image = Image {
            ram: Vec::new(),
            flash: Vec::new(),
            pages: Vec::new(),
            entry: 0x4008_0000,
        };
        System::new(&image).unwrap()
    }

    /// PRO CPU interrupt matrix entry of `src`.
    const fn map(src: u32) -> u32 {
        0x3ff0_0104 + 4 * src
    }

    #[test]
    fn sources_mapped_to_internal_interrupts_are_disconnected() {
        let mut s = system();
        // FROM_CPU0 raised, on CPU interrupt 6 (CCOMPARE0, where ESP-IDF
        // parks unused sources), then on 5.
        s.write(0x3ff0_00dc, 4, 1);
        s.write(map(SRC_FROM_CPU0 as u32), 4, 6);
        assert_eq!(s.irq_lines(), 0);
        s.write(map(SRC_FROM_CPU0 as u32), 4, 5);
        assert_eq!(s.irq_lines(), 1 << 5);
    }

    #[test]
    fn the_lact_alarm_reaches_its_source() {
        let mut s = system();
        // TG0 LACT: divider 40, alarm at 10 counts (400 cycles at 80 MHz),
        // INT_ENA bit 3; TG0_LACT_LEVEL (17) on CPU interrupt 2.
        s.write(map(17), 4, 2);
        s.write(0x3ff5_f098, 4, 8);
        s.write(0x3ff5_f084, 4, 10);
        s.write(0x3ff5_f070, 4, 1 << 31 | 1 << 30 | 1 << 10 | 40 << 13);
        assert_eq!(s.timg[0].next_event(s.cpu_div()), 400);
        s.service(400);
        assert_eq!(s.irq_lines(), 1 << 2);
    }

    #[test]
    fn a_fifo_read_drops_the_cached_interrupt_line() {
        let mut s = system();
        // UART0 on CPU interrupt 5, RXFIFO_FULL at one byte.
        s.write(map(SRC_UART0 as u32), 4, 5);
        s.write(0x3ff4_0024, 4, 1);
        s.write(0x3ff4_000c, 4, 1);
        s.uarts[0].send(b"x", 0, s.cpu_div());
        s.update_next();
        while s.irq_lines() == 0 {
            assert!(s.next < 1 << 30, "the byte never arrived");
            s.now = s.next;
            s.service(s.now);
        }
        assert_eq!(s.irq_lines(), 1 << 5);
        // Popping the FIFO is a read, yet it lowers the line.
        assert_eq!(s.read(0x3ff4_0000, 4), Some(u32::from(b'x')));
        assert_eq!(s.irq_lines(), 0);
    }

    #[test]
    fn rom_ticks_per_us_are_read_from_ram() {
        let mut s = system();
        assert_eq!(s.ticks_per_us(), 80);
        // esp_rom_set_cpu_ticks_per_us writes the variables directly.
        s.write(G_TICKS_PER_US[0], 4, 240);
        assert_eq!(s.ticks_per_us(), 240);
        s.active_core = 1;
        assert_eq!(s.ticks_per_us(), 80);
    }

    /// Hand-assembled code. The waiter: `wsr a5, ccompare0; waiti 0; j .`
    /// The other CPU: `1: addi a4, a4, -1; bnez a4, 1b; nop; s32i a3, a2, 0;
    /// waiti 0; j .` Both share the vectors at `VEC`, whose user vector is
    /// `j .`.
    const WAIT: u32 = 0x4008_0000;
    const RUN: u32 = 0x4008_0100;
    const VEC: u32 = 0x4008_1000;
    const J_SELF: [u8; 3] = [0x06, 0xff, 0xff];

    /// Both CPUs running: CPU `waiter` waits in WAITI with CCOMPARE0 at
    /// `ccompare` and FROM_CPU`waiter` on its interrupt 2; after `loops`
    /// turns of its loop the other CPU writes `from_cpu` to FROM_CPU`waiter`
    /// and waits too, for good.
    fn two_cpus(waiter: usize, ccompare: u32, loops: u32, from_cpu: u32) -> Esp32 {
        const WAITI: [u8; 3] = [0x00, 0x70, 0x00];
        let wait = [[0x50, 0xf0, 0x13], WAITI, J_SELF].concat();
        let run = [
            [0x42, 0xc4, 0xff],
            [0x56, 0x94, 0xff],
            [0xf0, 0x20, 0x00],
            [0x32, 0x62, 0x00],
            WAITI,
            J_SELF,
        ]
        .concat();
        let image = Image {
            ram: vec![(WAIT, wait), (RUN, run), (VEC + 0x340, J_SELF.to_vec())],
            flash: Vec::new(),
            pages: Vec::new(),
            entry: WAIT,
        };
        let mut c = Esp32::new(&image).unwrap();
        let src = (SRC_FROM_CPU0 + waiter) as u32;
        c.sys
            .write([0x3ff0_0104, 0x3ff0_0218][waiter] + 4 * src, 4, 2);
        for k in 0..2 {
            let cfg = [&ESP32, &ESP32_APP][k];
            let mut cpu = Cpu::with_config(cfg, if k == waiter { WAIT } else { RUN }, VEC);
            cpu.set_ps(0x20);
            cpu.set_intenable(1 << 2 | 1 << 6);
            cpu.set_reg(2, 0x3ff0_00dc + 4 * waiter as u32);
            cpu.set_reg(3, from_cpu);
            cpu.set_reg(4, loops);
            cpu.set_reg(5, ccompare);
            c.cpus[k] = cpu;
        }
        c.app_on = true;
        c
    }

    /// Run `c` in slices, napping, and a copy stepping the waiting CPU
    /// (recording turns naps off): both CPUs must be the same, cycle for
    /// cycle, after each slice. The waiter must end in its vector.
    fn wakes_as_stepping_would(c: &Esp32, waiter: usize) {
        // After WSR and WAITI, its first sleep starts a nap.
        let mut probe = c.clone();
        probe.sys.active_core = waiter;
        for _ in 0..3 {
            probe.step_core(waiter, u64::MAX);
        }
        assert!(probe.nap.is_some_and(|n| n.core == waiter));
        // Slices of 3000 cycles at 80 MHz, and of 7, 50 and 61, which end
        // the naps at many points.
        for slice in [3000, 7, 50, 61] {
            let (mut naps, mut steps) = (c.clone(), c.clone());
            steps.record(1);
            for n in 1..=3000 / slice {
                let t = f64::from(slice * n) / 80e6;
                naps.run_until(t);
                steps.run_until(t);
                let state = |c: &Esp32| format!("{:?} {} {}", c.cpus, c.sys.now, c.sys.active_core);
                assert_eq!(state(&naps), state(&steps), "slice {slice}, at {t}");
            }
            assert_eq!(naps.cpus[waiter].pc(), VEC + 0x340, "slice {slice}");
        }
    }

    #[test]
    fn a_napping_cpu_wakes_at_the_others_interrupt() {
        for waiter in 0..2 {
            wakes_as_stepping_would(&two_cpus(waiter, 0, 300, 1), waiter);
        }
    }

    #[test]
    fn a_napping_cpu_wakes_at_its_own_timer() {
        for waiter in 0..2 {
            // The other CPU runs on, or writes 0 (no change) and waits.
            for (loops, from_cpu) in [(100_000, 1), (200, 0)] {
                wakes_as_stepping_would(&two_cpus(waiter, 1500, loops, from_cpu), waiter);
            }
        }
    }
}
