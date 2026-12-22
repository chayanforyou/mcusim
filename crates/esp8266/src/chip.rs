//! The ESP8266: memory map, GPIO / IO_MUX, FRC1 and FRC2 timers, UARTs,
//! the interrupt routing, and the run loop that hands ROM addresses to the
//! native ROM (see [`crate::rom`]).
//!
//! HSPI (SPI1) is in [`crate::spi`], the SAR ADC (TOUT, Arduino's A0) in
//! [`crate::sar`].
//!
//! Memory: IRAM 0x40100000 (64 KB, the upper 32 KB as RAM even though the
//! chip can use it as flash cache), DRAM 0x3FFE8000–0x3FFFFFFF (96 KB),
//! flash mapped read-only at 0x40200000 (first megabyte; `Cache_Read_Enable`
//! is accepted without remapping), peripherals at 0x60000000 and DPORT at
//! 0x3FF00000. Unmodelled peripheral registers read back what was written.
//!
//! Clocks: APB 80 MHz; the CPU runs at 80 MHz, or 160 MHz with DPORT
//! 0x3FF00014 bit 0 (CPU2X). Not modelled: Wi-Fi, the RTC memory and deep
//! sleep, the watchdogs, the SPI interrupt, I2S and the PWM hardware (Arduino
//! PWM is software on FRC1).

use std::collections::BTreeMap;
use std::sync::Arc;

use xtensa::{Bus, Context, Cpu, Halt};

use crate::image::{Image, FLASH_MAP};
use crate::rom::{self, Step, ROM};
use crate::sar::{self, Sar};
use crate::spi::Spi;
use crate::uart::Uart;

const IRAM: u32 = 0x4010_0000;
const IRAM_SIZE: usize = 0x1_0000;
const DRAM: u32 = 0x3ffe_8000;
const DRAM_SIZE: usize = 0x1_8000;
/// Flash size assumed when the program reads past its image (4 MB).
pub const FLASH_SIZE: u32 = 0x40_0000;
/// Where the ROM's interrupt dispatcher returns from a handler.
const ISR_RETURN: u32 = 0x4000_fff0;
/// GPIO pins: GPIO0–GPIO16.
pub const PINS: usize = 17;
/// The analog input TOUT (Arduino's A0), after the GPIOs.
pub const A0: usize = PINS;
/// Cycles of the ROM's interrupt dispatch, each way (assumed).
const DISPATCH_CYCLES: u64 = 40;

/// IO_MUX register offset for GPIO0–GPIO15.
const MUX: [u32; 16] = [
    0x34, 0x18, 0x38, 0x14, 0x3c, 0x40, 0x1c, 0x20, 0x24, 0x28, 0x2c, 0x30, 0x04, 0x08, 0x0c, 0x10,
];

/// Interrupt numbers.
const INT_GPIO: u32 = 4;
const INT_UART: u32 = 5;
const INT_FRC1: u32 = 9;
/// FRC2 compare (the SDK's software timers), edge-triggered.
const INT_FRC2: u32 = 10;

/// What a pin drives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Drive {
    /// Output low.
    Low,
    /// Output high.
    High,
    /// Input (or released open-drain output) with the internal pull-up.
    PullUp,
    /// Input with the pull-down (GPIO16 only).
    PullDown,
    /// High impedance.
    Float,
    /// Driven to the analog level VDD · n / 65536 (the ESP32's DACs; the
    /// ESP8266 never drives it).
    Analog(u16),
}

impl Drive {
    fn level(self) -> bool {
        matches!(self, Self::High | Self::PullUp)
    }
}

/// A pin changed what it drives, at time `t` (s).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PinEvent {
    /// Time of the change (s).
    pub time: f64,
    /// Pin index (GPIO number).
    pub pin: usize,
    /// New drive.
    pub drive: Drive,
}

/// A down- (FRC1) or up-counting (FRC2) timer on the APB clock.
#[derive(Debug, Clone, Default)]
struct Frc {
    load: u32,
    ctrl: u32,
    /// The count at `base` cycles.
    count: u32,
    base: u64,
    /// Interrupt status (CTRL bit 8).
    int: bool,
    alarm: u32,
    /// FRC2: an alarm is pending (set on writes, cleared when it fires).
    armed: bool,
}

impl Frc {
    fn enabled(&self) -> bool {
        self.ctrl & 1 << 7 != 0
    }

    /// CPU cycles per count.
    fn tick(&self, cpu_div: u64) -> u64 {
        cpu_div
            * match self.ctrl >> 2 & 3 {
                0 => 1,
                1 => 16,
                _ => 256,
            }
    }

    fn elapsed(&self, now: u64, cpu_div: u64) -> u32 {
        if self.enabled() {
            ((now - self.base) / self.tick(cpu_div)) as u32
        } else {
            0
        }
    }

    /// Re-base at `now` (before a change of control or clock).
    fn rebase(&mut self, now: u64, cpu_div: u64, up: bool) {
        let e = self.elapsed(now, cpu_div);
        self.count = if up {
            self.count.wrapping_add(e)
        } else {
            self.count.saturating_sub(e)
        };
        if self.enabled() {
            self.base = now - (now - self.base) % self.tick(cpu_div);
        } else {
            self.base = now;
        }
    }
}

/// Everything but the core.
#[derive(Debug, Clone)]
pub(crate) struct System {
    iram: Vec<u8>,
    dram: Vec<u8>,
    flash: Arc<Vec<u8>>,
    uarts: [Uart; 2],
    spi: Spi,
    sar: Sar,
    // GPIO.
    gpio_out: u32,
    gpio_en: u32,
    gpio_status: u32,
    gpio_pin: [u32; 16],
    iomux: [u32; 17],
    rtc_gpio_out: u32,
    rtc_gpio_en: u32,
    rtc_gpio_conf: u32,
    /// Level outside each pin (`None`: not connected).
    outside_levels: Vec<Option<bool>>,
    drives: Vec<Drive>,
    levels: u32,
    events: Vec<PinEvent>,
    frc1: Frc,
    frc2: Frc,
    dport: [u32; 8],
    other: BTreeMap<u32, u32>,
    /// Edge interrupts raised (FRC1), for the core to latch.
    edges: u32,
    nmi: bool,
    /// Something affecting the pins was written.
    dirty: bool,
    /// (cycle, time, CPU Hz) at each change of the CPU clock, oldest first.
    epochs: Vec<(u64, f64, f64)>,
    pub now: u64,
    pub next: u64,
    // ROM state.
    pub isr: [(u32, u32); 32],
    pub putc1: u32,
    pub saved_ps: u32,
    /// Unfinished busy ROM calls: (call key, end cycle); see `rom::busy`.
    pub delays: Vec<(u64, u64)>,
    pub ticks_per_us: u32,
    pub rand_seed: u32,
    contexts: Vec<Context>,
    /// ROM tasks (`ets_task`) by priority, and the idle callback.
    pub tasks: [Option<Task>; 32],
    pub idle: Option<(u32, u32)>,
    /// Print each ROM call to stderr (development aid).
    pub trace: bool,
    /// Analog registers on the internal I2C bus: (block, host, reg).
    pub rf_regs: BTreeMap<(u32, u32, u32), u8>,
}

/// A ROM task: handler, event queue (8-byte {sig, par} entries) in RAM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Task {
    pub func: u32,
    pub queue: u32,
    pub qlen: u32,
    pub head: u32,
    pub len: u32,
}

impl System {
    pub(crate) fn new(image: &Image) -> Result<Self, String> {
        let mut s = Self {
            iram: vec![0; IRAM_SIZE],
            dram: vec![0; DRAM_SIZE],
            flash: Arc::new(image.flash.clone()),
            uarts: [Uart::new(), Uart::new()],
            spi: Spi::new(),
            sar: Sar::default(),
            gpio_out: 0,
            gpio_en: 0,
            gpio_status: 0,
            gpio_pin: [0; 16],
            iomux: [0; 17],
            rtc_gpio_out: 0,
            rtc_gpio_en: 0,
            rtc_gpio_conf: 0,
            outside_levels: vec![None; PINS],
            // A0 is an input only: it never drives.
            drives: vec![Drive::Float; PINS + 1],
            levels: 0,
            events: Vec::new(),
            frc1: Frc::default(),
            frc2: Frc::default(),
            dport: [0; 8],
            other: BTreeMap::new(),
            edges: 0,
            nmi: false,
            dirty: true,
            epochs: vec![(0, 0.0, 80e6)],
            now: 0,
            next: 0,
            isr: [(0, 0); 32],
            putc1: 0,
            saved_ps: 0,
            delays: Vec::new(),
            ticks_per_us: 80,
            rand_seed: 1,
            contexts: Vec::new(),
            tasks: [None; 32],
            idle: None,
            trace: false,
            rf_regs: BTreeMap::new(),
        };
        // U0RXD has its pull-up on after reset (assumed; the boot ROM
        // receives on it).
        s.iomux[3] = 1 << 7;
        rom::init_data(&mut s);
        // eFuse (0x3FF00050–5C), as esptool reads them: MAC
        // 18:FE:34:CD:EF:AB (Espressif OUI index 0), ESP8266EX (not 8285),
        // and the chip-type bit the SDK checks (word 2 bit 15). Assumed values.
        for (k, v) in [0xab00_0000u32, 0x0000_cdef, 0x0000_8000, 0]
            .into_iter()
            .enumerate()
        {
            s.other.insert(0x3ff0_0050 + 4 * k as u32, v);
        }
        for (addr, bytes) in &image.ram {
            for (k, &b) in bytes.iter().enumerate() {
                s.set_byte(addr + k as u32, b)
                    .map_err(|_| format!("segment at 0x{addr:08x} is outside RAM"))?;
            }
        }
        s.refresh(0);
        s.events.clear();
        s.update_next();
        Ok(s)
    }

    // --- Clocks -------------------------------------------------------

    pub fn cpu_mhz(&self) -> u32 {
        if self.dport[5] & 1 != 0 {
            160
        } else {
            80
        }
    }

    fn cpu_hz(&self) -> f64 {
        f64::from(self.cpu_mhz()) * 1e6
    }

    /// CPU cycles per APB cycle.
    fn cpu_div(&self) -> u64 {
        u64::from(self.cpu_mhz() / 80)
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

    // --- Memory helpers for the ROM ----------------------------------

    pub fn byte(&mut self, addr: u32) -> Result<u8, String> {
        self.read(addr, 1)
            .map(|v| v as u8)
            .ok_or_else(|| format!("bad address 0x{addr:08x}"))
    }

    pub fn word(&mut self, addr: u32) -> Result<u32, String> {
        self.read(addr, 4)
            .ok_or_else(|| format!("bad address 0x{addr:08x}"))
    }

    pub fn set_byte(&mut self, addr: u32, b: u8) -> Result<(), String> {
        self.write(addr, 1, u32::from(b))
            .ok_or_else(|| format!("bad address 0x{addr:08x}"))
    }

    /// A NUL-terminated string (at most 4 KB).
    pub fn c_string(&mut self, addr: u32) -> Result<Vec<u8>, String> {
        let mut s = Vec::new();
        for k in 0..4096 {
            match self.byte(addr + k)? {
                0 => return Ok(s),
                b => s.push(b),
            }
        }
        Ok(s)
    }

    pub fn flash_byte(&self, off: u32) -> Option<u8> {
        (off < FLASH_SIZE).then(|| *self.flash.get(off as usize).unwrap_or(&0xff))
    }

    /// Program one byte (NOR flash: bits only go from 1 to 0).
    pub fn flash_program(&mut self, off: u32, b: u8) {
        if off >= FLASH_SIZE {
            return;
        }
        let f = Arc::make_mut(&mut self.flash);
        if f.len() <= off as usize {
            f.resize(off as usize + 1, 0xff);
        }
        f[off as usize] &= b;
    }

    /// Erase the 4 KB sector at `off`.
    pub fn flash_erase(&mut self, off: u32) {
        let start = (off & !0xfff) as usize;
        let f = Arc::make_mut(&mut self.flash);
        let end = (start + 0x1000).min(f.len());
        if start < end {
            f[start..end].fill(0xff);
        }
    }

    /// SPI0 command register: the flash commands the SDK issues directly.
    /// ADDR (+0x04) holds the address (bits 0–23) and, for reads and page
    /// programs, the length (bits 24–29); data goes through W0–W15 (+0x40).
    fn flash_command(&mut self, cmd: u32) {
        let reg = |s: &Self, o: u32| s.other.get(&(0x6000_0200 + o)).copied().unwrap_or(0);
        let addr = reg(self, 0x04);
        let (at, len) = (addr & 0xff_ffff, (addr >> 24 & 0x3f).min(64));
        if cmd & 1 << 28 != 0 {
            // RDID: manufacturer, memory type, capacity (W25Q32; assumed).
            self.other.insert(0x6000_0240, 0x0016_40ef);
        } else if cmd & 1 << 27 != 0 {
            self.other.insert(0x6000_0210, 0); // RDSR: not busy
        } else if cmd & 1 << 31 != 0 {
            for k in (0..len).step_by(4) {
                let w = (0..4).rev().fold(0, |w, b| {
                    w << 8 | u32::from(self.flash_byte(at + k + b).unwrap_or(0xff))
                });
                self.other.insert(0x6000_0240 + k, w);
            }
        } else if cmd & 1 << 25 != 0 {
            for k in 0..len {
                let w = reg(self, 0x40 + (k & !3));
                self.flash_program(at + k, (w >> (8 * (k & 3))) as u8);
            }
        } else if cmd & 1 << 24 != 0 {
            self.flash_erase(at);
        } else if cmd & 1 << 23 != 0 {
            for k in 0..16 {
                self.flash_erase((at & !0xffff) + 0x1000 * k);
            }
        } else if cmd & 1 << 22 != 0 {
            Arc::make_mut(&mut self.flash).clear();
        }
    }

    pub fn uart_putc(&mut self, n: usize, b: u8) {
        let d = self.cpu_div();
        if self.uarts[n].tx_room() {
            self.uarts[n].write(0, u32::from(b), self.now, d);
            self.dirty = true;
            self.update_next();
        }
    }

    pub fn uart_getc(&mut self, n: usize) -> Option<u8> {
        self.uarts[n].pop_rx()
    }

    pub fn gpio_in(&self) -> u32 {
        self.levels & 0xffff
    }

    pub fn gpio_output_set(&mut self, set: u32, clear: u32, enable: u32, disable: u32) {
        self.gpio_out = (self.gpio_out | set) & !clear & 0xffff;
        self.gpio_en = (self.gpio_en | enable) & !disable & 0xffff;
        self.dirty = true;
    }

    // --- Pins --------------------------------------------------------

    /// IO_MUX function of GPIO `k` (0–7).
    fn pin_function(&self, k: usize) -> u32 {
        let v = self.iomux[k];
        (v >> 4 & 3) | (v >> 6 & 4)
    }

    fn is_gpio(&self, k: usize) -> bool {
        let f = self.pin_function(k);
        match k {
            0 | 2 | 4 | 5 => f == 0,
            16 => true,
            _ => f == 3,
        }
    }

    fn drive_of(&self, k: usize) -> Drive {
        let pull = if k == 16 {
            if self.rtc_gpio_conf & 1 << 2 != 0 {
                Drive::PullDown
            } else {
                Drive::Float
            }
        } else if self.iomux[k] & 1 << 7 != 0 {
            Drive::PullUp
        } else {
            Drive::Float
        };
        let level = |b: bool| if b { Drive::High } else { Drive::Low };
        if k == 16 {
            return if self.rtc_gpio_en & 1 != 0 {
                level(self.rtc_gpio_out & 1 != 0)
            } else {
                pull
            };
        }
        if self.is_gpio(k) {
            if self.gpio_en >> k & 1 == 0 {
                return pull;
            }
            let high = self.gpio_out >> k & 1 != 0;
            // Open drain releases the pin for a high.
            return if high && self.gpio_pin[k] & 1 << 2 != 0 {
                pull
            } else {
                level(high)
            };
        }
        match (k, self.pin_function(k)) {
            (1, 0) | (2, 4) => level(self.uarts[0].tx_level),
            (2, 2) => level(self.uarts[1].tx_level),
            (13, 2) => level(self.spi.mosi),
            (14, 2) => level(self.spi.sck),
            (15, 2) => level(self.spi.cs),
            _ => pull,
        }
    }

    /// Recompute what the pins drive and their levels; record changes and
    /// raise GPIO interrupts and UART receive edges.
    fn refresh(&mut self, now: u64) {
        self.dirty = false;
        let time = self.time_of(now);
        let mut levels = 0;
        for k in 0..PINS {
            let d = self.drive_of(k);
            if d != self.drives[k] {
                self.drives[k] = d;
                self.events.push(PinEvent {
                    time,
                    pin: k,
                    drive: d,
                });
            }
            let driven = matches!(d, Drive::High | Drive::Low);
            let lvl = if driven {
                d.level()
            } else {
                self.outside_levels[k].unwrap_or(d.level())
            };
            levels |= u32::from(lvl) << k;
        }
        let changed = levels ^ self.levels;
        self.levels = levels;
        let d = self.cpu_div();
        if changed >> 3 & 1 != 0 && self.pin_function(3) == 0 {
            self.uarts[0].rx_edge(levels >> 3 & 1 != 0, now, d);
        }
        for k in 0..16 {
            let lvl = levels >> k & 1 != 0;
            let hit = match self.gpio_pin[k] >> 7 & 7 {
                1 => changed >> k & 1 != 0 && lvl,
                2 => changed >> k & 1 != 0 && !lvl,
                3 => changed >> k & 1 != 0,
                4 => !lvl,
                5 => lvl,
                _ => false,
            };
            if hit {
                self.gpio_status |= 1 << k;
            }
        }
    }

    // --- Timers and events -------------------------------------------

    fn frc1_zero_at(&self) -> u64 {
        let f = &self.frc1;
        if f.enabled() {
            f.base + u64::from(f.count) * f.tick(self.cpu_div())
        } else {
            u64::MAX
        }
    }

    /// When FRC2 next reaches its alarm value.
    fn frc2_alarm_at(&self) -> u64 {
        let f = &self.frc2;
        if !f.enabled() || !f.armed {
            return u64::MAX;
        }
        let ticks = match f.alarm.wrapping_sub(f.count) {
            0 => 1 << 32,
            n => u64::from(n),
        };
        f.base + ticks * f.tick(self.cpu_div())
    }

    pub fn next_event(&self) -> u64 {
        self.next
    }

    fn update_next(&mut self) {
        self.next = self
            .uarts
            .iter()
            .map(Uart::next_event)
            .min()
            .unwrap_or(u64::MAX)
            .min(self.frc1_zero_at())
            .min(self.frc2_alarm_at())
            .min(self.spi.next_event())
            .min(self.sar.sample_due().unwrap_or(u64::MAX));
    }

    /// Handle everything due at `now`.
    fn service(&mut self, now: u64) {
        let d = self.cpu_div();
        let zero = self.frc1_zero_at();
        if zero <= now {
            let f = &mut self.frc1;
            f.int = true;
            if f.ctrl & 1 << 6 != 0 && f.load > 0 {
                f.count = f.load & 0x7f_ffff;
                f.base = zero;
            } else {
                // Without auto-reload the 23-bit counter wraps and keeps
                // counting; Arduino's waveform generator restarts it by
                // writing LOAD from its NMI.
                f.count = 1 << 23;
                f.base = zero;
            }
            if self.dport[0] & 1 != 0 {
                self.nmi = true;
            } else if self.dport[1] & 1 << 1 != 0 && self.frc1.ctrl & 1 == 0 {
                self.edges |= 1 << INT_FRC1;
            }
        }
        if self.frc2_alarm_at() <= now {
            self.frc2.int = true;
            self.frc2.armed = false;
            self.edges |= 1 << INT_FRC2;
        }
        let rx = self.levels >> 3 & 1 != 0;
        for k in 0..2 {
            let pin = if k == 0 { rx } else { true };
            if self.uarts[k].service(now, d, pin) {
                self.dirty = true;
            }
        }
        if self.spi.service(now, self.levels >> 12 & 1 != 0) {
            self.dirty = true;
        }
        if self.sar.sample_due().is_some_and(|at| at <= now) {
            self.sar.sample();
        }
        if self.dirty {
            self.refresh(now);
        }
        self.update_next();
    }

    fn write_frc(&mut self, which: u32, off: u32, v: u32) {
        if self.trace {
            eprintln!("FRC{} +{off:x} = {v:x} at {}", which + 1, self.now);
        }
        let (now, d) = (self.now, self.cpu_div());
        let up = which == 1;
        let f = if up { &mut self.frc2 } else { &mut self.frc1 };
        match off {
            0x00 => {
                f.rebase(now, d, up);
                f.load = v & if up { u32::MAX } else { 0x7f_ffff };
                f.count = f.load;
                f.base = now;
            }
            0x08 => {
                f.rebase(now, d, up);
                f.ctrl = v & 0xff;
                f.base = now;
            }
            0x0c => {
                f.int = false;
                if !up {
                    self.edges &= !(1 << INT_FRC1);
                }
            }
            0x10 if up => f.alarm = v,
            _ => {}
        }
        if up && off != 0x0c {
            self.frc2.rebase(now, d, true);
            self.frc2.armed = true;
        }
        self.update_next();
    }

    fn read_frc(&self, which: u32, off: u32) -> u32 {
        let (now, d) = (self.now, self.cpu_div());
        let up = which == 1;
        let f = if up { &self.frc2 } else { &self.frc1 };
        match off {
            0x00 => f.load,
            0x04 => {
                let e = f.elapsed(now, d);
                if up {
                    f.count.wrapping_add(e)
                } else {
                    f.count.saturating_sub(e) & 0x7f_ffff
                }
            }
            0x08 => f.ctrl | u32::from(f.int) << 8,
            0x10 if up => f.alarm,
            _ => 0,
        }
    }

    // --- Peripherals -------------------------------------------------

    fn read_periph(&mut self, addr: u32) -> u32 {
        let (now, d) = (self.now, self.cpu_div());
        match addr {
            0x6000_0000..=0x6000_007f => self.uarts[0].read(addr & 0x7f, now, d),
            0x6000_0f00..=0x6000_0f7f => self.uarts[1].read(addr & 0x7f, now, d),
            0x6000_0100..=0x6000_01ff => self.spi.read(addr),
            // SPI0 (flash controller): commands finish at once.
            0x6000_0200 => 0,
            sar::CTRL => self.sar.read_ctrl(now),
            a if sar::RESULTS.contains(&a) => self.sar.read_result(a),
            0x6000_0300..=0x6000_0367 => match addr & 0xff {
                0x00 => self.gpio_out,
                0x0c => self.gpio_en,
                0x18 => self.levels & 0xffff,
                0x1c => self.gpio_status,
                o if (0x28..0x68).contains(&o) => self.gpio_pin[(o as usize - 0x28) / 4],
                _ => 0,
            },
            0x6000_0600..=0x6000_061f => self.read_frc(0, addr & 0x1f),
            0x6000_0620..=0x6000_063f => self.read_frc(1, addr & 0x1f),
            0x6000_0768 => self.rtc_gpio_out,
            0x6000_0774 => self.rtc_gpio_en,
            0x6000_078c => self.levels >> 16 & 1,
            0x6000_0790 => self.rtc_gpio_conf,
            0x6000_0804..=0x6000_0843 => {
                let o = addr - 0x6000_0800;
                MUX.iter()
                    .position(|&m| m == o)
                    .map_or(0, |k| self.iomux[k])
            }
            0x3ff0_0000..=0x3ff0_001f => self.dport[(addr as usize & 0x1f) / 4],
            // RTC state: the SDK's pm_wait4wakeup polls bits 1:0 until
            // the RTC reports itself awake (bit 0 here; meaning assumed).
            0x6000_0728 => self.other.get(&addr).copied().unwrap_or(0) | 1,
            // WDEV_NOW: a microsecond counter.
            0x3ff2_0c00 => (self.time_of(now) * 1e6) as u64 as u32,
            _ => self.other.get(&addr).copied().unwrap_or(0),
        }
    }

    fn write_periph(&mut self, addr: u32, v: u32) {
        let (now, d) = (self.now, self.cpu_div());
        match addr {
            0x6000_0000..=0x6000_007f => {
                self.dirty |= self.uarts[0].write(addr & 0x7f, v, now, d);
            }
            0x6000_0f00..=0x6000_0f7f => {
                self.dirty |= self.uarts[1].write(addr & 0x7f, v, now, d);
            }
            0x6000_0100..=0x6000_01ff => {
                self.dirty |= self.spi.write(addr, v, now, d);
            }
            0x6000_0200 => self.flash_command(v),
            sar::CTRL => self.sar.write_ctrl(v, now, u64::from(self.cpu_mhz())),
            0x6000_0300..=0x6000_0367 => {
                match addr & 0xff {
                    0x00 => self.gpio_out = v & 0xffff,
                    0x04 => self.gpio_out |= v & 0xffff,
                    0x08 => self.gpio_out &= !v,
                    0x0c => self.gpio_en = v & 0xffff,
                    0x10 => self.gpio_en |= v & 0xffff,
                    0x14 => self.gpio_en &= !v,
                    0x1c => self.gpio_status = v & 0xffff,
                    0x20 => self.gpio_status |= v & 0xffff,
                    0x24 => self.gpio_status &= !v,
                    o if (0x28..0x68).contains(&o) => self.gpio_pin[(o as usize - 0x28) / 4] = v,
                    _ => {}
                }
                self.dirty = true;
            }
            0x6000_0600..=0x6000_061f => self.write_frc(0, addr & 0x1f, v),
            0x6000_0620..=0x6000_063f => self.write_frc(1, addr & 0x1f, v),
            0x6000_0768 => {
                self.rtc_gpio_out = v;
                self.dirty = true;
            }
            0x6000_0774 => {
                self.rtc_gpio_en = v;
                self.dirty = true;
            }
            0x6000_0790 => {
                self.rtc_gpio_conf = v;
                self.dirty = true;
            }
            0x6000_0804..=0x6000_0843 => {
                let o = addr - 0x6000_0800;
                if let Some(k) = MUX.iter().position(|&m| m == o) {
                    self.iomux[k] = v;
                    self.dirty = true;
                }
            }
            0x3ff0_0000..=0x3ff0_001f => {
                let k = (addr as usize & 0x1f) / 4;
                if k == 5 && (v ^ self.dport[5]) & 1 != 0 {
                    // Keep the timers' counts across the clock change.
                    self.frc1.rebase(now, d, false);
                    self.frc2.rebase(now, d, true);
                    // Cycles from here run at the new clock.
                    let t = self.time_of(now);
                    self.dport[k] = v;
                    self.epochs.push((now, t, self.cpu_hz()));
                    let new = self.cpu_div();
                    self.uarts.iter_mut().for_each(|u| u.rescale(now, d, new));
                }
                self.dport[k] = v;
            }
            _ => {
                self.other.insert(addr, v);
            }
        }
        if self.dirty {
            self.refresh(now);
        }
        self.update_next();
    }
}

fn size_mask(size: u32) -> u32 {
    if size >= 4 {
        u32::MAX
    } else {
        (1 << (8 * size)) - 1
    }
}

fn get(mem: &[u8], o: usize, size: u32) -> Option<u32> {
    let b = mem.get(o..o + size as usize)?;
    Some(b.iter().rev().fold(0, |v, &x| v << 8 | u32::from(x)))
}

fn put(mem: &mut [u8], o: usize, size: u32, v: u32) -> Option<()> {
    let b = mem.get_mut(o..o + size as usize)?;
    for (k, x) in b.iter_mut().enumerate() {
        *x = (v >> (8 * k)) as u8;
    }
    Some(())
}

impl Bus for System {
    fn read(&mut self, addr: u32, size: u32) -> Option<u32> {
        match addr {
            IRAM..=0x4010_ffff => get(&self.iram, (addr - IRAM) as usize, size),
            DRAM..=0x3fff_ffff => get(&self.dram, (addr - DRAM) as usize, size),
            FLASH_MAP..=0x402f_ffff => {
                let o = addr - FLASH_MAP;
                Some((0..size).rev().fold(0, |v, k| {
                    v << 8 | u32::from(self.flash_byte(o + k).unwrap_or(0xff))
                }))
            }
            // Peripherals and DPORT / WDEV (unknown registers read back).
            0x6000_0000..=0x6000_ffff | 0x3ff0_0000..=0x3ffe_7fff => {
                let w = self.read_periph(addr & !3);
                Some(w >> (8 * (addr & 3)) & size_mask(size))
            }
            _ => None,
        }
    }

    fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()> {
        match addr {
            IRAM..=0x4010_ffff => put(&mut self.iram, (addr - IRAM) as usize, size, value),
            DRAM..=0x3fff_ffff => put(&mut self.dram, (addr - DRAM) as usize, size, value),
            // Peripherals and DPORT / WDEV (unknown registers read back).
            0x6000_0000..=0x6000_ffff | 0x3ff0_0000..=0x3ffe_7fff => {
                self.write_periph(addr & !3, value << (8 * (addr & 3)));
                Some(())
            }
            _ => None,
        }
    }

    fn fetch(&mut self, addr: u32) -> Option<u8> {
        match addr {
            IRAM..=0x4010_ffff => self.iram.get((addr - IRAM) as usize).copied(),
            FLASH_MAP..=0x402f_ffff => self.flash_byte(addr - FLASH_MAP),
            // ROM code is run natively; the core never decodes it.
            _ => None,
        }
    }

    fn irq_lines(&self) -> u32 {
        let uart = self.uarts.iter().any(Uart::irq);
        let frc1_level = self.frc1.int && self.frc1.ctrl & 1 != 0 && self.dport[1] & 1 << 1 != 0;
        u32::from(self.gpio_status != 0) << INT_GPIO
            | u32::from(uart) << INT_UART
            | u32::from(frc1_level) << INT_FRC1
    }

    fn take_edges(&mut self) -> u32 {
        std::mem::take(&mut self.edges)
    }
}

/// An ESP8266 with its program.
#[derive(Debug, Clone)]
pub struct Esp8266 {
    cpu: Cpu,
    sys: System,
    fault: Option<String>,
    /// Stop before every ADC sample so the host can supply the voltage.
    pub stop_on_sample: bool,
    sample_stop: bool,
    sample_allowed: bool,
}

impl Esp8266 {
    /// Take the SPI flash contents of `other` (what its program wrote),
    /// keeping everything else: for a reset, which keeps the flash. RAM
    /// stays as loaded from the original image (the boot ROM's reload of
    /// changed code from flash is not modelled).
    pub fn keep_flash_of(&mut self, other: &Self) {
        self.sys.flash = Arc::clone(&other.sys.flash);
    }

    /// The chip running `image`, entered as the boot ROM would: VECBASE at
    /// the ROM, interrupts masked by INTENABLE = 0, the stack at the top of
    /// DRAM.
    pub fn new(image: &Image) -> Result<Self, String> {
        let sys = System::new(image)?;
        let mut cpu = Cpu::new(image.entry, 0x4000_0000);
        // The boot ROM leaves PS.UM set: exceptions use the user vector.
        cpu.set_ps(0x20);
        cpu.set_reg(1, 0x3fff_fff0);
        Ok(Self {
            cpu,
            sys,
            fault: None,
            stop_on_sample: false,
            sample_stop: false,
            sample_allowed: false,
        })
    }

    /// Program counter (for diagnostics).
    pub fn pc(&self) -> u32 {
        self.cpu.pc()
    }

    /// Print each ROM call (name, a2–a5, return address) to stderr.
    pub fn trace_rom(&mut self, on: bool) {
        self.sys.trace = on;
    }

    /// Pin names, in pin index order: GPIO0–GPIO16, A0.
    pub fn pin_names() -> Vec<String> {
        (0..PINS)
            .map(|k| format!("GPIO{k}"))
            .chain(["A0".to_owned()])
            .collect()
    }

    /// Simulated time (s).
    pub fn time(&self) -> f64 {
        self.sys.time_of(self.cpu.cycles)
    }

    /// CPU clock (Hz).
    pub fn cpu_hz(&self) -> f64 {
        self.sys.cpu_hz()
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
        if k < PINS && self.sys.outside_levels[k] != level {
            self.sys.outside_levels[k] = level;
            self.sys.now = self.cpu.cycles;
            self.sys.refresh(self.cpu.cycles);
            self.sys.update_next();
        }
    }

    /// Voltage on pin `k`, for the ADC (only A0 has one).
    pub fn set_analog(&mut self, k: usize, v: f64) {
        if k == A0 {
            self.sys.sar.volts = v;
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
        self.cpu.halted().map(|h| match h {
            Halt::Stuck { pc, reason } => format!("{reason} (PC 0x{pc:08x})"),
            Halt::Breakpoint(pc) => {
                let (cause, epc, vaddr) = self.cpu.exception_state();
                format!(
                    "breakpoint at 0x{pc:08x} (last exception: cause {cause} at 0x{epc:08x}, EXCVADDR 0x{vaddr:08x})"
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
            self.sys.uarts[0].send(bytes, self.cpu.cycles, d);
            self.sys.update_next();
        }
    }

    /// Run until time `t` (s), an ADC sample (with `stop_on_sample`) or a
    /// halt.
    pub fn run_until(&mut self, t: f64) {
        // The cycle of `t` and the clock epochs it was found with: it only
        // changes with the clock.
        let mut end = (0, 0);
        while self.fault.is_none() {
            let now = self.cpu.cycles;
            if end.0 != self.sys.epochs.len() {
                end = (self.sys.epochs.len(), self.sys.cycle_at(t));
            }
            let until = end.1;
            // The last instruction may end past `until`; what is due by then still happens.
            let due = now.min(until);
            if now >= until && self.sys.next > due || self.cpu.halted().is_some() {
                return;
            }
            if self.sys.sar.sample_due().is_some_and(|at| at <= due)
                && self.stop_on_sample
                && !self.sample_allowed
            {
                self.sample_stop = true;
                return;
            }
            self.sys.now = now;
            if self.sys.next <= due {
                // Each event happens at its own cycle, even when the last
                // instruction ran past it.
                let at = self.sys.next;
                self.sys.now = at;
                self.sys.service(at);
                self.sample_allowed = false;
                continue;
            }
            if std::mem::take(&mut self.sys.nmi) {
                self.cpu.nmi();
            }
            let bound = self.sys.next.min(until);
            if ROM.contains(&self.cpu.pc()) {
                if let Err(e) = self.rom(bound) {
                    self.fault = Some(e);
                }
            } else {
                self.cpu.step(&mut self.sys, bound);
            }
        }
    }

    /// The core is at a ROM address: an interrupt vector, the dispatcher's
    /// return, or a ROM function.
    fn rom(&mut self, bound: u64) -> Result<(), String> {
        let pc = self.cpu.pc();
        if pc == ISR_RETURN {
            let c = self
                .sys
                .contexts
                .pop()
                .ok_or("return from an interrupt that was not taken")?;
            self.cpu.restore_context(&c);
            self.cpu.stall(DISPATCH_CYCLES);
            return Ok(());
        }
        if (pc == 0x4000_0030 || pc == 0x4000_0050) && self.cpu.exception_state().0 == 4 {
            return self.dispatch();
        }
        match pc {
            rom::L1INT_HANDLER => {
                // Entered from the SDK's user vector: a0 in EXCSAVE1, a1
                // lowered by 256 with a2–a4 saved at +20, +24, +28.
                let sp = self.cpu.reg(1);
                for (k, off) in [(2, 20), (3, 24), (4, 28)] {
                    let v = self.sys.word(sp + off)?;
                    self.cpu.set_reg(k, v);
                }
                self.cpu.set_reg(0, self.cpu.excsave1());
                self.cpu.set_reg(1, sp + 256);
                return self.dispatch();
            }
            rom::UNHANDLED_EXCEPTION => {
                let (cause, epc, vaddr) = self.cpu.exception_state();
                return Err(format!(
                    "Fatal exception {cause} at 0x{epc:08x} (EXCVADDR 0x{vaddr:08x})"
                ));
            }
            rom::ETS_RUN => return self.ets_run(bound),
            _ => {}
        }
        let step = rom::call(&mut self.cpu, &mut self.sys, bound)?;
        // Pins the call changed (a byte started on TX) change now, before the time it takes.
        if self.sys.dirty {
            self.sys.refresh(self.sys.now);
        }
        match step {
            Step::Return(c) => self.cpu.stall(c),
            Step::Stay(n) => {
                if !self.cpu.poll_interrupt(&mut self.sys) {
                    self.cpu.stall(n);
                }
            }
            Step::Trap => {}
        }
        Ok(())
    }

    /// The ROM's scheduler loop: run the highest-priority task with an
    /// event (its handler gets a pointer to the {sig, par} entry), else the
    /// idle callback, else sleep until an interrupt. Handlers return here.
    fn ets_run(&mut self, bound: u64) -> Result<(), String> {
        let ready = (0..32)
            .rev()
            .find(|&p| self.sys.tasks[p].is_some_and(|t| t.len > 0));
        let call = if let Some(p) = ready {
            let t = self.sys.tasks[p].as_mut().ok_or("no task")?;
            let at = t.queue + 8 * t.head;
            t.head = (t.head + 1) % t.qlen;
            t.len -= 1;
            Some((t.func, at))
        } else {
            self.sys.idle
        };
        match call {
            Some((func, arg)) => {
                self.cpu.set_ps(self.cpu.ps() & !0x1f);
                self.cpu.set_reg(0, rom::ETS_RUN);
                self.cpu.set_reg(2, arg);
                self.cpu.set_pc(func);
                self.cpu.stall(DISPATCH_CYCLES);
            }
            None => {
                self.cpu.set_ps(self.cpu.ps() & !0x1f);
                if !self.cpu.poll_interrupt(&mut self.sys) {
                    let now = self.cpu.cycles;
                    self.cpu.stall(bound.saturating_sub(now).max(1));
                }
            }
        }
        Ok(())
    }

    /// The ROM's level-1 interrupt dispatcher: call the handler attached
    /// (`ets_isr_attach`) to the lowest pending interrupt with `(arg)`, at
    /// interrupt level 1, then return from the exception.
    fn dispatch(&mut self) -> Result<(), String> {
        let pending = self.cpu.pending(&self.sys);
        if pending == 0 {
            // The line dropped before the vector: just return.
            let c = self.cpu.save_context();
            self.cpu.restore_context(&c);
            return Ok(());
        }
        let n = pending.trailing_zeros();
        let (handler, arg) = self.sys.isr[n as usize];
        if handler == 0 {
            return Err(format!(
                "interrupt {n} is enabled but has no handler (ets_isr_attach)"
            ));
        }
        // Edge-triggered and software interrupts are cleared on dispatch.
        self.cpu.intclear(1 << n);
        let ctx = self.cpu.save_context();
        let ps = self.cpu.ps();
        self.sys.contexts.push(ctx);
        // The handler runs with EXCM clear at interrupt level 1.
        self.cpu.set_ps(ps & !0x1f | 1);
        self.cpu.set_reg(0, ISR_RETURN);
        self.cpu.set_reg(2, arg);
        self.cpu.set_pc(handler);
        self.cpu.stall(DISPATCH_CYCLES);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// FRC1 without auto-reload wraps at zero and keeps counting; writing
    /// LOAD restarts the count (Arduino's waveform generator re-arms it so
    /// from its NMI).
    #[test]
    fn frc1_one_shot_wraps_and_restarts_on_load() {
        let mut s = System::new(&Image::default()).unwrap();
        s.write_periph(0x6000_0608, 0x80); // enabled, ÷1, edge, no reload
        s.write_periph(0x6000_0600, 100);
        assert_eq!(s.next_event(), 100);
        s.now = 100;
        s.service(100);
        assert!(s.frc1.int);
        s.now = 110;
        assert_eq!(s.read_frc(0, 4), 0x7f_fff6);
        s.write_periph(0x6000_0600, 50);
        assert_eq!(s.next_event(), 160);
    }
    /// A reset copy (the power-on state) takes the flash writes of the
    /// running chip and nothing else.
    #[test]
    fn keep_flash_of_takes_only_the_flash() {
        let pristine = Esp8266::new(&Image::default()).unwrap();
        let mut run = pristine.clone();
        run.sys.flash_erase(0x10_0000);
        run.sys.flash_program(0x10_0000, 0x5a);
        run.sys.dram[0] = 0x77;
        let mut reset = pristine.clone();
        reset.keep_flash_of(&run);
        assert_eq!(reset.sys.flash_byte(0x10_0000), Some(0x5a));
        assert_eq!(reset.sys.dram[0], pristine.sys.dram[0]);
        assert_eq!(pristine.sys.flash_byte(0x10_0000), Some(0xff));
    }
}
