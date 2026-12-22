//! PIC12F / PIC16F midrange parts as digital parts, from the `pic` crate.
//!
//! Same scheme as the other microcontrollers ([`super::mcu`], [`super::dspic`]):
//! the device runs ahead of the analog solution and forecasts its pin
//! changes (with oscillator-period resolution, so CCP PWM and USART edges
//! land exactly); an input change on a pin it does not drive makes it re-run
//! from the last committed snapshot. A speculation stops at every ADC sample;
//! the sample is then taken again from the analog voltages at that instant.

use super::{ChipDef, Console, Io, IoDrive, Logic, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};
use pic::{by_name, config_words, parse_hex, Drive, Pic};

/// Smallest and largest speculation window (instruction cycles).
const MIN_AHEAD: u64 = 64;
const MAX_AHEAD: u64 = 16_000;

/// Lowest operating supply (V) of the family, 2.0 V (PIC16F887 D001 at
/// FOSC ≤ 8 MHz, DS40001291H §17.1; PIC16LF87XA D001, DS39582C §17.1). The
/// chip is held below it (assumed). Used for every device: the PIC16F877A
/// itself is specified from 4.0 V, but the device data does not tell the F
/// and LF parts apart, and a 5 V part is let run at 3.3 V.
const MIN_VDD: f64 = 2.0;

/// Brown-out reset of a device: where its enable bits are and its VBOR (V,
/// typical).
enum Bor {
    /// BOREN (or BODEN) bit 6 of the configuration word, 1 = enabled.
    Bit6(f64),
    /// BOREN<1:0> bits 9:8 of CONFIG1 (11 and 10 enabled; 01, software
    /// control through SBOREN, taken as disabled; 00 disabled); VBOR 4.0 V
    /// with BOR4V (CONFIG2 bit 8) set, else this level.
    Bits98 { low: f64, bor4v: bool },
}

/// Per device (none: no BOR, or not checked). PIC16F877A: Register 14-1,
/// D005 VBOR 4.0 V (DS39582C). PIC16F628A: Register 14-1, D005 4.0 V
/// (DS40044G). PIC12F629/675: BODEN, D005 VBOD 2.1 V (DS41190G). PIC12F683:
/// BOREN<1:0>, VBOR 2.0–2.2 V (DS41211D Table 15-4). PIC16F887: BOREN<1:0>,
/// BOR4V 2.1 / 4.0 V (DS40001291H Registers 14-1 and 14-2, Table 17-4).
/// PIC16F84A has none (DS35007C). PIC16F628, 16F676, 16F72 and 16F73 were
/// not checked: no BOR is modelled for them.
fn brown_out_reset(name: &str) -> Option<Bor> {
    Some(match name {
        "PIC16F877A" | "PIC16F628A" => Bor::Bit6(4.0),
        "PIC12F629" | "PIC12F675" => Bor::Bit6(2.1),
        "PIC12F683" => Bor::Bits98 {
            low: 2.1,
            bor4v: false,
        },
        "PIC16F887" => Bor::Bits98 {
            low: 2.1,
            bor4v: true,
        },
        _ => return None,
    })
}

/// Brown-out level (V) set by the configuration words `config1` (0x2007)
/// and `config2` (0x2008, erased if absent), or 0 if the BOR is off.
fn bor_level(bor: &Bor, config1: u16, config2: u16) -> f64 {
    match *bor {
        Bor::Bit6(v) => {
            if config1 >> 6 & 1 == 1 {
                v
            } else {
                0.0
            }
        }
        Bor::Bits98 { low, bor4v } => match config1 >> 8 & 0b11 {
            0b11 | 0b10 if bor4v && config2 >> 8 & 1 == 1 => 4.0,
            0b11 | 0b10 => low,
            _ => 0.0,
        },
    }
}

/// Minimum MCLR Low pulse (s): TMCL (parameter 30) 2 µs at 5 V, -40 to
/// +85 °C: PIC16F877A DS39582C Table 17-5, PIC16F887 DS40001291H Table
/// 17-4, PIC16F628A DS40044G Table 17-7; used for the whole family.
const MIN_RESET_PULSE: f64 = 2e-6;

const PARAMS: [Param; 8] = [
    param(&["VDD", "VCC"], 5.0),
    param(&["FOSC", "CLOCK"], 4e6),
    param(&["TR"], 10e-9),
    // Output: about 25 mA at 0.6 V drop (VOL 0.6 V at 8.5 mA, typical curves).
    param(&["ROUT"], 40.0),
    // Weak pull-ups: about 250 µA at 5 V.
    param(&["RPULL"], 20e3),
    param(&["RIN"], 1e9),
    param(&["VIH"], f64::NAN),
    // A crystal on OSC1 / OSC2 (`PowerPins::osc`): it sets FOSC.
    param(&["XTAL"], f64::NAN),
];

/// Build PIC `name` (e.g. "PIC16F877A"), or `None` if it is not one.
pub fn build(
    name: &str,
    given: &ModelParams,
    firmware: Option<&str>,
) -> Option<Result<ChipDef, String>> {
    let data = by_name(name)?;
    Some(build_chip(data, given, firmware.unwrap_or("")))
}

fn build_chip(
    data: &'static pic::devices::DeviceData,
    given: &ModelParams,
    firmware: &str,
) -> Result<ChipDef, String> {
    let lname = data.name.to_ascii_lowercase();
    let [vdd, fosc, transition, rout, rpull, rin, vih, xtal] = read(&lname, &PARAMS, given)?;
    let fosc = if xtal.is_nan() { fosc } else { xtal };
    if !(vdd > 0.0 && fosc > 0.0 && transition >= 0.0 && rout > 0.0 && rpull > 0.0 && rin > 0.0) {
        return Err(format!(
            "{lname}: need VDD, FOSC, ROUT, RPULL, RIN > 0 and TR >= 0"
        ));
    }
    let empty = firmware.trim().is_empty();
    let image = if empty {
        Default::default()
    } else {
        parse_hex(firmware).map_err(|e| format!("firmware: {e}"))?
    };
    // The configuration word decides the BOR when the file has one.
    let [c1, c2] = if empty {
        [None; 2]
    } else {
        config_words(firmware).map_err(|e| format!("firmware: {e}"))?
    };
    let brown_out = match (brown_out_reset(data.name), c1) {
        (Some(b), Some(c1)) => MIN_VDD.max(bor_level(&b, c1, c2.unwrap_or(0x3FFF))),
        _ => MIN_VDD,
    };
    let mut d = Pic::new(data, &image, fosc);
    d.set_vdd(vdd);
    let pins = d
        .device()
        .pin_names()
        .into_iter()
        .map(|n| (n, PinKind::Io))
        .collect();
    // Schmitt trigger / TTL input buffers vary by pin; the ST levels are used
    // for all (VIL 0.2·VDD, VIH 0.8·VDD).
    let timing = Timing {
        vcc: vdd,
        vil: 0.2 * vdd,
        vih: if vih.is_nan() { 0.8 * vdd } else { vih },
        delay: 0.0,
        transition,
        rout,
        rin,
        rpull,
        ron: 100.0,
    };
    Ok(ChipDef {
        pins,
        logic: Box::new(Midrange::new(d, empty, brown_out)),
        timing,
    })
}

/// A PIC12F/16F in the circuit.
#[derive(Debug)]
pub struct Midrange {
    /// State at the last commit, consistent with every input seen so far.
    base: Pic,
    /// Run ahead of `base`; `None` before the first evaluation.
    spec: Option<Pic>,
    /// Instruction cycles per second.
    fcy: f64,
    /// Drives at `base` and the changes forecast since (cycle, pin, drive).
    base_drives: Vec<Drive>,
    forecast: Vec<(u64, usize, Drive)>,
    /// What the pins were told to drive before `base`'s cycle (Float at power-on and in reset).
    told: Vec<Drive>,
    known: Vec<bool>,
    connected: Vec<bool>,
    window: u64,
    last_surprise: u64,
    /// Serial bytes up to this cycle were given to the console.
    emitted: u64,
    /// No program, or the program stopped.
    halted: bool,
    /// No program.
    empty: bool,
    /// Console bytes to start at the next evaluation.
    inbox: Vec<u8>,
    /// Brown-out level (V).
    brown_out: f64,
}

fn io_drive(d: Drive) -> IoDrive {
    match d {
        Drive::Low => IoDrive::Low,
        Drive::High => IoDrive::High,
        Drive::PullUp => IoDrive::PullUp,
        Drive::Float => IoDrive::Float,
    }
}

impl Midrange {
    fn new(mut d: Pic, empty: bool, brown_out: f64) -> Self {
        d.stop_on_sample = true;
        let n = d.device().pins().len();
        Self {
            fcy: d.fcy(),
            base_drives: d.drives().to_vec(),
            told: vec![Drive::Float; n],
            base: d,
            spec: None,
            forecast: Vec::new(),
            known: vec![false; n],
            connected: vec![true; n],
            window: MAX_AHEAD,
            last_surprise: 0,
            emitted: 0,
            halted: empty,
            empty,
            inbox: Vec::new(),
            brown_out,
        }
    }

    fn cycle_at(&self, t: f64) -> u64 {
        (t * self.fcy).round().max(0.0) as u64
    }

    fn drive_at(&self, k: usize, cycle: u64) -> Drive {
        self.forecast
            .iter()
            .rev()
            .find(|e| e.1 == k && e.0 <= cycle)
            .map_or(self.base_drives[k], |e| e.2)
    }

    /// The level `k` would read if only the device's own drive set it.
    fn assumed(&self, k: usize, level: bool, cycle: u64) -> bool {
        match self.drive_at(k, cycle) {
            Drive::High => level,
            Drive::Low => !level,
            Drive::PullUp | Drive::Float => false,
        }
    }

    /// Run a copy of `base` ahead and fill `io` with the forecast from `base`'s cycle on, first
    /// what the pins drive then and were not told.
    fn speculate(&mut self, io: &mut Io<'_>) {
        let from = self.base.cycle();
        let mut spec = self.base.clone();
        let fosc = 4.0 * self.fcy;
        self.forecast = (0..self.told.len())
            .filter(|&k| self.told[k] != self.base_drives[k])
            .map(|k| (from, k, self.base_drives[k]))
            .collect();
        let mut changes: Vec<_> = self
            .forecast
            .iter()
            .map(|e| (e.0 as f64 / self.fcy, e.1, io_drive(e.2)))
            .collect();
        if self.halted {
            io.forecast = Some((from as f64 / self.fcy, changes));
            self.spec = Some(spec);
            return;
        }
        if spec.run(from + self.window).is_err() {
            self.halted = true;
        }
        let events = spec.take_events();
        changes.extend(
            events
                .iter()
                .map(|e| (e.time as f64 / fosc, e.pin, io_drive(e.drive))),
        );
        io.forecast = Some((from as f64 / self.fcy, changes));
        self.forecast
            .extend(events.iter().map(|e| (e.time / 4, e.pin, e.drive)));
        if !self.halted {
            io.wake = Some(spec.cycle() as f64 / self.fcy);
        }
        self.spec = Some(spec);
    }

    /// Run `d` to `cycle` (or a halt); ADC samples on the way keep the
    /// voltages of the snapshot.
    fn run_to(&mut self, d: &mut Pic, cycle: u64) {
        while d.cycle() < cycle && !self.halted {
            self.halted = d.run(cycle).is_err();
            d.take_sample_stop();
        }
    }

    /// Make `d` the committed state with the inputs in `io`.
    fn commit(&mut self, mut d: Pic, io: &Io<'_>) {
        // The new forecast replaces the old one from here on.
        let from = d.cycle();
        for &(_, k, drive) in self.forecast.iter().filter(|e| e.0 < from) {
            self.told[k] = drive;
        }
        for k in 0..self.known.len() {
            if self.connected[k] {
                self.known[k] = io.inputs[k];
                d.set_input(k, Some(io.inputs[k]));
            }
            d.set_analog(k, io.analog[k]);
        }
        if d.take_sample_stop() {
            d.resample();
        }
        // What the new inputs change at once (a pulled-up line read back).
        d.take_events();
        d.forget_serial(self.emitted);
        self.base_drives = d.drives().to_vec();
        self.base = d;
    }
}

impl Logic for Midrange {
    fn eval(&mut self, io: &mut Io<'_>) {
        let c = self.cycle_at(io.time);
        let Some(spec) = self.spec.take() else {
            let d = self.base.clone();
            self.commit(d, io);
            self.speculate(io);
            return;
        };
        let surprise = !self.inbox.is_empty()
            || (0..self.known.len()).any(|k| {
                self.connected[k]
                    && io.inputs[k] != self.known[k]
                    && !self.assumed(k, io.inputs[k], c)
            });
        if !surprise {
            self.known.copy_from_slice(io.inputs);
            if c < spec.cycle() || self.halted {
                self.spec = Some(spec);
                return;
            }
            self.commit(spec, io);
            self.window = (self.window * 2).min(MAX_AHEAD);
            self.speculate(io);
            return;
        }
        // Re-run from the snapshot to the change; the device sees an input
        // from the first cycle edge after it crossed.
        let c = (io.time * self.fcy - 1e-6).ceil().max(0.0) as u64;
        let mut d = self.base.clone();
        self.run_to(&mut d, c);
        // Console bytes start on the RX line from now.
        let inbox = std::mem::take(&mut self.inbox);
        d.send_serial(&inbox);
        self.window = (2 * c.saturating_sub(self.last_surprise)).clamp(MIN_AHEAD, MAX_AHEAD);
        self.last_surprise = c;
        self.commit(d, io);
        self.speculate(io);
    }

    fn unconnected(&mut self, k: usize) {
        if let Some(c) = self.connected.get_mut(k) {
            *c = false;
            self.base.set_input(k, None);
        }
    }

    fn min_supply(&self) -> Option<f64> {
        Some(self.brown_out)
    }

    fn min_reset_pulse(&self) -> f64 {
        MIN_RESET_PULSE
    }

    fn reset(&mut self, t: f64) -> f64 {
        let mut d = self.base.clone();
        self.run_to(&mut d, (t * self.fcy - 1e-6).ceil().max(0.0) as u64);
        // MCLR reset; the cycle count goes on.
        d.reset(false);
        d.take_events();
        self.base_drives = d.drives().to_vec();
        self.told.fill(Drive::Float);
        self.forecast.clear();
        self.halted = self.empty;
        self.spec = None;
        self.base = d;
        self.base.cycle() as f64 / self.fcy
    }

    fn console(&mut self) -> Option<&mut dyn Console> {
        Some(self)
    }
}

impl Console for Midrange {
    fn take_output(&mut self, t: f64) -> Vec<u8> {
        // Bytes up to `t` are final even if the speculation is re-run later.
        let c = self.cycle_at(t);
        let m = self.spec.as_ref().unwrap_or(&self.base);
        let out = m
            .serial_log()
            .iter()
            .filter(|s| s.0 >= self.emitted && s.0 < c)
            .map(|s| s.1)
            .collect();
        self.emitted = self.emitted.max(c);
        out
    }

    fn send(&mut self, bytes: &[u8]) {
        self.inbox.extend_from_slice(bytes);
    }

    fn resync(&mut self) -> bool {
        true
    }
}
