//! dsPIC30F2010 / dsPIC30F4013 as digital parts, from the `dspic` crate.
//!
//! Same scheme as the ATmega328P ([`super::mcu`]): the device runs ahead of
//! the analog solution and forecasts its pin changes; an input change on a
//! pin it does not drive makes it re-run from the last committed snapshot.
//! The motor-control PWM outputs are forecast at half-cycle resolution from
//! the PWM generator states. A speculation stops at every ADC sample; the
//! samples are then taken again from the analog voltages at that instant.

use super::{ChipDef, Io, IoDrive, Logic, PinKind, Timing};
use crate::devices::params::{p, read, ModelParams, Param};
use dspic::{Analog, Device, Dspic, DSPIC30F2010, DSPIC30F4013};

/// Smallest and largest speculation window (cycles).
const MIN_AHEAD: u64 = 64;
const MAX_AHEAD: u64 = 16_000;

/// Lowest operating supply (V): DC10 VDD 2.5–5.5 V, industrial
/// (dsPIC30F2010 DS70118J Table 22-4). The chip is held below it (assumed);
/// an enabled BOR in the firmware's FBORPOR word raises it (`bor_level`).
const MIN_VDD: f64 = 2.5;

/// Minimum MCLR Low pulse (s): SY10 TmcL 2 µs (dsPIC30F2010 DS70118J Table
/// 22-20; the same in DS70135G, dsPIC30F4011/4012, and in DS70138G Table
/// 23-20 for the dsPIC30F4013).
const MIN_RESET_PULSE: f64 = 2e-6;

const PARAMS: [Param; 8] = [
    p(&["VDD", "VCC"], 5.0),
    p(&["FCY", "CLOCK"], 24.576e6),
    p(&["TR"], 10e-9),
    p(&["ROUT"], 70.0),
    p(&["RPULL"], 1e12),
    p(&["RIN"], 1e9),
    p(&["VIH"], f64::NAN),
    // A crystal on OSC1 / OSC2 (`PowerPins::osc`): FCY then follows from it
    // and the firmware's FOSC configuration word (`crystal_fcy`).
    p(&["XTAL"], f64::NAN),
];

/// Address of the FOSC configuration word.
const FOSC_WORD: u32 = 0xF8_0000;
/// Address of the FBORPOR configuration word (DS70118J Table 19-8).
const FBORPOR_WORD: u32 = 0xF8_0004;

/// Brown-out level (V) from the FBORPOR word, or 0 if the BOR is off:
/// BOREN bit 7, 1 = enabled (DS70046E Register 24-2); BORV<1:0> bits 5:4,
/// VBOR from DS70118J Table 22-10 (BO10, midpoints): 10 2.65 V, 01 4.25 V,
/// 00 4.65 V; 11 is below the operating range (0: the minimum supply).
pub fn bor_level(fborpor: u16) -> f64 {
    if fborpor >> 7 & 1 == 0 {
        return 0.0;
    }
    match fborpor >> 4 & 0b11 {
        0b10 => 2.65,
        0b01 => 4.25,
        0b00 => 4.65,
        _ => 0.0,
    }
}

/// FCY from a crystal of `xtal` Hz and the FOSC configuration word `fosc`
/// (erased: 0xFFFF), or `None` if that word selects no primary oscillator.
/// DS70118J Table 19-2 and DS70054E Table 7-2: FOS<1:0> (bits 9:8) = 11
/// selects the primary oscillator, whose mode is FPR<3:0> (bits 3:0); the
/// EC and XT modes x101, x110, x111 use the PLL ×4, ×8, ×16 (erased: EC
/// w/PLL 16x), the others none. FCY = FOSC / 4 (DS70054E
/// Equation 7-1, postscaler 1). An EC mode is taken as the crystal's (the
/// pin is not simulated, so a crystal and an external clock are the same).
pub fn crystal_fcy(xtal: f64, fosc: u16) -> Option<f64> {
    if fosc >> 8 & 0b11 != 0b11 {
        return None;
    }
    let pll = match fosc & 0b0111 {
        0b101 => 4.0,
        0b110 => 8.0,
        0b111 => 16.0,
        _ => 1.0,
    };
    Some(xtal * pll / 4.0)
}

/// Build dsPIC `name`, or `None` if it is not one.
pub fn build(
    name: &str,
    given: &ModelParams,
    firmware: Option<&str>,
) -> Option<Result<ChipDef, String>> {
    let dev = [&DSPIC30F2010, &DSPIC30F4013]
        .into_iter()
        .find(|d| d.name.eq_ignore_ascii_case(name))?;
    Some(make(dev, given, firmware.unwrap_or("")))
}

/// Port pins of `dev` in the part's pin order: ports in order, bits ascending.
pub fn port_pins(dev: &Device) -> Vec<(char, u8)> {
    dev.ports
        .iter()
        .flat_map(|p| {
            (0..16)
                .filter(move |b| p.pins >> b & 1 == 1)
                .map(move |b| (p.name, b))
        })
        .collect()
}

fn make(dev: &'static Device, given: &ModelParams, firmware: &str) -> Result<ChipDef, String> {
    let lname = dev.name.to_ascii_lowercase();
    let [vdd, fcy, tr, rout, rpull, rin, vih, xtal] = read(&lname, &PARAMS, given)?;
    if !(vdd > 0.0 && fcy > 0.0 && tr >= 0.0 && rout > 0.0 && rpull > 0.0 && rin > 0.0) {
        return Err(format!(
            "{lname}: need VDD, FCY, ROUT, RPULL, RIN > 0 and TR >= 0"
        ));
    }
    let words = if firmware.trim().is_empty() {
        Default::default()
    } else {
        dspic::hex::parse(firmware).map_err(|e| format!("firmware: {e}"))?
    };
    let fosc = words.get(&FOSC_WORD).map_or(0xFFFF, |&w| w as u16);
    let fcy = if xtal.is_nan() {
        fcy
    } else {
        crystal_fcy(xtal, fosc).unwrap_or(fcy)
    };
    // FBORPOR in the file decides the BOR; the minimum supply otherwise.
    let brown_out = words
        .get(&FBORPOR_WORD)
        .map_or(MIN_VDD, |&w| MIN_VDD.max(bor_level(w as u16)));
    let mut d = Dspic::new(dev, &words, None);
    d.params.adc_vref = vdd;
    let pins = port_pins(dev)
        .iter()
        .map(|(p, b)| (format!("R{p}{b}"), PinKind::Io))
        .collect();
    // Datasheet I/O pins (Schmitt trigger buffers): VIL 0.2·VDD, VIH 0.8·VDD.
    let timing = Timing {
        vcc: vdd,
        vil: 0.2 * vdd,
        vih: if vih.is_nan() { 0.8 * vdd } else { vih },
        tpd: 0.0,
        tr,
        rout,
        rin,
        rpull,
        ron: 100.0,
    };
    Ok(ChipDef {
        pins,
        logic: Box::new(Pic::new(d, fcy, words.is_empty(), brown_out)),
        timing,
    })
}

/// A dsPIC in the circuit.
#[derive(Debug)]
pub struct Pic {
    /// State at the last commit, consistent with every input seen so far.
    base: Dspic,
    /// Run ahead of `base`; `None` before the first evaluation.
    spec: Option<Dspic>,
    clock: f64,
    pins: Vec<(char, u8)>,
    /// Drives at `base` (`None` = input) and the changes forecast since
    /// (cycle, pin, drive).
    base_drives: Vec<Option<bool>>,
    forecast: Vec<(u64, usize, Option<bool>)>,
    known: Vec<bool>,
    window: u64,
    last_surprise: u64,
    /// No program, or the program stopped (unknown opcode, BREAK, ...).
    halted: bool,
    /// No program.
    empty: bool,
    /// Brown-out level (V).
    brown_out: f64,
}

fn drive(level: Option<bool>) -> IoDrive {
    match level {
        Some(true) => IoDrive::High,
        Some(false) => IoDrive::Low,
        None => IoDrive::Float,
    }
}

impl Pic {
    fn new(mut d: Dspic, clock: f64, empty: bool, brown_out: f64) -> Self {
        d.stop_on_sample = true;
        let pins = port_pins(d.device());
        let n = pins.len();
        Self {
            base: d,
            spec: None,
            clock,
            pins,
            base_drives: vec![None; n],
            forecast: Vec::new(),
            known: vec![false; n],
            window: MAX_AHEAD,
            last_surprise: 0,
            halted: empty,
            empty,
            brown_out,
        }
    }

    fn index(&self, port: char, bit: u8) -> Option<usize> {
        self.pins.iter().position(|&p| p == (port, bit))
    }

    fn drive_at(&self, k: usize, cycle: u64) -> Option<bool> {
        self.forecast
            .iter()
            .rev()
            .find(|e| e.1 == k && e.0 <= cycle)
            .map_or(self.base_drives[k], |e| e.2)
    }

    /// Run a copy of `base` ahead and fill `io` with the forecast from
    /// `base`'s cycle on (`first`: also the levels at power-on).
    fn speculate(&mut self, io: &mut Io<'_>, first: bool) {
        let from = self.base.cycle();
        let mut spec = self.base.clone();
        if self.halted {
            io.forecast = Some((from as f64 / self.clock, Vec::new()));
            self.spec = Some(spec);
            return;
        }
        if spec.run(from + self.window).is_err() {
            self.halted = true;
        }
        let end = spec.cycle();
        let mut events: Vec<(i64, usize, Option<bool>)> = spec
            .take_pin_events()
            .into_iter()
            .filter_map(|e| Some((2 * e.cycle as i64, self.index(e.port, e.bit)?, e.level)))
            .collect();
        if self.base.device().mcpwm {
            // From one cycle back, so a change exactly at `from` shows.
            let t0 = from.saturating_sub(1);
            let lo = if first { 0 } else { 2 * from as i64 };
            for (b, edges) in spec
                .pwm_edges(t0, end.max(from + 1))
                .into_iter()
                .enumerate()
            {
                let Some(k) = self.index('E', b as u8) else {
                    continue;
                };
                if !pwm_owned(&spec, b as u8) {
                    continue;
                }
                let skip = usize::from(!first);
                events.extend(
                    edges
                        .into_iter()
                        .skip(skip)
                        .filter(|e| e.0 >= lo)
                        .map(|(t2, v)| (t2, k, Some(v))),
                );
            }
        }
        events.sort_by_key(|e| e.0);
        let clock2 = 2.0 * self.clock;
        let forecast = events
            .iter()
            .map(|&(t2, k, l)| (t2 as f64 / clock2, k, drive(l)))
            .collect();
        io.forecast = Some((from as f64 / self.clock, forecast));
        self.forecast = events
            .iter()
            .map(|&(t2, k, l)| (t2 as u64 / 2, k, l))
            .collect();
        if !self.halted {
            io.wake = Some(end as f64 / self.clock);
        }
        spec.trim_pwm_log(end.saturating_sub(1));
        self.spec = Some(spec);
    }

    /// Run `d` to `cycle` (or a halt); ADC samples on the way keep the
    /// voltages of the snapshot.
    fn run_to(&mut self, d: &mut Dspic, cycle: u64) {
        while d.cycle() < cycle && !self.halted {
            self.halted = d.run(cycle).is_err();
            d.take_sample_stop();
        }
    }

    /// Make `d` the committed state with the inputs in `io`.
    fn commit(&mut self, mut d: Dspic, io: &Io<'_>) {
        for k in 0..self.pins.len() {
            self.base_drives[k] = self.drive_at(k, d.cycle());
            let (port, bit) = self.pins[k];
            self.known[k] = io.inputs[k];
            d.set_input(port, bit, io.inputs[k]).expect("port");
            if port == 'B' {
                d.analog[usize::from(bit)] = Analog::Volts(io.analog[k]);
            }
        }
        if d.take_sample_stop() {
            d.resample();
        }
        d.take_pin_events();
        let c = d.cycle();
        d.trim_pwm_log(c.saturating_sub(1));
        self.forecast.clear();
        self.base = d;
    }
}

/// PWM output `bit` of port E is enabled (PWMCON1 PENxH / PENxL).
fn pwm_owned(d: &Dspic, bit: u8) -> bool {
    let pwmcon1 = d.m[0x1C8 / 2];
    (pwmcon1 >> (u16::from(bit / 2) + if bit & 1 == 1 { 4 } else { 0 })) & 1 == 1
}

impl Logic for Pic {
    fn eval(&mut self, io: &mut Io<'_>) {
        let c = (io.t * self.clock).round().max(0.0) as u64;
        let Some(spec) = self.spec.take() else {
            let d = self.base.clone();
            self.commit(d, io);
            self.speculate(io, true);
            return;
        };
        let surprise = (0..self.pins.len()).any(|k| {
            io.inputs[k] != self.known[k] && self.drive_at(k, c).map_or(true, |l| l != io.inputs[k])
        });
        if !surprise {
            self.known.copy_from_slice(io.inputs);
            if c < spec.cycle() || self.halted {
                self.spec = Some(spec);
                return;
            }
            self.commit(spec, io);
            self.window = (self.window * 2).min(MAX_AHEAD);
            self.speculate(io, false);
            return;
        }
        // Re-run from the snapshot to the change; the device sees an input
        // from the first cycle edge after it crossed.
        let c = (io.t * self.clock - 1e-6).ceil().max(0.0) as u64;
        let mut d = self.base.clone();
        self.run_to(&mut d, c);
        self.window = (2 * c.saturating_sub(self.last_surprise)).clamp(MIN_AHEAD, MAX_AHEAD);
        self.last_surprise = c;
        // Pin changes up to the commit point stand as forecast; keep them
        // as the drives at the snapshot.
        self.commit(d, io);
        self.speculate(io, false);
    }

    fn min_supply(&self) -> Option<f64> {
        Some(self.brown_out)
    }

    fn min_reset_pulse(&self) -> f64 {
        MIN_RESET_PULSE
    }

    fn reset(&mut self, t: f64) -> f64 {
        let mut d = self.base.clone();
        self.run_to(&mut d, (t * self.clock - 1e-6).ceil().max(0.0) as u64);
        // The core's reset also restarts its cycle count.
        d.reset();
        d.take_pin_events();
        d.pwm_log.clear();
        self.base_drives.fill(None);
        self.forecast.clear();
        self.halted = self.empty;
        self.spec = None;
        self.base = d;
        self.base.cycle() as f64 / self.clock
    }
}

#[cfg(test)]
mod tests {
    use super::crystal_fcy;

    #[test]
    fn crystal_fcy_follows_the_fosc_word() {
        // Erased: EC w/PLL 16x. 6.144 MHz gives the part's default 24.576 MIPS.
        assert_eq!(crystal_fcy(6.144e6, 0xFFFF), Some(24.576e6));
        // FOS = 11 with XT w/PLL 4x, XT w/PLL 8x, XT, HS.
        assert_eq!(crystal_fcy(8e6, 0xC305), Some(8e6));
        assert_eq!(crystal_fcy(8e6, 0xC306), Some(16e6));
        assert_eq!(crystal_fcy(8e6, 0xC304), Some(2e6));
        assert_eq!(crystal_fcy(20e6, 0xC302), Some(5e6));
        // FOS = 01 (FRC): the crystal is not the clock.
        assert_eq!(crystal_fcy(8e6, 0xC107), None);
    }
}
