//! Mixed-signal transient: the analog [`Transient`] plus the digital parts,
//! coupled through pin bridges (see the [module docs](super)).

use std::collections::VecDeque;

use super::{build, Io, IoDrive, Logic, PinKind, Timing};
use crate::analysis::transient::{Probes, TranParams, Transient};
use crate::circuit::Circuit;
use crate::devices::Driver;
use crate::error::EngineError;
use crate::netlist::{crystal_across, flatten, is_ground, ElementSpec, Netlist, PowerPins};

/// Most output changes (each followed by an operating-point solve) while
/// digital outputs settle at t = 0 (a ring oscillator never settles; it starts from the last).
const MAX_SETTLE: usize = 64;

/// Hysteresis of the brown-out level (V; assumed), so ripple near it does
/// not chatter.
const BROWN_OUT_HYSTERESIS: f64 = 0.1;

/// A microcontroller's reset and supply pins ([`PowerPins`]) and whether
/// they hold it in reset.
#[derive(Debug)]
struct Power {
    /// Unknown index of the RESET pin's node, if wired (`Some(None)`: ground).
    reset: Option<Option<usize>>,
    /// Unknown index of the chip-enable pin's node, if wired.
    enable: Option<Option<usize>>,
    /// Unknown indices of the VDD and VSS nodes, if VDD is wired.
    supply: Option<(Option<usize>, Option<usize>)>,
    /// Brown-out level of `VDD − VSS` (V).
    min: f64,
    /// RESET reads High.
    released: bool,
    /// The enable pin reads High.
    enabled: bool,
    /// Shortest Low on RESET or enable that resets the chip (s).
    pulse: f64,
    /// RESET or enable is Low since this time (s), not yet long enough.
    low_since: Option<f64>,
    /// When that Low becomes a reset (s), if it lasts.
    due: Option<f64>,
    /// `due`, still to be queued.
    pending: Option<f64>,
    /// RESET or enable has been Low for at least `pulse`.
    asserted: bool,
    /// The supply is above the brown-out level.
    powered: bool,
    /// The chip is held in reset (its pins float).
    held: bool,
    /// Chip time the chip resumes from when released (s).
    resume: f64,
    /// Chip time = circuit time − `offset` (s): the chip's clock stops while held.
    offset: f64,
    /// The latest wake asked for: (circuit time, chip time).
    wake: (f64, f64),
    /// Serial bytes sent before the latest reset and not yet taken.
    serial: Vec<u8>,
}

impl Power {
    /// What the pins ask for: held in reset.
    fn holds(&self) -> bool {
        self.asserted || !self.powered
    }
}

/// A digital part placed in the circuit.
#[derive(Debug)]
struct Chip {
    id: String,
    logic: Box<dyn Logic>,
    timing: Timing,
    /// Unknown index of each logic input's node (`None` = ground).
    ins: Vec<Option<usize>>,
    levels: Vec<bool>,
    prev: Vec<bool>,
    analog_ins: Vec<Option<usize>>,
    analog: Vec<f64>,
    /// Latest values the chip produced (scheduled, maybe not yet applied).
    outs: Vec<Option<bool>>,
    /// Driver input slot and node of each logic output.
    /// Per output pin: driver slot and node (`None`: not connected).
    out_pins: Vec<Option<(usize, Option<usize>)>>,
    analog_out: Vec<f64>,
    analog_pins: Vec<Option<(usize, Option<usize>)>>,
    switches: Vec<bool>,
    /// Per analog switch: its input slot (`None`: an end not connected).
    switch_slots: Vec<Option<usize>>,
    /// Driver and pull-up driver slots and node of each `Io` pin (`None`:
    /// not connected).
    io_pins: Vec<Option<(usize, usize, Option<usize>)>>,
    /// Pending self-wake time.
    wake: Option<f64>,
    /// Inputs changed since the last evaluation.
    dirty: bool,
    /// When the latest input change crossed its threshold (s).
    crossed: f64,
    /// Reset and supply pins, if any is wired.
    power: Option<Power>,
}

impl Chip {
    /// VDD and VSS nodes, if the chip's drivers follow them.
    fn rails(&self) -> Option<(Option<usize>, Option<usize>)> {
        let power = self.power.as_ref().filter(|_| !self.logic.regulated());
        power.and_then(|p| p.supply)
    }
}

/// A scheduled change.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Change {
    Out(usize, usize, Option<bool>),
    Analog(usize, usize, f64),
    Switch(usize, usize, bool),
    Io(usize, usize, IoDrive),
    Wake(usize),
    /// A Low on a chip's reset or enable pin has lasted its minimum pulse.
    Reset(usize),
}

/// A digital part between building and placing: its power-on outputs.
struct Plan {
    id: String,
    def: super::ChipDef,
    pins: Vec<String>,
    outs: Vec<Option<bool>>,
    analog_out: Vec<f64>,
    switches: Vec<bool>,
    wake: Option<f64>,
    forecast: Vec<(f64, usize, IoDrive)>,
    power: PowerPins,
    /// The chip's brown-out level, if it has reset and supply pins.
    min_supply: Option<f64>,
    /// The chip's minimum reset pulse (s).
    pulse: f64,
}

/// A transient run with digital parts.
#[derive(Debug)]
pub struct Mixed {
    circuit: Circuit,
    tran: Transient,
    chips: Vec<Chip>,
    /// Pending changes, ordered by time then by when they were scheduled.
    queue: VecDeque<(f64, u64, Change)>,
    seq: u64,
    /// The previous accepted point, to interpolate threshold crossings.
    last: (f64, Vec<f64>),
    /// Logic input bridges: (part id, pin name, device id).
    inputs: Vec<(String, String, String)>,
}

/// Bridge element id for pin `pin` of chip `chip`.
fn bridge(chip: &str, pin: &str) -> String {
    format!("{chip}:{pin}")
}

/// Pull-up driver id of `Io` pin `pin`.
fn pull_up(chip: &str, pin: &str) -> String {
    format!("{chip}:{pin}:pu")
}

impl Mixed {
    /// Compile `netlist` (digital parts become bridges), solve the operating
    /// point with the digital outputs settled, and get ready to step.
    pub fn new(netlist: &Netlist, p: &TranParams) -> Result<Self, EngineError> {
        let mut analog = Vec::new();
        let mut plans = Vec::new();
        let mut inputs = Vec::new();
        let flat = flatten(&netlist.elements)?;
        for e in flat.iter().cloned() {
            let ElementSpec::Logic {
                id,
                chip,
                pins,
                mut model,
                firmware,
                power,
                tolerant,
            } = e
            else {
                analog.push(e);
                continue;
            };
            let invalid = |reason: String| EngineError::InvalidParameter {
                id: id.clone(),
                reason,
            };
            if let Some((_, f)) = power.osc.as_ref().and_then(|o| crystal_across(&flat, o)) {
                model.insert("XTAL".into(), f);
            }
            let mut def = build(&chip, &model, firmware.as_deref()).map_err(invalid)?;
            if pins.len() != def.pins.len() {
                return Err(invalid(format!(
                    "{chip} has {} pins, {} connected",
                    def.pins.len(),
                    pins.len()
                )));
            }
            let (min_supply, pulse) = (def.logic.min_supply(), def.logic.min_reset_pulse());
            if min_supply.is_none() && power.controls() {
                return Err(invalid(format!("{chip} has no reset or supply pins")));
            }
            if power.vss.is_some() && power.vdd.is_none() {
                return Err(invalid("VSS wired without VDD".into()));
            }
            // Power-on outputs: evaluate with every input Low.
            let count = |k: PinKind| def.pins.iter().filter(|p| p.1 == k).count();
            let n_io = count(PinKind::Io);
            let n_in = count(PinKind::In) + n_io;
            let n_switch = def
                .pins
                .iter()
                .filter(|p| matches!(p.1, PinKind::Switch(_)))
                .count()
                / 2;
            let mut outs = vec![None; count(PinKind::Out)];
            let mut analog_out = vec![0.0; count(PinKind::AnalogOut)];
            let mut switches = vec![false; n_switch];
            let levels = vec![false; n_in];
            let analog_in = vec![0.0; count(PinKind::AnalogIn) + n_io];
            let mut io = Io {
                t: 0.0,
                inputs: &levels,
                prev: &levels,
                analog: &analog_in,
                outputs: &mut outs,
                analog_out: &mut analog_out,
                switches: &mut switches,
                wake: None,
                forecast: None,
            };
            let mut k_io = 0;
            for ((_, kind), net) in def.pins.iter().zip(&pins) {
                if *kind == PinKind::Io {
                    if net.is_empty() {
                        def.logic.unconnected(k_io);
                    }
                    k_io += 1;
                }
            }
            def.logic.eval(&mut io);
            let wake = io.wake;
            let forecast = io.forecast.take().map(|f| f.1).unwrap_or_default();

            let t = def.timing;
            // With a supply, drivers drive fractions of its rails and every
            // pin's current flows through VDD and VSS (not a regulated chip's).
            let rails = power
                .vdd
                .as_ref()
                .filter(|_| !def.logic.regulated())
                .map(|hi| [hi.clone(), power.vss.clone().unwrap_or_else(|| "0".into())]);
            let unit = if rails.is_some() { t.vcc } else { 1.0 };
            for (name, n) in [("RESET", &power.reset), ("ENABLE", &power.enable)] {
                if let Some(n) = n {
                    analog.push(ElementSpec::LogicInput {
                        id: bridge(&id, name),
                        node: n.clone(),
                        rin: t.rin,
                        vcc: t.vcc,
                        rails: rails.clone(),
                        tolerant: tolerant.as_ref().is_some_and(|t| t.pin(usize::MAX)),
                    });
                }
            }
            let (mut o, mut a) = (0, 0);
            let mut switch_ends: Vec<Vec<String>> = vec![Vec::new(); n_switch];
            for (k, ((name, kind), node)) in def.pins.iter().zip(&pins).enumerate() {
                if node.is_empty() {
                    // Not connected: no load, no driver (but its output keeps its place).
                    match kind {
                        PinKind::Out => o += 1,
                        PinKind::AnalogOut => a += 1,
                        _ => {}
                    }
                    continue;
                }
                let chip_id = id.clone();
                let pu = pull_up(&id, name);
                let id = bridge(&id, name);
                let input = |id| ElementSpec::LogicInput {
                    id,
                    node: node.clone(),
                    rin: t.rin,
                    vcc: t.vcc,
                    rails: rails.clone(),
                    tolerant: tolerant.as_ref().is_some_and(|t| t.pin(k)),
                };
                let driver = |id, volts: f64, on| ElementSpec::Driver {
                    id,
                    node: node.clone(),
                    rout: t.rout,
                    volts: volts / unit,
                    on,
                    rails: rails.clone(),
                };
                if matches!(kind, PinKind::Io | PinKind::In | PinKind::AnalogIn) {
                    let device = if *kind == PinKind::Io {
                        format!("{id}:in")
                    } else {
                        id.clone()
                    };
                    inputs.push((chip_id.clone(), name.clone(), device));
                }
                if *kind == PinKind::Io {
                    analog.push(input(format!("{id}:in")));
                    analog.push(driver(id, 0.0, false));
                    analog.push(ElementSpec::Driver {
                        id: pu,
                        node: node.clone(),
                        rout: t.rpull,
                        volts: t.vcc / unit,
                        on: false,
                        rails: rails.clone(),
                    });
                    continue;
                }
                match kind {
                    PinKind::In | PinKind::AnalogIn => analog.push(input(id)),
                    PinKind::Out => {
                        let v = outs[o];
                        analog.push(driver(
                            id,
                            if v == Some(true) { t.vcc } else { 0.0 },
                            v.is_some(),
                        ));
                        o += 1;
                    }
                    PinKind::AnalogOut => {
                        analog.push(driver(id, analog_out[a], true));
                        a += 1;
                    }
                    PinKind::Switch(k) => switch_ends[*k].push(node.clone()),
                    PinKind::Io => unreachable!("handled above"),
                }
            }
            for (k, ends) in switch_ends.into_iter().enumerate() {
                // A switch with an open end carries no current: leave it out.
                if ends.len() < 2 {
                    continue;
                }
                analog.push(ElementSpec::Switch {
                    id: bridge(&id, &format!("SW{k}")),
                    a: ends[0].clone(),
                    b: ends[1].clone(),
                    closed: switches[k],
                    ron: t.ron,
                    roff: 1e9,
                });
            }
            plans.push(Plan {
                id,
                def,
                pins,
                outs,
                analog_out,
                switches,
                wake,
                forecast,
                power,
                min_supply,
                pulse,
            });
        }

        let circuit = Circuit::compile(&Netlist { elements: analog })?;
        let node = |name: &str| -> Option<usize> {
            if is_ground(name) {
                None
            } else {
                circuit.node_names.iter().position(|n| n == name)
            }
        };
        let slot = |id: &str| circuit.inputs_of(id).expect("bridge has inputs").0;
        let mut chips = Vec::new();
        let mut queue = Vec::new();
        for Plan {
            id,
            def,
            pins,
            outs,
            analog_out,
            switches,
            wake,
            forecast,
            power,
            min_supply,
            pulse,
        } in plans
        {
            let c = chips.len();
            let mut chip = Chip {
                id: id.clone(),
                logic: def.logic,
                timing: def.timing,
                ins: Vec::new(),
                levels: Vec::new(),
                prev: Vec::new(),
                analog_ins: Vec::new(),
                analog: Vec::new(),
                outs,
                out_pins: Vec::new(),
                analog_out,
                analog_pins: Vec::new(),
                switch_slots: (0..switches.len())
                    .map(|k| {
                        circuit
                            .inputs_of(&bridge(&id, &format!("SW{k}")))
                            .map(|s| s.0)
                    })
                    .collect(),
                switches,
                io_pins: Vec::new(),
                wake,
                dirty: false,
                crossed: 0.0,
                power: min_supply.filter(|_| power.controls()).map(|min| Power {
                    reset: power.reset.as_deref().map(node),
                    enable: power.enable.as_deref().map(node),
                    supply: power
                        .vdd
                        .as_deref()
                        .map(|hi| (node(hi), power.vss.as_deref().and_then(node))),
                    min,
                    released: true,
                    enabled: true,
                    pulse,
                    low_since: None,
                    due: None,
                    pending: None,
                    asserted: false,
                    powered: true,
                    held: false,
                    resume: 0.0,
                    offset: 0.0,
                    wake: (f64::NAN, 0.0),
                    serial: Vec::new(),
                }),
            };
            for ((name, kind), net) in def.pins.iter().zip(&pins) {
                let n = node(net);
                match kind {
                    PinKind::In => chip.ins.push(n),
                    PinKind::AnalogIn => chip.analog_ins.push(n),
                    PinKind::Out => chip
                        .out_pins
                        .push((!net.is_empty()).then(|| (slot(&bridge(&id, name)), n))),
                    PinKind::AnalogOut => chip
                        .analog_pins
                        .push((!net.is_empty()).then(|| (slot(&bridge(&id, name)), n))),
                    PinKind::Switch(_) => {}
                    PinKind::Io => {
                        chip.ins.push(n);
                        chip.analog_ins.push(n);
                        chip.io_pins.push(
                            (!net.is_empty())
                                .then(|| (slot(&bridge(&id, name)), slot(&pull_up(&id, name)), n)),
                        );
                    }
                }
            }
            chip.levels = vec![false; chip.ins.len()];
            chip.prev = chip.levels.clone();
            chip.analog = vec![0.0; chip.analog_ins.len()];
            if let Some(w) = wake {
                queue.push((w, c as u64, Change::Wake(c)));
            }
            for (at, k, d) in forecast {
                queue.push((at, c as u64, Change::Io(c, k, d)));
            }
            chips.push(chip);
        }
        queue.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let queue = VecDeque::from(queue);

        let tran = Transient::new(&circuit, p)?;
        let mut mixed = Self {
            last: (0.0, Vec::new()),
            seq: chips.len() as u64,
            circuit,
            tran,
            chips,
            queue,
            inputs,
        };
        mixed.settle()?;
        Ok(mixed)
    }

    /// Re-solve the operating point until the digital outputs agree with
    /// the inputs they produce. No edges are seen at t = 0: flip-flops keep
    /// their power-on state unless set or reset.
    fn settle(&mut self) -> Result<(), EngineError> {
        sample(&mut self.chips, None, (0.0, self.tran.solution()), true);
        // One output change per round: changing every output at once would
        // keep a symmetric circuit (a ring oscillator) in a lock-step mode
        // that real circuits leave at once. Chips take turns (round robin):
        // the first dirty chip alone could flip for ever (an inverter fed
        // back through a resistor has no DC solution) and leave a later
        // chip's output disagreeing with its input.
        let n = self.chips.len();
        let mut next = 0;
        for _ in 0..MAX_SETTLE {
            let Some(c) = (0..n)
                .map(|k| (next + k) % n)
                .find(|&c| self.chips[c].dirty)
            else {
                break;
            };
            next = c + 1;
            let chip = &mut self.chips[c];
            chip.prev.clone_from(&chip.levels);
            let saved = (
                chip.outs.clone(),
                chip.analog_out.clone(),
                chip.switches.clone(),
            );
            let changes = self.evaluate(c, 0.0);
            let mut pins = changes
                .iter()
                .copied()
                .filter(|ch| !matches!(ch, Change::Wake(_)));
            let first = pins.next();
            let more = pins.next().is_some();
            if let Some(&wake @ Change::Wake(_)) = changes.last() {
                self.schedule(self.chips[c].wake.expect("wake set"), wake);
            }
            let chip = &mut self.chips[c];
            (chip.outs, chip.analog_out, chip.switches) = saved;
            chip.dirty = more;
            let Some(first) = first else { continue };
            match first {
                Change::Out(_, k, v) => chip.outs[k] = v,
                Change::Analog(_, k, v) => chip.analog_out[k] = v,
                Change::Switch(_, k, v) => chip.switches[k] = v,
                Change::Wake(_) | Change::Io(..) | Change::Reset(_) => {
                    unreachable!("not returned")
                }
            }
            self.apply(first, 0.0, true);
            self.tran.resettle(&self.circuit)?;
            sample(&mut self.chips, None, (0.0, self.tran.solution()), false);
        }
        self.last = (0.0, self.tran.solution().to_vec());
        self.schedule_resets();
        // Still changing (an oscillator): carry on with normal delays.
        for c in 0..self.chips.len() {
            let chip = &mut self.chips[c];
            chip.prev.clone_from(&chip.levels);
            if std::mem::take(&mut chip.dirty) {
                self.evaluate_and_schedule(c, 0.0);
            }
        }
        Ok(())
    }

    /// The logic input bridges: (part id, pin name, device id). A current
    /// of more than microamps into one means a clamp diode conducts.
    pub fn input_bridges(&self) -> &[(String, String, String)] {
        &self.inputs
    }

    /// The compiled analog circuit (bridges included).
    pub fn circuit(&self) -> &Circuit {
        &self.circuit
    }

    /// The analog transient session.
    pub fn transient(&self) -> &Transient {
        &self.tran
    }

    /// Time of the last accepted point.
    pub fn time(&self) -> f64 {
        self.tran.time()
    }

    /// Set input `slot` of an analog part (switch, potentiometer, function
    /// generator), through its device.
    pub fn set_input(&mut self, slot: usize, value: f64) {
        self.tran.set_device_input(&self.circuit, slot, value);
    }

    /// Serial output of every part with a console since the last call:
    /// `(element id, bytes)`, only parts that sent something.
    pub fn serial_output(&mut self) -> Vec<(String, Vec<u8>)> {
        let now = self.tran.time();
        let mut out = Vec::new();
        for chip in &mut self.chips {
            // Bytes from before a reset come first; held, the chip's clock
            // stands still.
            let (mut bytes, offset, held) = match &mut chip.power {
                Some(p) => (std::mem::take(&mut p.serial), p.offset, p.held),
                None => (Vec::new(), 0.0, false),
            };
            if let Some(console) = chip.logic.console() {
                if !held {
                    bytes.extend(console.take_output(now - offset));
                }
                if !bytes.is_empty() {
                    out.push((chip.id.clone(), bytes));
                }
            }
        }
        out
    }

    /// Displays whose contents changed since the last call: `(element id, screen)`.
    pub fn screens(&mut self) -> Vec<(String, super::Screen)> {
        self.chips
            .iter_mut()
            .filter_map(|c| Some((c.id.clone(), c.logic.screen()?)))
            .collect()
    }

    /// Send `bytes` to the serial console of part `id`; false if it has none.
    pub fn serial_input(&mut self, id: &str, bytes: &[u8]) -> bool {
        let Some(c) = self.chips.iter().position(|c| c.id == id) else {
            return false;
        };
        let Some(console) = self.chips[c].logic.console() else {
            return false;
        };
        console.send(bytes);
        // A part that runs ahead may need to start the bytes now.
        if console.resync() {
            let now = self.tran.time();
            self.evaluate_and_schedule(c, now);
        }
        true
    }

    /// Run the chip's logic at time `t`; returns the changes to schedule
    /// (output changes, and a wake-up if it asked for a new one).
    fn evaluate(&mut self, c: usize, t: f64) -> Vec<Change> {
        let chip = &mut self.chips[c];
        let mut outs = chip.outs.clone();
        let mut analog_out = chip.analog_out.clone();
        let mut switches = chip.switches.clone();
        let (wake, forecast) = match chip.power.as_mut() {
            Some(p) if p.holds() && p.held => (None, None),
            Some(p) if p.holds() => {
                // Into reset: the chip stops and its pins float. What it
                // sent so far stands.
                p.held = true;
                if let Some(console) = chip.logic.console() {
                    p.serial.extend(console.take_output(t - p.offset));
                }
                p.resume = chip.logic.reset(t - p.offset);
                chip.wake = None;
                outs.fill(None);
                let floats = (0..chip.io_pins.len()).map(|k| (t, k, IoDrive::Float));
                (None, Some((t, floats.collect())))
            }
            mut power => {
                let (offset, local) = match power.as_mut() {
                    Some(p) => {
                        if p.held {
                            // Out of reset: the clock starts again.
                            p.held = false;
                            p.offset = t - p.resume;
                            p.wake = (t, p.resume);
                        }
                        // At the time it asked for, the chip gets that time
                        // exactly (not rounded through the offset).
                        let local = if t == p.wake.0 {
                            p.wake.1
                        } else {
                            t - p.offset
                        };
                        (p.offset, local)
                    }
                    None => (0.0, t),
                };
                let mut io = Io {
                    t: local,
                    inputs: &chip.levels,
                    prev: &chip.prev,
                    analog: &chip.analog,
                    outputs: &mut outs,
                    analog_out: &mut analog_out,
                    switches: &mut switches,
                    wake: None,
                    forecast: None,
                };
                chip.logic.eval(&mut io);
                let forecast = io.forecast.take().map(|(from, mut list)| {
                    list.iter_mut().for_each(|e| e.0 += offset);
                    (from + offset, list)
                });
                let wake = io.wake.map(|w| {
                    if let Some(p) = power {
                        p.wake = (w + offset, w);
                    }
                    w + offset
                });
                (wake, forecast)
            }
        };
        chip.prev.clone_from(&chip.levels);
        let mut changes = Vec::new();
        for (k, v) in outs.into_iter().enumerate() {
            if chip.outs[k] != v {
                chip.outs[k] = v;
                changes.push(Change::Out(c, k, v));
            }
        }
        for (k, v) in analog_out.into_iter().enumerate() {
            if chip.analog_out[k] != v {
                chip.analog_out[k] = v;
                changes.push(Change::Analog(c, k, v));
            }
        }
        for (k, v) in switches.into_iter().enumerate() {
            if chip.switches[k] != v {
                chip.switches[k] = v;
                changes.push(Change::Switch(c, k, v));
            }
        }
        if let Some(w) = wake.filter(|&w| chip.wake != Some(w) && w > t) {
            chip.wake = Some(w);
            changes.push(Change::Wake(c));
        }
        if let Some((from, list)) = forecast {
            self.queue
                .retain(|e| !(matches!(e.2, Change::Io(i, ..) if i == c) && e.0 >= from));
            let now = self.tran.time();
            for (at, k, d) in list {
                self.schedule(at.max(now), Change::Io(c, k, d));
            }
        }
        changes
    }

    /// Evaluate chip `c` at `t` and schedule what it changes (never
    /// before the present time).
    fn evaluate_and_schedule(&mut self, c: usize, t: f64) {
        let tpd = self.chips[c].timing.tpd;
        let now = self.tran.time();
        for change in self.evaluate(c, t) {
            let at = match change {
                Change::Wake(c) => self.chips[c].wake.expect("wake set"),
                _ => (t + tpd).max(now),
            };
            self.schedule(at, change);
        }
    }

    /// Queue `change` for time `at`, after anything already queued for then.
    fn schedule(&mut self, at: f64, change: Change) {
        let pos = self.queue.partition_point(|e| e.0 <= at);
        self.queue.insert(pos, (at, self.seq, change));
        self.seq += 1;
    }

    /// Put a change on the pins at time `t`. `step` makes it instantaneous
    /// (while settling the operating point).
    fn apply(&mut self, change: Change, t: f64, step: bool) {
        // With supply rails, drivers take fractions of them (see `Driver`).
        let rails = match change {
            Change::Out(c, ..) | Change::Analog(c, ..) | Change::Io(c, ..) => self.chips[c].rails(),
            Change::Switch(..) | Change::Wake(_) | Change::Reset(_) => None,
        };
        let unit = |vcc: f64| if rails.is_some() { vcc } else { 1.0 };
        let drive = |tran: &mut Transient,
                     (slot, node): (usize, Option<usize>),
                     to: Option<f64>,
                     tr: f64| {
            let i = &tran.inputs()[slot..slot + 5];
            let from = if i[Driver::ON] >= 0.5 {
                Driver::volts_at(i, t)
            } else {
                let v = |n: Option<usize>| n.map_or(0.0, |n| tran.solution()[n]);
                match rails {
                    None => v(node),
                    Some((hi, lo)) => {
                        let span = v(hi) - v(lo);
                        if span.abs() > 1e-9 {
                            (v(node) - v(lo)) / span
                        } else {
                            0.0
                        }
                    }
                }
            };
            let tr = if step { 0.0 } else { tr };
            tran.set_input(slot + Driver::FROM, from);
            tran.set_input(slot + Driver::TO, to.unwrap_or(from));
            tran.set_input(slot + Driver::T0, t);
            tran.set_input(slot + Driver::TRISE, tr);
            tran.set_input(slot + Driver::ON, f64::from(u8::from(to.is_some())));
            if tr > 0.0 {
                tran.add_breakpoint(t + tr);
            }
        };
        match change {
            Change::Out(c, k, v) => {
                let Timing { vcc, tr, .. } = self.chips[c].timing;
                let Some(pin) = self.chips[c].out_pins[k] else {
                    return;
                };
                let high = vcc / unit(vcc);
                drive(
                    &mut self.tran,
                    pin,
                    v.map(|b| if b { high } else { 0.0 }),
                    tr,
                );
            }
            Change::Analog(c, k, v) => {
                let Timing { vcc, tr, .. } = self.chips[c].timing;
                let Some(pin) = self.chips[c].analog_pins[k] else {
                    return;
                };
                drive(&mut self.tran, pin, Some(v / unit(vcc)), tr);
            }
            Change::Switch(c, k, v) => {
                let Some(slot) = self.chips[c].switch_slots[k] else {
                    return;
                };
                self.tran.set_input(slot, f64::from(u8::from(v)));
            }
            Change::Io(c, k, d) => {
                let Timing { vcc, tr, .. } = self.chips[c].timing;
                let Some((out, pull, node)) = self.chips[c].io_pins[k] else {
                    return;
                };
                let (level, pulled) = io_levels(d, vcc / unit(vcc));
                drive(&mut self.tran, (out, node), level, tr);
                drive(&mut self.tran, (pull, node), pulled, 0.0);
            }
            Change::Wake(c) => {
                if self.chips[c].wake == Some(t) {
                    self.chips[c].wake = None;
                    self.evaluate_and_schedule(c, t);
                }
            }
            Change::Reset(c) => self.reset_due(c, t),
        }
    }

    /// Queue the reset timers of chips whose reset or enable pin went Low.
    fn schedule_resets(&mut self) {
        for c in 0..self.chips.len() {
            let Some(p) = self.chips[c].power.as_mut() else {
                continue;
            };
            if let Some(at) = p.pending.take() {
                self.schedule(at, Change::Reset(c));
            }
        }
    }

    /// The reset timer of chip `c` set for `at` ran out: if its pin is still
    /// Low, the chip resets now.
    fn reset_due(&mut self, c: usize, at: f64) {
        let Some(p) = self.chips[c].power.as_mut() else {
            return;
        };
        if p.due == Some(at) {
            (p.due, p.asserted) = (None, true);
            let now = self.tran.time();
            self.evaluate_and_schedule(c, at.max(now));
        }
    }

    /// Apply every change due at the present time (including ones that
    /// changes with zero delay schedule).
    fn apply_due(&mut self) {
        let now = self.tran.time();
        let slack = 1e-15_f64.max(now * 1e-12);
        while let Some(&(at, _, change)) = self.queue.front().filter(|e| e.0 <= now + slack) {
            self.queue.pop_front();
            if let Change::Reset(c) = change {
                self.reset_due(c, at);
                continue;
            }
            if let Change::Wake(c) = change {
                // The step may land a little off the wake time (merged
                // breakpoints): match the wake by its queued time, not `now`,
                // and evaluate at it, so a chip woken a hair early still
                // takes its event instead of asking for the same wake again.
                if self.chips[c].wake == Some(at) {
                    self.chips[c].wake = None;
                    self.evaluate_and_schedule(c, at.max(now));
                }
                continue;
            }
            self.apply(change, now, false);
        }
    }

    /// Step until `until` or until `max_points` points were accepted, as
    /// [`Transient::advance`]; digital events happen on the way.
    pub fn advance(
        &mut self,
        until: f64,
        max_points: usize,
        probes: &[usize],
        mut sink: impl FnMut(f64, &[f64], Probes<'_>) -> bool,
    ) -> Result<usize, EngineError> {
        let mut points = 0;
        loop {
            self.apply_due();
            if self.tran.finished()
                || self.tran.time() >= until * (1.0 - 1e-12)
                || points >= max_points
            {
                break;
            }
            let next = self.queue.front().map(|e| e.0);
            if let Some(n) = next {
                self.tran.add_breakpoint(n);
            }
            let target = next.map_or(until, |n| n.min(until));
            let (mut changed, mut stopped) = (false, false);
            let Self {
                tran,
                circuit,
                chips,
                last,
                ..
            } = self;
            let n = tran.advance(circuit, target, max_points - points, probes, |t, x, c| {
                let ch = sample(chips, Some((last.0, &last.1)), (t, x), false);
                last.0 = t;
                last.1.clone_from_slice(x);
                let go = sink(t, x, c);
                changed |= ch;
                stopped |= !go;
                go && !ch
            })?;
            points += n;
            if changed {
                for c in 0..self.chips.len() {
                    if std::mem::take(&mut self.chips[c].dirty) {
                        self.evaluate_and_schedule(c, self.chips[c].crossed);
                    }
                }
                self.schedule_resets();
            }
            if stopped || (n == 0 && !changed) {
                break;
            }
        }
        Ok(points)
    }
}

/// What `Io` drive `d` asks of the pin's output and pull drivers: the
/// voltage each drives (`None`: off).
fn io_levels(d: IoDrive, vcc: f64) -> (Option<f64>, Option<f64>) {
    match d {
        IoDrive::Low => (Some(0.0), None),
        IoDrive::High => (Some(vcc), None),
        IoDrive::Analog(n) => (Some(vcc * f64::from(n) / 65536.0), None),
        IoDrive::PullUp => (None, Some(vcc)),
        IoDrive::PullDown => (None, Some(0.0)),
        IoDrive::Float => (None, None),
    }
}

/// Read every chip's inputs from the solution `x` at time `t`; marks chips
/// whose logic inputs changed and returns true if any did. With the
/// previous point `before`, a chip's `crossed` is set to when the input
/// crossed its threshold (linear between the two points). `first`
/// classifies levels between the thresholds by the midpoint instead of
/// keeping the old level. Reset and supply pins update whether a chip is
/// held in reset (a change marks it too); with a supply, input thresholds
/// scale with `VDD − VSS`.
fn sample(
    chips: &mut [Chip],
    before: Option<(f64, &[f64])>,
    (t, x): (f64, &[f64]),
    first: bool,
) -> bool {
    let v = |x: &[f64], n: Option<usize>| n.map_or(0.0, |i| x[i]);
    // The level on node `n` with hysteresis, and when it crossed the threshold.
    let read = |n: Option<usize>, old: bool, (vil, vih): (f64, f64)| {
        let volts = v(x, n);
        let level = if volts >= vih {
            true
        } else if volts <= vil {
            false
        } else if first {
            volts > (vil + vih) / 2.0
        } else {
            old
        };
        let crossed = match before {
            Some((t0, x0)) => {
                let (v0, thr) = (v(x0, n), if level { vih } else { vil });
                let f = if volts == v0 {
                    1.0
                } else {
                    ((thr - v0) / (volts - v0)).clamp(0.0, 1.0)
                };
                t0 + f * (t - t0)
            }
            None => t,
        };
        (level, crossed)
    };
    let mut any = false;
    for chip in chips {
        let Timing { vcc, vil, vih, .. } = chip.timing;
        let thresholds = match chip.rails() {
            Some((hi, lo)) => {
                let (lo, span) = (v(x, lo), v(x, hi) - v(x, lo));
                (lo + vil * span / vcc, lo + vih * span / vcc)
            }
            None => (vil, vih),
        };
        let mut changed = false;
        for (k, &n) in chip.ins.iter().enumerate() {
            let old = chip.levels[k];
            let (level, crossed) = read(n, old, thresholds);
            if level != old {
                chip.levels[k] = level;
                chip.dirty = true;
                chip.crossed = crossed;
                changed = true;
            }
        }
        for (k, &n) in chip.analog_ins.iter().enumerate() {
            chip.analog[k] = v(x, n);
        }
        if let Some(p) = &mut chip.power {
            let held = p.holds();
            let mut at = t;
            // When RESET or enable last crossed a threshold.
            for (n, level) in [(p.reset, &mut p.released), (p.enable, &mut p.enabled)] {
                if let Some(n) = n {
                    let (new, crossed) = read(n, *level, thresholds);
                    if new != *level {
                        (*level, at) = (new, crossed);
                    }
                }
            }
            let low = !p.released || !p.enabled;
            match (low, p.low_since) {
                (false, _) => {
                    (p.low_since, p.due, p.pending, p.asserted) = (None, None, None, false);
                }
                // Held at power-on, or no minimum pulse: a reset at once.
                (true, None) if first || p.pulse <= 0.0 => {
                    (p.low_since, p.asserted) = (Some(at), true);
                }
                (true, None) => {
                    let due = Some(at + p.pulse);
                    (p.low_since, p.due, p.pending) = (Some(at), due, due);
                    any = true;
                }
                (true, Some(_)) => {}
            }
            if let Some((hi, lo)) = p.supply {
                let span = v(x, hi) - v(x, lo);
                if span < p.min {
                    p.powered = false;
                } else if span > p.min + BROWN_OUT_HYSTERESIS || first {
                    p.powered = true;
                }
            }
            if p.holds() != held {
                // When the reset pin crossed its threshold (a supply change: now).
                chip.crossed = if changed { chip.crossed.max(at) } else { at };
                chip.dirty = true;
            }
        }
        any |= chip.dirty;
    }
    any
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn io_drives_set_the_output_or_the_pull_driver() {
        assert_eq!(io_levels(IoDrive::High, 3.3), (Some(3.3), None));
        assert_eq!(io_levels(IoDrive::Low, 3.3), (Some(0.0), None));
        assert_eq!(io_levels(IoDrive::PullUp, 3.3), (None, Some(3.3)));
        assert_eq!(io_levels(IoDrive::PullDown, 3.3), (None, Some(0.0)));
        assert_eq!(io_levels(IoDrive::Float, 3.3), (None, None));
        // A DAC code of 128 / 256: half of VCC, on the output driver.
        assert_eq!(
            io_levels(IoDrive::Analog(128 << 8), 3.3),
            (Some(1.65), None)
        );
        assert_eq!(io_levels(IoDrive::Analog(0), 5.0), (Some(0.0), None));
    }

    /// A pin-less machine whose first run stops at `stop`, later runs at the target.
    #[derive(Debug, Clone)]
    struct Late {
        time: f64,
        stop: f64,
    }

    impl super::super::ahead::Machine for Late {
        fn time(&self) -> f64 {
            self.time
        }
        fn run_until(&mut self, t: f64) {
            self.time = if self.time < self.stop { self.stop } else { t };
        }
        fn drives(&self) -> Vec<IoDrive> {
            Vec::new()
        }
        fn take_events(&mut self) -> Vec<super::super::IoChange> {
            Vec::new()
        }
        fn set_input(&mut self, _k: usize, _level: Option<bool>) {}
        fn halted(&self) -> bool {
            false
        }
        fn serial_log(&self) -> Vec<(f64, u8)> {
            Vec::new()
        }
        fn forget_serial(&mut self, _t: f64) {}
        fn send_serial(&mut self, _bytes: &[u8]) {}
    }

    /// A wake popped a hair before its time (within the queue's slack) is
    /// evaluated at its own time: a microcontroller that runs ahead commits
    /// and asks for its next wake instead of going to sleep for good.
    #[test]
    fn a_wake_due_within_the_slack_runs_at_its_time() {
        let netlist = Netlist {
            elements: vec![ElementSpec::Resistor {
                id: "R1".into(),
                a: "n".into(),
                b: "0".into(),
                ohms: 1e3,
            }],
        };
        let p = TranParams {
            tstop: 2e-3,
            tstep: 1e-4,
            max_step: None,
            method: Default::default(),
            tolerances: Default::default(),
            start: Default::default(),
        };
        let mut m = Mixed::new(&netlist, &p).unwrap();
        m.advance(1e-3, usize::MAX, &[], |_, _, _| true).unwrap();
        let now = m.time();
        assert!(now > 0.0);
        // The speculation ends just after `now`, inside the slack.
        let stop = now * (1.0 + 5e-13);
        let machine = Late {
            time: now / 2.0,
            stop,
        };
        m.chips.push(Chip {
            id: "U1".into(),
            logic: Box::new(super::super::ahead::Ahead::new(machine, false)),
            timing: Timing {
                vcc: 3.3,
                vil: 1.0,
                vih: 2.3,
                tpd: 0.0,
                tr: 1e-9,
                rout: 25.0,
                rin: 1e9,
                rpull: 40e3,
                ron: 1.0,
            },
            ins: Vec::new(),
            levels: Vec::new(),
            prev: Vec::new(),
            analog_ins: Vec::new(),
            analog: Vec::new(),
            outs: Vec::new(),
            out_pins: Vec::new(),
            analog_out: Vec::new(),
            analog_pins: Vec::new(),
            switches: Vec::new(),
            switch_slots: Vec::new(),
            io_pins: Vec::new(),
            wake: None,
            dirty: false,
            crossed: 0.0,
            power: None,
        });
        m.evaluate_and_schedule(0, now);
        assert_eq!(m.chips[0].wake, Some(stop));
        m.apply_due();
        let wake = m.chips[0].wake.expect("still awake");
        assert!(wake > stop, "next wake {wake}");
        assert!(m
            .queue
            .iter()
            .any(|e| e.2 == Change::Wake(0) && e.0 == wake));
    }
}
