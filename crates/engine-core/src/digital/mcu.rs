//! Microcontrollers as digital parts: the ATmega328P from the `avr` crate.
//!
//! The device runs ahead of the analog solution ("speculation") and
//! forecasts its pin changes at their exact cycle times. While it runs
//! ahead it assumes each push-pull output reads back the level it drives
//! and every other input keeps its level. When an input changes in a way
//! the speculation did not assume, the device re-runs from the last
//! committed snapshot to the time of the change, takes the new level and
//! forecasts again. Speculation also stops at every ADC sample point, so
//! conversions read the analog voltage at that instant.
//!
//! The speculation window adapts: twice the time since the last surprise,
//! between [`MIN_AHEAD`] and [`MAX_AHEAD`] cycles, so re-running costs at
//! most about as much as the simulation itself.

use super::{Burst, ChipDef, Console, Io, IoDrive, Logic, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};
use avr::{Atmega328p, Drive, PinEvent, Stop};

/// Smallest and largest speculation window (cycles).
const MIN_AHEAD: u64 = 64;
const MAX_AHEAD: u64 = 16_000;

/// Port pins in the order of the part's pins: PB0–7, PC0–5, PD0–7.
const PORT_PINS: [(u8, u8); 22] = {
    let mut out = [(0, 0); 22];
    let mut k = 0;
    while k < 22 {
        out[k] = match k {
            0..=7 => (0, k as u8),
            8..=13 => (1, k as u8 - 8),
            _ => (2, k as u8 - 14),
        };
        k += 1;
    }
    out
};

/// The SPI's clock and data as `Io` pins: PB5 and PB3.
const SPI_LINK: (usize, usize) = (5, 3);

/// Analog input of the AREF pin (after the 22 port pins), then the
/// analog-only ADC6 and ADC7 of the TQFP/QFN packages.
const AREF: usize = 22;
const ADC6: usize = 23;

/// Lowest operating supply (V): 1.8–5.5 V (Atmel-42735B, ATmega328P
/// datasheet 11/2016, features page). With the BOD off the chip is held
/// below it (assumed); an enabled BOD raises the level (`bod_level`).
const MIN_VCC: f64 = 1.8;
/// Minimum RESET pulse width (s): tRST 2.5 µs (Atmel-42735B §32.5, Table
/// 32-7; printed in the Max column, used as the guaranteed width).
const MIN_RESET_PULSE: f64 = 2.5e-6;
/// MCUSR external reset flag (EXTRF).
const EXTRF: u8 = 0x02;

const PARAMS: [Param; 9] = [
    param(&["VCC"], 5.0),
    param(&["CLOCK", "F_CPU", "FCPU"], 16e6),
    param(&["TR"], 10e-9),
    param(&["ROUT"], 30.0),
    param(&["RPULL"], 35e3),
    param(&["RIN"], 1e9),
    param(&["VIH"], f64::NAN),
    // A crystal on XTAL1 / XTAL2 (`PowerPins::osc`): it sets the clock
    // (assumed fuses: crystal oscillator, CKDIV8 off).
    param(&["XTAL"], f64::NAN),
    // Brown-out detector level (V; 0 = off), when the firmware has no fuses.
    param(&["BOD"], 0.0),
];

/// Address of the fuse bytes (low, high, extended) in an avr-gcc HEX file
/// that keeps the ELF `.fuse` section (avr-libc `__fuse_t` order).
const FUSES: usize = 0x82_0000;

/// Brown-out level from the extended fuse's BODLEVEL<2:0> (bits 2:0), VBOT
/// typical (Atmel-42735B Table 31-5 and Table 32-8): 111 off (0), 110
/// 1.8 V, 101 2.7 V, 100 4.3 V; the reserved codes are taken as off.
fn bod_level(efuse: u8) -> f64 {
    match efuse & 0b111 {
        0b110 => 1.8,
        0b101 => 2.7,
        0b100 => 4.3,
        _ => 0.0,
    }
}

/// Build microcontroller `name`, or `None` if it is not one.
pub fn build(
    name: &str,
    given: &ModelParams,
    firmware: Option<&str>,
) -> Option<Result<ChipDef, String>> {
    // "atmega328p-au": the TQFP package, with the analog-only ADC6 and ADC7.
    let tqfp = name.eq_ignore_ascii_case("atmega328p-au");
    if !tqfp && !name.eq_ignore_ascii_case("atmega328p") {
        return None;
    }
    Some(atmega328p(given, firmware.unwrap_or(""), tqfp))
}

fn atmega328p(given: &ModelParams, firmware: &str, tqfp: bool) -> Result<ChipDef, String> {
    let [vcc, clock, transition, rout, rpull, rin, vih, xtal, bod] =
        read("atmega328p", &PARAMS, given)?;
    let clock = if xtal.is_nan() { clock } else { xtal };
    if !(vcc > 0.0 && clock > 0.0 && transition >= 0.0 && rout > 0.0 && rpull > 0.0 && rin > 0.0) {
        return Err("atmega328p: need VCC, CLOCK, ROUT, RPULL, RIN > 0 and TR >= 0".into());
    }
    let mut image = if firmware.trim().is_empty() {
        Vec::new()
    } else {
        avr::hex::parse(firmware).map_err(|e| format!("firmware: {e}"))?
    };
    // Fuses in the file decide the brown-out level; the setting otherwise.
    let bod = match image.get(FUSES + 2) {
        Some(&efuse) => bod_level(efuse),
        None => bod,
    };
    if image.len() > FUSES {
        // Drop the fuse (and EEPROM) sections above the flash.
        let flash_end = image[..0x80_0000]
            .iter()
            .rposition(|&b| b != 0xFF)
            .map_or(0, |k| k + 1);
        image.truncate(flash_end);
    }
    let mcu = Atmega328p::new(&image, clock)?;
    let mut pins: Vec<(String, PinKind)> = PORT_PINS
        .iter()
        .map(|&(port, bit)| {
            (
                format!("P{}{bit}", ["B", "C", "D"][port as usize]),
                PinKind::Io,
            )
        })
        .collect();
    pins.push(("AREF".into(), PinKind::AnalogIn));
    if tqfp {
        pins.push(("ADC6".into(), PinKind::AnalogIn));
        pins.push(("ADC7".into(), PinKind::AnalogIn));
    }
    // Datasheet 28.2: VIL 0.3·VCC, VIH 0.6·VCC (VCC 2.4–5.5 V).
    let timing = Timing {
        vcc,
        vil: 0.3 * vcc,
        vih: if vih.is_nan() { 0.6 * vcc } else { vih },
        delay: 0.0,
        transition,
        rout,
        rin,
        rpull,
        ron: 100.0,
    };
    Ok(ChipDef {
        pins,
        logic: Box::new(Avr::new(mcu, MIN_VCC.max(bod))),
        timing,
    })
}

/// An ATmega328P in the circuit.
#[derive(Debug)]
pub struct Avr {
    /// State at the last commit, consistent with every input seen so far.
    base: Atmega328p,
    /// Run ahead of `base`; `None` before the first evaluation.
    spec: Option<Atmega328p>,
    /// Drives at `base` and the changes forecast since (cycle order).
    base_drives: [Drive; avr::PINS],
    forecast: Vec<PinEvent>,
    /// Input levels last told to the device (by port pin index).
    known: [bool; 22],
    connected: [bool; 22],
    window: u64,
    last_surprise: u64,
    /// Serial bytes up to this cycle were given to the console.
    emitted: u64,
    /// Brown-out level (V): the BOD level, or the minimum supply if lower.
    brown_out: f64,
    /// The SPI's pins are a link for bursts, and whether `base` is yet to hear it.
    link: bool,
    link_changed: bool,
}

fn io_drive(d: Drive) -> IoDrive {
    match d {
        Drive::Low => IoDrive::Low,
        Drive::High => IoDrive::High,
        Drive::PullUp => IoDrive::PullUp,
        Drive::Float => IoDrive::Float,
    }
}

fn avr_pin(k: usize) -> u8 {
    let (port, bit) = PORT_PINS[k];
    avr::pin(port.into(), bit.into())
}

impl Avr {
    fn new(mut mcu: Atmega328p, brown_out: f64) -> Self {
        mcu.stop_on_sample = true;
        Self {
            base_drives: *mcu.drives(),
            base: mcu,
            spec: None,
            forecast: Vec::new(),
            known: [false; 22],
            connected: [true; 22],
            window: MAX_AHEAD,
            last_surprise: 0,
            emitted: 0,
            brown_out,
            link: false,
            link_changed: false,
        }
    }

    /// Cycle at time `t` (rounded: wakes come from exact cycle times).
    fn cycle_at(&self, t: f64) -> u64 {
        (t * self.base.clock()).round().max(0.0) as u64
    }

    /// What the forecast says pin `p` drives at `cycle`.
    fn drive_at(&self, p: u8, cycle: u64) -> Drive {
        // In cycle order, and thousands long during a transfer.
        let past = self.forecast.partition_point(|e| e.cycle <= cycle);
        self.forecast[..past]
            .iter()
            .rev()
            .find(|e| e.pin == p)
            .map_or(self.base_drives[p as usize], |e| e.drive)
    }

    /// Would the speculation have assumed level `high` on port pin `k`?
    fn assumed(&self, k: usize, high: bool, cycle: u64) -> bool {
        match self.drive_at(avr_pin(k), cycle) {
            Drive::Low => !high,
            Drive::High => high,
            _ => high == self.known[k],
        }
    }

    /// Run `m` to `until` with the speculation's assumptions; returns the
    /// pin events and whether it stopped early at an ADC sample point.
    fn run(&self, m: &mut Atmega328p, until: u64) -> (Vec<PinEvent>, bool) {
        let mut events = Vec::new();
        loop {
            match m.run(until) {
                Stop::Pins => {
                    for e in m.take_events() {
                        let k = PORT_PINS
                            .iter()
                            .position(|&(port, bit)| avr::pin(port.into(), bit.into()) == e.pin);
                        let readback = match (e.drive, k.map(|k| self.connected[k])) {
                            (Drive::Low, _) => Some(false),
                            (Drive::High, _) => Some(true),
                            (Drive::PullUp, Some(false)) => Some(true),
                            _ => None,
                        };
                        if let Some(level) = readback {
                            m.set_pin(e.pin, level);
                        }
                        events.push(e);
                    }
                }
                Stop::Sample(_) => return (events, true),
                Stop::Time | Stop::Break => return (events, false),
            }
        }
    }

    /// Speculate from `base` and fill `io` with the forecast: `late`
    /// (changes at or after `from` already known: what the inputs caused
    /// at once, and what a re-run passed) and every change after `base`.
    fn speculate(&mut self, io: &mut Io<'_>, from: u64, late: Vec<PinEvent>) {
        let mut spec = self.base.clone();
        let until = self.base.cycle() + self.window;
        let (events, sampled) = self.run(&mut spec, until);
        let clock = self.base.clock();
        let seconds = |cycles: u64| cycles as f64 / clock;
        let bursts = spec.take_bursts();
        let bursts = bursts.iter().map(|b| Burst {
            at: seconds(b.cycle),
            first: seconds(b.first),
            period: seconds(b.period),
            bits: [b.byte].into(),
            count: 8,
            pins: SPI_LINK,
        });
        io.bursts = Some((seconds(from), bursts.collect()));
        // All of them are news, also one at `from` itself (the first instruction's).
        let events: Vec<PinEvent> = late.into_iter().chain(events).collect();
        let forecast = events
            .iter()
            .filter_map(|e| {
                let k = (0..22).find(|&k| avr_pin(k) == e.pin)?;
                Some((e.cycle as f64 / clock, k, io_drive(e.drive)))
            })
            .collect();
        // Changes queued up to `from` stand; `late` comes on top of them.
        io.forecast = Some(((from + 1) as f64 / clock, forecast));
        self.forecast = events;
        if sampled || !spec.halted() {
            io.wake = Some(spec.cycle() as f64 / clock);
        }
        self.spec = Some(spec);
    }

    /// Make `m` the committed state, with the inputs in `io`; returns what
    /// the inputs changed at once (an SPI or TWI slave answering an edge).
    #[must_use]
    fn commit(&mut self, mut m: Atmega328p, io: &Io<'_>) -> Vec<PinEvent> {
        // Drives before the inputs take effect; what they change follows.
        self.base_drives = *m.drives();
        for k in 0..22 {
            if self.connected[k] {
                self.known[k] = io.inputs[k];
                m.set_pin(avr_pin(k), io.inputs[k]);
            }
        }
        for ch in 0..6 {
            m.analog[ch] = io.analog[8 + ch];
        }
        for (k, a) in m.analog[6..8].iter_mut().enumerate() {
            *a = io.analog.get(ADC6 + k).copied().unwrap_or(0.0);
        }
        m.aref = io.analog[AREF];
        let now = m.take_events();
        self.forecast.clear();
        m.take_bursts();
        if std::mem::take(&mut self.link_changed) {
            m.set_spi_link(self.link);
        }
        m.forget_serial(self.emitted);
        self.base = m;
        now
    }
}

impl Logic for Avr {
    fn eval(&mut self, io: &mut Io<'_>) {
        let c = self.cycle_at(io.time);
        let Some(end) = self.spec.as_ref().map(Atmega328p::cycle) else {
            // First evaluation (power-on or after a reset): with the inputs seen now.
            let (m, from) = (self.base.clone(), self.base.cycle());
            let now = self.commit(m, io);
            self.speculate(io, from, now);
            return;
        };
        let news = |k: usize| {
            self.connected[k] && io.inputs[k] != self.known[k] && !self.assumed(k, io.inputs[k], c)
        };
        let surprise = self.link_changed || (0..22).any(news);
        if !surprise {
            for k in 0..22 {
                self.known[k] = io.inputs[k];
            }
            if c < end {
                return; // an expected read-back: keep going
            }
            let spec = self.spec.take().expect("it has an end");
            // The speculation's end (or an ADC sample point): commit it.
            let from = end;
            let now = self.commit(spec, io);
            self.window = (self.window * 2).min(MAX_AHEAD);
            self.speculate(io, from, now);
            return;
        }
        // Re-run from the snapshot to the change (the forecast up to it
        // stands), take the new inputs and forecast again. The device sees
        // an input on the first cycle edge after it crossed (never before
        // the drive change that caused it, e.g. its own release of a
        // pulled-up line).
        let c = (io.time * self.base.clock() - 1e-6).ceil().max(0.0) as u64;
        let mut m = self.base.clone();
        let (mut late, _) = self.run(&mut m, c);
        late.retain(|e| e.cycle > c);
        self.window = (2 * c.saturating_sub(self.last_surprise)).clamp(MIN_AHEAD, MAX_AHEAD);
        self.last_surprise = c;
        let mut now = self.commit(m, io);
        now.extend(late);
        self.speculate(io, c, now);
    }

    fn min_supply(&self) -> Option<f64> {
        Some(self.brown_out)
    }

    fn min_reset_pulse(&self) -> f64 {
        MIN_RESET_PULSE
    }

    fn reset(&mut self, t: f64) -> f64 {
        let c = (t * self.base.clock() - 1e-6).ceil().max(0.0) as u64;
        let mut m = self.base.clone();
        let _ = self.run(&mut m, c);
        m.reset(EXTRF);
        m.update_drives();
        m.take_events();
        self.base_drives = *m.drives();
        self.forecast.clear();
        self.spec = None;
        self.base = m;
        self.base.cycle() as f64 / self.base.clock()
    }

    fn unconnected(&mut self, k: usize) {
        if k < 22 {
            self.connected[k] = false;
        }
        if avr_pin(k.min(21)) == avr::pin(2, 0) {
            self.base.set_rx_unconnected(true);
        }
    }

    fn set_links(&mut self, links: &[(usize, usize)]) {
        self.link = links.contains(&SPI_LINK);
        self.link_changed = true;
    }

    fn console(&mut self) -> Option<&mut dyn Console> {
        Some(self)
    }
}

impl Console for Avr {
    fn take_output(&mut self, t: f64) -> Vec<u8> {
        // Bytes up to `t` are final even if the speculation is re-run later.
        let c = self.cycle_at(t);
        let m = self.spec.as_ref().unwrap_or(&self.base);
        let out = m
            .serial_log()
            .iter()
            .filter(|s| s.0 > self.emitted && s.0 <= c)
            .map(|s| s.1)
            .collect();
        self.emitted = self.emitted.max(c);
        out
    }

    fn send(&mut self, bytes: &[u8]) {
        // Both: the speculation may be committed or thrown away.
        self.base.send_serial(bytes);
        if let Some(spec) = self.spec.as_mut() {
            spec.send_serial(bytes);
        }
    }
}
