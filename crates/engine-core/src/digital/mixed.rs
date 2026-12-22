//! Mixed-signal transient: the analog [`Transient`] plus the digital parts,
//! coupled through pin bridges (see the [module docs](super)).

use std::collections::VecDeque;

use super::islands::Islands;
use super::links::{self, Incoming, Link, Wiring};
use super::settled::SettledPoints;
use super::{build, Burst, Io, IoDrive, Logic, PinKind, Timing};
use crate::analysis::transient::{Probes, TranParams, Transient};
use crate::circuit::Circuit;
use crate::devices::Driver;
use crate::error::EngineError;
use crate::netlist::{crystal_across, flatten, is_ground, ElementSpec, Netlist, PowerPins};
use crate::waveform::MIN_EDGE;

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
    min_supply: f64,
    /// RESET reads High.
    released: bool,
    /// The enable pin reads High.
    enabled: bool,
    /// Shortest Low on RESET or enable that resets the chip (s).
    pulse: f64,
    /// RESET or enable is Low since this time (s), not yet long enough.
    low_since: Option<f64>,
    /// When that Low becomes a reset (s), if it lasts.
    reset_due: Option<f64>,
    /// `reset_due`, still to be queued.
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
    input_nodes: Vec<Option<usize>>,
    levels: Vec<bool>,
    prev: Vec<bool>,
    analog_ins: Vec<Option<usize>>,
    analog: Vec<f64>,
    /// Latest values the chip produced (scheduled, maybe not yet applied).
    outputs: Vec<Option<bool>>,
    /// Driver input slot and node of each logic output.
    /// Per output pin: driver slot and node (`None`: not connected).
    out_pins: Vec<Option<(usize, Option<usize>)>>,
    analog_out: Vec<f64>,
    analog_pins: Vec<Option<(usize, Option<usize>)>>,
    switches: Vec<bool>,
    /// Per analog switch: its input slot (`None`: an end not connected).
    switch_slots: Vec<Option<usize>>,
    /// Driver, pull-up and strong pull-up driver slots and node of each
    /// `Io` pin (`None`: not connected).
    io_pins: Vec<Option<IoSlots>>,
    /// Pending self-wake time.
    wake: Option<f64>,
    /// Inputs changed since the last evaluation.
    dirty: bool,
    /// When the latest input change crossed its threshold (s).
    crossed: f64,
    /// Reset and supply pins, if any is wired.
    power: Option<Power>,
    /// Bursts sent to the chip, by the time they started.
    incoming: Vec<Incoming>,
}

impl Chip {
    /// VDD and VSS nodes, if the chip's drivers follow them.
    fn rails(&self) -> Option<(Option<usize>, Option<usize>)> {
        let power = self.power.as_ref().filter(|_| !self.logic.regulated());
        power.and_then(|p| p.supply)
    }

    /// Take the bits of incoming bursts that have been clocked by time `t`,
    /// with the inputs as they were until now.
    fn receive(&mut self, t: f64) {
        if self.incoming.is_empty() {
            return;
        }
        let held = self.power.as_ref().is_some_and(|p| p.held);
        for i in &mut self.incoming {
            let due = i.due(t);
            if due > i.taken && !held {
                (self.logic).shift_in(&i.burst.bits, i.taken..due, &self.prev);
            }
            i.taken = i.taken.max(due);
        }
        self.incoming.retain(|i| i.taken < i.burst.count);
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
    transient: Transient,
    chips: Vec<Chip>,
    /// Pending changes, ordered by time then by when they were scheduled.
    queue: VecDeque<(f64, u64, Change)>,
    seq: u64,
    /// The previous accepted point, to interpolate threshold crossings.
    last: (f64, Vec<f64>),
    /// Logic input bridges: (part id, pin name, device id).
    inputs: Vec<(String, String, String)>,
    /// Points at rest that need no solving again.
    settled: SettledPoints,
    /// Serial links whose transfers go as bursts.
    links: Vec<Link>,
}

/// A pin driver set to a new drive: its first input slot, its node, the
/// voltage (or fraction of the rails) it drives from now on (`None`: off) and
/// how long its edge takes (s).
type PinDrive = (usize, Option<usize>, Option<f64>, f64);

/// How long the circuit takes to follow an edge of `transition` (s): a point
/// is taken at its end, so that inputs cross their thresholds within it (a
/// jump: at once), not within the long step after it.
fn edge_time(transition: f64) -> f64 {
    if transition > 0.0 {
        transition
    } else {
        MIN_EDGE
    }
}

/// Bridge element id for pin `pin` of chip `chip`.
fn bridge(chip: &str, pin: &str) -> String {
    format!("{chip}:{pin}")
}

/// Pull-up driver id of `Io` pin `pin`.
fn pull_up(chip: &str, pin: &str) -> String {
    format!("{chip}:{pin}:pu")
}

fn strong_pull_up(chip: &str, pin: &str) -> String {
    format!("{chip}:{pin}:spu")
}

/// Driver, pull-up and strong pull-up slots of an `Io` pin, and its node.
type IoSlots = (usize, usize, Option<usize>, Option<usize>);

impl Mixed {
    /// Compile `netlist` (digital parts become bridges), solve the operating
    /// point with the digital outputs settled, and get ready to step.
    pub fn new(netlist: &Netlist, params: &TranParams) -> Result<Self, EngineError> {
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
            if let Some((_, f)) = power
                .osc
                .as_ref()
                .and_then(|pins| crystal_across(&flat, pins))
            {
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
            let count = |k: PinKind| def.pins.iter().filter(|pin| pin.1 == k).count();
            let n_io = count(PinKind::Io);
            let n_in = count(PinKind::In) + n_io;
            let n_switch = def
                .pins
                .iter()
                .filter(|pin| matches!(pin.1, PinKind::Switch(_)))
                .count()
                / 2;
            let mut outputs = vec![None; count(PinKind::Out)];
            let mut analog_out = vec![0.0; count(PinKind::AnalogOut)];
            let mut switches = vec![false; n_switch];
            let levels = vec![false; n_in];
            let analog_in = vec![0.0; count(PinKind::AnalogIn) + n_io];
            let mut io = Io {
                time: 0.0,
                inputs: &levels,
                prev: &levels,
                analog: &analog_in,
                outputs: &mut outputs,
                analog_out: &mut analog_out,
                switches: &mut switches,
                wake: None,
                forecast: None,
                bursts: None,
            };
            let mut io_index = 0;
            for ((_, kind), net) in def.pins.iter().zip(&pins) {
                if *kind == PinKind::Io {
                    if net.is_empty() {
                        def.logic.unconnected(io_index);
                    }
                    io_index += 1;
                }
            }
            def.logic.eval(&mut io);
            let wake = io.wake;
            let forecast = io.forecast.take().map(|f| f.1).unwrap_or_default();

            let timing = def.timing;
            let strong = def.logic.strong_pull_up();
            // With a supply, drivers drive fractions of its rails and every
            // pin's current flows through VDD and VSS (not a regulated chip's).
            let rails = power
                .vdd
                .as_ref()
                .filter(|_| !def.logic.regulated())
                .map(|hi| [hi.clone(), power.vss.clone().unwrap_or_else(|| "0".into())]);
            let unit = if rails.is_some() { timing.vcc } else { 1.0 };
            for (name, n) in [("RESET", &power.reset), ("ENABLE", &power.enable)] {
                if let Some(n) = n {
                    analog.push(ElementSpec::LogicInput {
                        id: bridge(&id, name),
                        node: n.clone(),
                        rin: timing.rin,
                        vcc: timing.vcc,
                        rails: rails.clone(),
                        tolerant: tolerant
                            .as_ref()
                            .is_some_and(|tolerant| tolerant.pin(usize::MAX)),
                    });
                }
            }
            let (mut next_output, mut next_analog) = (0, 0);
            let mut switch_ends: Vec<Vec<String>> = vec![Vec::new(); n_switch];
            for (k, ((name, kind), node)) in def.pins.iter().zip(&pins).enumerate() {
                if node.is_empty() {
                    // Not connected: no load, no driver (but its output keeps its place).
                    match kind {
                        PinKind::Out => next_output += 1,
                        PinKind::AnalogOut => next_analog += 1,
                        _ => {}
                    }
                    continue;
                }
                let chip_id = id.clone();
                let pull_up_id = pull_up(&id, name);
                let id = bridge(&id, name);
                let input = |id| ElementSpec::LogicInput {
                    id,
                    node: node.clone(),
                    rin: timing.rin,
                    vcc: timing.vcc,
                    rails: rails.clone(),
                    tolerant: tolerant.as_ref().is_some_and(|tolerant| tolerant.pin(k)),
                };
                let driver = |id, volts: f64, on| ElementSpec::Driver {
                    id,
                    node: node.clone(),
                    rout: timing.rout,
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
                        id: pull_up_id,
                        node: node.clone(),
                        rout: timing.rpull,
                        volts: timing.vcc / unit,
                        on: false,
                        rails: rails.clone(),
                    });
                    if let Some(rout) = strong {
                        analog.push(ElementSpec::Driver {
                            id: strong_pull_up(&chip_id, name),
                            node: node.clone(),
                            rout,
                            volts: timing.vcc / unit,
                            on: false,
                            rails: rails.clone(),
                        });
                    }
                    continue;
                }
                match kind {
                    PinKind::In | PinKind::AnalogIn => analog.push(input(id)),
                    PinKind::Out => {
                        let v = outputs[next_output];
                        analog.push(driver(
                            id,
                            if v == Some(true) { timing.vcc } else { 0.0 },
                            v.is_some(),
                        ));
                        next_output += 1;
                    }
                    PinKind::AnalogOut => {
                        analog.push(driver(id, analog_out[next_analog], true));
                        next_analog += 1;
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
                    ron: timing.ron,
                    roff: 1e9,
                });
            }
            plans.push(Plan {
                id,
                def,
                pins,
                outs: outputs,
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
            outs: outputs,
            analog_out,
            switches,
            wake,
            forecast,
            power,
            min_supply,
            pulse,
        } in plans
        {
            let chip_index = chips.len();
            let mut chip = Chip {
                id: id.clone(),
                logic: def.logic,
                timing: def.timing,
                input_nodes: Vec::new(),
                levels: Vec::new(),
                prev: Vec::new(),
                analog_ins: Vec::new(),
                analog: Vec::new(),
                outputs,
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
                    min_supply: min,
                    released: true,
                    enabled: true,
                    pulse,
                    low_since: None,
                    reset_due: None,
                    pending: None,
                    asserted: false,
                    powered: true,
                    held: false,
                    resume: 0.0,
                    offset: 0.0,
                    wake: (f64::NAN, 0.0),
                    serial: Vec::new(),
                }),
                incoming: Vec::new(),
            };
            let strong = chip.logic.strong_pull_up();
            for ((name, kind), net) in def.pins.iter().zip(&pins) {
                let n = node(net);
                match kind {
                    PinKind::In => chip.input_nodes.push(n),
                    PinKind::AnalogIn => chip.analog_ins.push(n),
                    PinKind::Out => chip
                        .out_pins
                        .push((!net.is_empty()).then(|| (slot(&bridge(&id, name)), n))),
                    PinKind::AnalogOut => chip
                        .analog_pins
                        .push((!net.is_empty()).then(|| (slot(&bridge(&id, name)), n))),
                    PinKind::Switch(_) => {}
                    PinKind::Io => {
                        chip.input_nodes.push(n);
                        chip.analog_ins.push(n);
                        chip.io_pins.push((!net.is_empty()).then(|| {
                            let strong = strong.map(|_| slot(&strong_pull_up(&id, name)));
                            (
                                slot(&bridge(&id, name)),
                                slot(&pull_up(&id, name)),
                                strong,
                                n,
                            )
                        }));
                    }
                }
            }
            chip.levels = vec![false; chip.input_nodes.len()];
            chip.prev = chip.levels.clone();
            chip.analog = vec![0.0; chip.analog_ins.len()];
            if let Some(wake_time) = wake {
                queue.push((wake_time, chip_index as u64, Change::Wake(chip_index)));
            }
            for (at, k, drive) in forecast {
                queue.push((at, chip_index as u64, Change::Io(chip_index, k, drive)));
            }
            chips.push(chip);
        }
        queue.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let queue = VecDeque::from(queue);

        let transient = Transient::new(&circuit, params)?;
        let mut mixed = Self {
            last: (0.0, Vec::new()),
            seq: chips.len() as u64,
            circuit,
            transient,
            chips,
            queue,
            inputs,
            settled: SettledPoints::default(),
            links: Vec::new(),
        };
        mixed.settle()?;
        mixed.settled = mixed.settled_points();
        Ok(mixed)
    }

    /// Re-solve the operating point until the digital outputs agree with
    /// the inputs they produce. No edges are seen at t = 0: flip-flops keep
    /// their power-on state unless set or reset.
    fn settle(&mut self) -> Result<(), EngineError> {
        sample(
            &mut self.chips,
            None,
            (0.0, self.transient.solution()),
            true,
        );
        // One output change per round: changing every output at once would
        // keep a symmetric circuit (a ring oscillator) in a lock-step mode
        // that real circuits leave at once. Chips take turns (round robin):
        // the first dirty chip alone could flip for ever (an inverter fed
        // back through a resistor has no DC solution) and leave a later
        // chip's output disagreeing with its input.
        let chip_count = self.chips.len();
        let mut next = 0;
        for _ in 0..MAX_SETTLE {
            let Some(chip_index) = (0..chip_count)
                .map(|k| (next + k) % chip_count)
                .find(|&chip_index| self.chips[chip_index].dirty)
            else {
                break;
            };
            next = chip_index + 1;
            let chip = &mut self.chips[chip_index];
            chip.prev.clone_from(&chip.levels);
            let saved = (
                chip.outputs.clone(),
                chip.analog_out.clone(),
                chip.switches.clone(),
            );
            let changes = self.evaluate(chip_index, 0.0);
            let mut pins = changes
                .iter()
                .copied()
                .filter(|ch| !matches!(ch, Change::Wake(_)));
            let first = pins.next();
            let more = pins.next().is_some();
            if let Some(&wake @ Change::Wake(_)) = changes.last() {
                self.schedule(self.chips[chip_index].wake.expect("wake set"), wake);
            }
            let chip = &mut self.chips[chip_index];
            (chip.outputs, chip.analog_out, chip.switches) = saved;
            chip.dirty = more;
            let Some(first) = first else { continue };
            match first {
                Change::Out(_, k, v) => chip.outputs[k] = v,
                Change::Analog(_, k, v) => chip.analog_out[k] = v,
                Change::Switch(_, k, v) => chip.switches[k] = v,
                Change::Wake(_) | Change::Io(..) | Change::Reset(_) => {
                    unreachable!("not returned")
                }
            }
            self.apply(first, 0.0, true);
            self.transient.resettle(&self.circuit)?;
            sample(
                &mut self.chips,
                None,
                (0.0, self.transient.solution()),
                false,
            );
        }
        self.last = (0.0, self.transient.solution().to_vec());
        self.schedule_resets();
        // Still changing (an oscillator): carry on with normal delays.
        for chip_index in 0..self.chips.len() {
            let chip = &mut self.chips[chip_index];
            chip.prev.clone_from(&chip.levels);
            if std::mem::take(&mut chip.dirty) {
                self.evaluate_and_schedule(chip_index, 0.0);
            }
        }
        Ok(())
    }

    /// An empty store of settled points, with what the pins drive now.
    fn settled_points(&self) -> SettledPoints {
        let inputs = self.transient.inputs();
        let drivers = self.chips.iter().flat_map(|chip| {
            let single = chip.out_pins.iter().chain(&chip.analog_pins);
            let io = chip.io_pins.iter().flatten();
            let io = io.flat_map(|&(out, pull, strong, _)| [Some(out), Some(pull), strong]);
            single.flatten().map(|pin| pin.0).chain(io.flatten())
        });
        SettledPoints::new(
            &self.circuit,
            drivers.map(|slot| {
                let on = inputs[slot + Driver::ON] >= 0.5;
                (slot, on.then(|| inputs[slot + Driver::TO]))
            }),
        )
    }

    /// Say which nodes' waveforms are wanted, and which devices' currents
    /// (until the first call: all). Transfers on serial links between chips
    /// that touch none of them then go as bursts (see [`super::links`]).
    pub fn set_watched(&mut self, nodes: &[usize], devices: &[usize]) {
        let placed = &self.circuit.devices;
        let mut watched = nodes.to_vec();
        for &device in devices {
            let nodes = placed[device].device.coupled_nodes();
            watched.extend(nodes.iter().filter_map(|n| n.0));
        }
        let heavy: Vec<usize> = (placed.iter())
            .filter(|p| !p.device.is_light_load())
            .flat_map(|p| p.device.coupled_nodes())
            .filter_map(|n| n.0)
            .collect();
        let solution = self.transient.solution();
        let volts = |n: Option<usize>| n.map_or(0.0, |n| solution[n]);
        let chips: Vec<Wiring<'_>> = (self.chips.iter())
            .map(|chip| {
                let power = chip.power.as_ref();
                let resets = power.iter().flat_map(|p| [p.reset, p.enable]);
                let outputs = chip.out_pins.iter().chain(&chip.analog_pins).flatten();
                // Behind the plain analog inputs come those of the `Io` pins.
                let analog = chip.analog_ins.len() - chip.io_pins.len();
                let others = (outputs.map(|pin| pin.1))
                    .chain(chip.analog_ins[..analog].iter().copied())
                    .chain(resets.flatten());
                let Timing { vcc, vih, .. } = chip.timing;
                let supply = chip.rails().map_or(vcc, |(hi, lo)| volts(hi) - volts(lo));
                Wiring {
                    inputs: &chip.input_nodes,
                    io_pins: chip.io_pins.len(),
                    others: others.flatten().collect(),
                    burst_inputs: chip.logic.burst_inputs(),
                    high: supply,
                    needs: vih * supply / vcc,
                }
            })
            .collect();
        let links = links::find(&chips, &Islands::new(&self.circuit), &heavy, &watched);
        if links == self.links {
            return;
        }
        let before = std::mem::replace(&mut self.links, links);
        let now = self.transient.time();
        for sender in 0..self.chips.len() {
            let pins = |links: &[Link]| -> Vec<(usize, usize)> {
                let own = links.iter().filter(|link| link.sender == sender);
                own.map(|link| link.pins).collect()
            };
            let mine = pins(&self.links);
            if mine != pins(&before) {
                self.chips[sender].logic.set_links(&mine);
                self.evaluate_and_schedule(sender, now);
            }
        }
    }

    /// Queue `bursts` of chip `sender` for their receivers, in place of
    /// those it started after `from`.
    fn send_bursts(&mut self, sender: usize, from: f64, bursts: Vec<Burst>) {
        for chip in &mut self.chips {
            (chip.incoming).retain(|i| i.sender != sender || i.burst.at <= from);
        }
        for burst in bursts {
            let link = |link: &&Link| link.sender == sender && link.pins == burst.pins;
            for &receiver in self
                .links
                .iter()
                .find(link)
                .map_or(&[][..], |l| &l.receivers)
            {
                self.chips[receiver].incoming.push(Incoming {
                    sender,
                    burst: burst.clone(),
                    taken: 0,
                });
            }
        }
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
        &self.transient
    }

    /// Time of the last accepted point.
    pub fn time(&self) -> f64 {
        self.transient.time()
    }

    /// Set input `slot` of an analog part (switch, potentiometer, function
    /// generator), through its device.
    pub fn set_input(&mut self, slot: usize, value: f64) {
        self.transient.set_device_input(&self.circuit, slot, value);
        self.settled.forget(self.transient.time() + MIN_EDGE);
    }

    /// Serial output of every part with a console since the last call:
    /// `(element id, bytes)`, only parts that sent something.
    pub fn serial_output(&mut self) -> Vec<(String, Vec<u8>)> {
        let now = self.transient.time();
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
            let now = self.transient.time();
            self.evaluate_and_schedule(c, now);
        }
        true
    }

    /// Run the chip's logic at time `t`; returns the changes to schedule
    /// (output changes, and a wake-up if it asked for a new one).
    fn evaluate(&mut self, chip_index: usize, t: f64) -> Vec<Change> {
        let chip = &mut self.chips[chip_index];
        chip.receive(t);
        let mut bursts = None;
        let mut outputs = chip.outputs.clone();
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
                outputs.fill(None);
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
                    time: local,
                    inputs: &chip.levels,
                    prev: &chip.prev,
                    analog: &chip.analog,
                    outputs: &mut outputs,
                    analog_out: &mut analog_out,
                    switches: &mut switches,
                    wake: None,
                    forecast: None,
                    bursts: None,
                };
                chip.logic.eval(&mut io);
                let forecast = io.forecast.take().map(|(from, mut list)| {
                    list.iter_mut().for_each(|e| e.0 += offset);
                    (from + offset, list)
                });
                bursts = (io.bursts.take()).map(|(from, mut list)| {
                    for burst in &mut list {
                        burst.at += offset;
                        burst.first += offset;
                    }
                    (from + offset, list)
                });
                let wake = io.wake.map(|wake_time| {
                    if let Some(p) = power {
                        p.wake = (wake_time + offset, wake_time);
                    }
                    wake_time + offset
                });
                (wake, forecast)
            }
        };
        chip.prev.clone_from(&chip.levels);
        let mut changes = Vec::new();
        for (k, v) in outputs.into_iter().enumerate() {
            if chip.outputs[k] != v {
                chip.outputs[k] = v;
                changes.push(Change::Out(chip_index, k, v));
            }
        }
        for (k, v) in analog_out.into_iter().enumerate() {
            if chip.analog_out[k] != v {
                chip.analog_out[k] = v;
                changes.push(Change::Analog(chip_index, k, v));
            }
        }
        for (k, v) in switches.into_iter().enumerate() {
            if chip.switches[k] != v {
                chip.switches[k] = v;
                changes.push(Change::Switch(chip_index, k, v));
            }
        }
        if let Some(wake_time) =
            wake.filter(|&wake_time| chip.wake != Some(wake_time) && wake_time > t)
        {
            chip.wake = Some(wake_time);
            changes.push(Change::Wake(chip_index));
        }
        if let Some((from, list)) = forecast {
            self.queue
                .retain(|e| !(matches!(e.2, Change::Io(i, ..) if i == chip_index) && e.0 >= from));
            let now = self.transient.time();
            for (at, k, d) in list {
                self.schedule(at.max(now), Change::Io(chip_index, k, d));
            }
        }
        if let Some((from, list)) = bursts {
            self.send_bursts(chip_index, from, list);
        }
        changes
    }

    /// Evaluate chip `c` at `t` and schedule what it changes (never
    /// before the present time).
    fn evaluate_and_schedule(&mut self, chip_index: usize, t: f64) {
        let delay = self.chips[chip_index].timing.delay;
        let now = self.transient.time();
        for change in self.evaluate(chip_index, t) {
            let at = match change {
                Change::Wake(chip_index) => self.chips[chip_index].wake.expect("wake set"),
                _ => (t + delay).max(now),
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
        let (rails, transition) = match change {
            Change::Out(chip_index, ..)
            | Change::Analog(chip_index, ..)
            | Change::Io(chip_index, ..) => {
                let chip = &self.chips[chip_index];
                (chip.rails(), chip.timing.transition)
            }
            Change::Switch(chip_index, k, closed) => {
                let Some(slot) = self.chips[chip_index].switch_slots[k] else {
                    return;
                };
                self.transient.set_input(slot, f64::from(u8::from(closed)));
                (None, 0.0)
            }
            Change::Wake(chip_index) => {
                if self.chips[chip_index].wake == Some(t) {
                    self.chips[chip_index].wake = None;
                    self.evaluate_and_schedule(chip_index, t);
                }
                return;
            }
            Change::Reset(chip_index) => return self.reset_due(chip_index, t),
        };
        let until = t + edge_time(transition);
        let mut driven = false;
        for (slot, node, to, transition) in pin_drives(&self.chips, change).into_iter().flatten() {
            driven = true;
            let i = &self.transient.inputs()[slot..slot + 5];
            let from = if i[Driver::ON] >= 0.5 {
                Driver::volts_at(i, t)
            } else {
                let v = |n: Option<usize>| n.map_or(0.0, |n| self.transient.solution()[n]);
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
            let transition = if step { 0.0 } else { transition };
            let transient = &mut self.transient;
            transient.set_input(slot + Driver::FROM, from);
            transient.set_input(slot + Driver::TO, to.unwrap_or(from));
            transient.set_input(slot + Driver::T0, t);
            transient.set_input(slot + Driver::TRISE, transition);
            transient.set_input(slot + Driver::ON, f64::from(u8::from(to.is_some())));
            if !step {
                self.settled.drive(slot, to, until);
            }
        }
        if matches!(change, Change::Switch(..)) {
            self.settled.forget(until);
        } else if !driven {
            return;
        }
        if !step {
            self.transient.add_breakpoint(until);
        }
    }

    /// Queue the reset timers of chips whose reset or enable pin went Low.
    fn schedule_resets(&mut self) {
        for chip_index in 0..self.chips.len() {
            let Some(power) = self.chips[chip_index].power.as_mut() else {
                continue;
            };
            if let Some(at) = power.pending.take() {
                self.schedule(at, Change::Reset(chip_index));
            }
        }
    }

    /// The reset timer of chip `c` set for `at` ran out: if its pin is still
    /// Low, the chip resets now.
    fn reset_due(&mut self, chip_index: usize, at: f64) {
        let Some(power) = self.chips[chip_index].power.as_mut() else {
            return;
        };
        if power.reset_due == Some(at) {
            (power.reset_due, power.asserted) = (None, true);
            let now = self.transient.time();
            self.evaluate_and_schedule(chip_index, at.max(now));
        }
    }

    /// Apply every change due at the present time (including ones that
    /// changes with zero delay schedule).
    fn apply_due(&mut self) {
        let now = self.transient.time();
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
            if self.transient.finished()
                || self.transient.time() >= until * (1.0 - 1e-12)
                || points >= max_points
            {
                break;
            }
            if points + 2 < max_points {
                if let Some(go) = self.replay(until, probes, &mut sink) {
                    points += 2;
                    if go {
                        continue;
                    }
                    break;
                }
            }
            let next = self.queue.front().map(|e| e.0);
            if let Some(at) = next {
                self.transient.add_breakpoint(at);
            }
            let target = next.map_or(until, |at| at.min(until));
            // Device currents are read after the whole call: take them in
            // the piece that reaches `until` only.
            self.transient.keep_currents(target >= until);
            let (mut changed, mut stopped) = (false, false);
            let Self {
                transient,
                circuit,
                chips,
                last,
                settled,
                ..
            } = self;
            // The probes' currents at a settled point worth keeping.
            let mut resting = None;
            let accepted =
                transient.advance(circuit, target, max_points - points, probes, |t, x, c| {
                    resting = settled.wants(t).then(|| c.to_vec());
                    let input_changed = sample(chips, Some((last.0, &last.1)), (t, x), false);
                    last.0 = t;
                    last.1.clone_from_slice(x);
                    let go = sink(t, x, c);
                    changed |= input_changed;
                    stopped |= !go;
                    go && !input_changed
                })?;
            points += accepted;
            if let Some(currents) = resting.filter(|_| self.transient.at_rest()) {
                let (solution, states) = (self.transient.solution(), self.transient.states());
                self.settled.learn(probes, solution, states, &currents);
            }
            if changed {
                self.evaluate_changed();
            }
            if stopped || (accepted == 0 && !changed) {
                break;
            }
        }
        let now = self.transient.time();
        for chip in &mut self.chips {
            chip.receive(now);
        }
        Ok(points)
    }

    /// Evaluate the chips whose inputs changed at the last point.
    fn evaluate_changed(&mut self) {
        for c in 0..self.chips.len() {
            if std::mem::take(&mut self.chips[c].dirty) {
                self.evaluate_and_schedule(c, self.chips[c].crossed);
            }
        }
        self.schedule_resets();
    }

    /// The next edge without the solver, if the circuit rests and the edge
    /// takes it at once to a point it has met before (see [`super::settled`]),
    /// all before `until`: two points, at the edge's start and at its end. `None` if
    /// the solver has to do it, else whether `sink` wants to go on.
    fn replay(
        &mut self,
        until: f64,
        probes: &[usize],
        sink: &mut impl FnMut(f64, &[f64], Probes<'_>) -> bool,
    ) -> Option<bool> {
        if !self.settled.at_rest(probes) {
            return None;
        }
        let start = self.queue.front()?.0;
        let slack = 1e-15_f64.max(start * 1e-12);
        let count = self
            .queue
            .iter()
            .take_while(|e| e.0 <= start + slack)
            .count();
        // One edge at a time: the pins it moves all take as long.
        let mut duration = None;
        for &(_, _, change) in self.queue.range(..count) {
            let (Change::Out(chip_index, ..)
            | Change::Analog(chip_index, ..)
            | Change::Io(chip_index, ..)) = change
            else {
                return None;
            };
            pin_drives(&self.chips, change)[0]?;
            let time = edge_time(self.chips[chip_index].timing.transition);
            if *duration.get_or_insert(time) != time {
                return None;
            }
        }
        let end = start + duration?;
        let max_step = self.transient.max_step();
        let after = self.queue.get(count).map_or(f64::INFINITY, |e| e.0);
        if start - self.transient.time() > max_step
            || end - start > max_step
            || end + slack >= after.min(until * (1.0 - 1e-9))
        {
            return None;
        }
        let Self {
            transient,
            chips,
            queue,
            last,
            settled,
            ..
        } = self;
        let edges = (queue.range(..count))
            .flat_map(|&(_, _, change)| pin_drives(chips, change).into_iter().flatten());
        let next = settled.after(edges.clone().map(|(slot, _, to, _)| (slot, to)))?;
        let mut go = sink(start, &last.1, &settled.present()?.currents);
        for (slot, _, to, _) in edges {
            if let Some(volts) = to {
                transient.set_input(slot + Driver::TO, volts);
            }
            transient.set_input(slot + Driver::ON, f64::from(u8::from(to.is_some())));
        }
        queue.drain(..count);
        let point = settled.rest_at(next, end);
        transient.jump_to(end, &point.solution, &point.states);
        let changed = sample(chips, Some((start, &last.1)), (end, &point.solution), false);
        last.0 = end;
        last.1.clone_from(&point.solution);
        go &= sink(end, &point.solution, &point.currents);
        if changed {
            self.evaluate_changed();
        }
        Some(go)
    }
}

/// The pin drivers a change sets, up to three for a bidirectional pin
/// (none if the pin is not connected or the change is not a pin's).
fn pin_drives(chips: &[Chip], change: Change) -> [Option<PinDrive>; 3] {
    // With supply rails, drivers take fractions of them (see `Driver`).
    let scaled = |chip: &Chip, volts: f64| match chip.rails() {
        Some(_) => volts / chip.timing.vcc,
        None => volts,
    };
    match change {
        Change::Out(chip_index, k, level) => {
            let chip = &chips[chip_index];
            let Timing {
                vcc, transition, ..
            } = chip.timing;
            let to = level.map(|high| if high { scaled(chip, vcc) } else { 0.0 });
            let drive = chip.out_pins[k].map(|(slot, node)| (slot, node, to, transition));
            [drive, None, None]
        }
        Change::Analog(chip_index, k, volts) => {
            let chip = &chips[chip_index];
            let to = Some(scaled(chip, volts));
            let drive =
                chip.analog_pins[k].map(|(slot, node)| (slot, node, to, chip.timing.transition));
            [drive, None, None]
        }
        Change::Io(chip_index, k, wanted) => {
            let chip = &chips[chip_index];
            let Some((out, pull, strong, node)) = chip.io_pins[k] else {
                return [None; 3];
            };
            let (level, pulled, strongly) =
                io_levels(wanted, scaled(chip, chip.timing.vcc), strong.is_some());
            [
                Some((out, node, level, chip.timing.transition)),
                Some((pull, node, pulled, 0.0)),
                strong.map(|slot| (slot, node, strongly, 0.0)),
            ]
        }
        Change::Switch(..) | Change::Wake(_) | Change::Reset(_) => [None; 3],
    }
}

/// What `Io` drive `d` asks of the pin's output, pull and (if `strong`
/// exists) strong pull-up drivers: the voltage each drives (`None`: off).
fn io_levels(drive: IoDrive, vcc: f64, strong: bool) -> (Option<f64>, Option<f64>, Option<f64>) {
    match drive {
        IoDrive::Low => (Some(0.0), None, None),
        IoDrive::High => (Some(vcc), None, None),
        IoDrive::Analog(n) => (Some(vcc * f64::from(n) / 65536.0), None, None),
        IoDrive::StrongPullUp if strong => (None, None, Some(vcc)),
        IoDrive::PullUp | IoDrive::StrongPullUp => (None, Some(vcc), None),
        IoDrive::PullDown => (None, Some(0.0), None),
        IoDrive::Float => (None, None, None),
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
    (t, solution): (f64, &[f64]),
    first: bool,
) -> bool {
    let volts_at = |solution: &[f64], n: Option<usize>| n.map_or(0.0, |i| solution[i]);
    // The level on node `n` with hysteresis, and when it crossed the threshold.
    let read = |n: Option<usize>, old: bool, (vil, vih): (f64, f64)| {
        let volts = volts_at(solution, n);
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
            Some((t0, solution_before)) if level != old => {
                let (volts_before, threshold) =
                    (volts_at(solution_before, n), if level { vih } else { vil });
                let fraction = if volts == volts_before {
                    1.0
                } else {
                    ((threshold - volts_before) / (volts - volts_before)).clamp(0.0, 1.0)
                };
                t0 + fraction * (t - t0)
            }
            _ => t,
        };
        (level, crossed)
    };
    let mut any = false;
    for chip in chips {
        let Timing { vcc, vil, vih, .. } = chip.timing;
        let thresholds = match chip.rails() {
            Some((hi, lo)) => {
                let (lo, span) = (
                    volts_at(solution, lo),
                    volts_at(solution, hi) - volts_at(solution, lo),
                );
                (lo + vil * span / vcc, lo + vih * span / vcc)
            }
            None => (vil, vih),
        };
        let mut changed = false;
        for (k, &n) in chip.input_nodes.iter().enumerate() {
            // At ground (or open) for good.
            if n.is_none() && !first && chip.power.is_none() {
                continue;
            }
            let old = chip.levels[k];
            let (level, crossed) = read(n, old, thresholds);
            if level != old {
                chip.levels[k] = level;
                chip.dirty = true;
                chip.crossed = crossed;
                changed = true;
            }
        }
        for (volts, &n) in chip.analog.iter_mut().zip(&chip.analog_ins) {
            if let Some(n) = n {
                *volts = solution[n];
            }
        }
        if let Some(power) = &mut chip.power {
            let held = power.holds();
            let mut at = t;
            // When RESET or enable last crossed a threshold.
            for (n, level) in [
                (power.reset, &mut power.released),
                (power.enable, &mut power.enabled),
            ] {
                if let Some(n) = n {
                    let (new, crossed) = read(n, *level, thresholds);
                    if new != *level {
                        (*level, at) = (new, crossed);
                    }
                }
            }
            let low = !power.released || !power.enabled;
            match (low, power.low_since) {
                (false, _) => {
                    (
                        power.low_since,
                        power.reset_due,
                        power.pending,
                        power.asserted,
                    ) = (None, None, None, false);
                }
                // Held at power-on, or no minimum pulse: a reset at once.
                (true, None) if first || power.pulse <= 0.0 => {
                    (power.low_since, power.asserted) = (Some(at), true);
                }
                (true, None) => {
                    let due = Some(at + power.pulse);
                    (power.low_since, power.reset_due, power.pending) = (Some(at), due, due);
                    any = true;
                }
                (true, Some(_)) => {}
            }
            if let Some((hi, lo)) = power.supply {
                let span = volts_at(solution, hi) - volts_at(solution, lo);
                if span < power.min_supply {
                    power.powered = false;
                } else if span > power.min_supply + BROWN_OUT_HYSTERESIS || first {
                    power.powered = true;
                }
            }
            if power.holds() != held {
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
        let at = |d| io_levels(d, 3.3, false);
        assert_eq!(at(IoDrive::High), (Some(3.3), None, None));
        assert_eq!(at(IoDrive::Low), (Some(0.0), None, None));
        assert_eq!(at(IoDrive::PullUp), (None, Some(3.3), None));
        assert_eq!(at(IoDrive::PullDown), (None, Some(0.0), None));
        assert_eq!(at(IoDrive::Float), (None, None, None));
        // The strong pull-up if the chip has one, else the usual one.
        assert_eq!(at(IoDrive::StrongPullUp), (None, Some(3.3), None));
        assert_eq!(
            io_levels(IoDrive::StrongPullUp, 3.3, true),
            (None, None, Some(3.3))
        );
        // A DAC code of 128 / 256: half of VCC, on the output driver.
        assert_eq!(at(IoDrive::Analog(128 << 8)), (Some(1.65), None, None));
        assert_eq!(
            io_levels(IoDrive::Analog(0), 5.0, false),
            (Some(0.0), None, None)
        );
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
                delay: 0.0,
                transition: 1e-9,
                rout: 25.0,
                rin: 1e9,
                rpull: 40e3,
                ron: 1.0,
            },
            input_nodes: Vec::new(),
            levels: Vec::new(),
            prev: Vec::new(),
            analog_ins: Vec::new(),
            analog: Vec::new(),
            outputs: Vec::new(),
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
            incoming: Vec::new(),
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

    /// Every point of 60 µs of `elements`, with input `slot` of the user
    /// switch flipped halfway, and the run itself; `solved`: without replay.
    fn points(elements: &str, solved: bool) -> (Vec<Vec<u64>>, Mixed) {
        let netlist: Netlist = serde_json::from_str(elements).unwrap();
        let p = TranParams {
            tstop: 1.0,
            tstep: 1e-5,
            max_step: None,
            method: Default::default(),
            tolerances: Default::default(),
            start: Default::default(),
        };
        let mut run = Mixed::new(&netlist, &p).unwrap();
        if solved {
            run.settled = SettledPoints::default();
        }
        let mut points = Vec::new();
        let load = (run.circuit.devices.iter())
            .position(|d| d.device.id() == "R1")
            .unwrap();
        for step in 1..=60 {
            if step == 30 {
                let slot = run.circuit.inputs_of("S1").unwrap().0;
                run.set_input(slot, 1.0);
            }
            let probes = if step < 45 { vec![] } else { vec![load] };
            run.advance(f64::from(step) * 1e-6, usize::MAX, &probes, |t, x, i| {
                let point = [t].into_iter().chain(x.iter().copied());
                let point = point.chain(i.iter().flatten().copied());
                points.push(point.map(f64::to_bits).collect());
                true
            })
            .unwrap();
            let currents = run.transient.device_currents().iter().flatten();
            points.push(currents.map(|i| i.to_bits()).collect());
        }
        (points, run)
    }

    /// Two clocks, inverters, an analog switch and a switch the user flips,
    /// with the elements `extra` beside them.
    fn clocked(extra: &str) -> String {
        let gate = r#"{"kind":"logic","id":"G1","chip":"74hc04",
            "pins":["a","b","b","c","slow","d","","","","","",""]}"#;
        format!(
            r#"{{"elements":[
                {{"kind":"voltageSource","id":"V1","pos":"5v","neg":"0","volts":5}},
                {{"kind":"logic","id":"K1","chip":"clock","pins":["a"],"model":{{"FREQ":1.7e6}}}},
                {{"kind":"logic","id":"K2","chip":"clock","pins":["slow"],"model":{{"FREQ":9e4}}}},
                {gate},
                {{"kind":"logic","id":"A1","chip":"4066","pins":
                    ["c","out","slow","","","","","","","","",""]}},
                {{"kind":"resistor","id":"R1","a":"out","b":"0","ohms":10000}},
                {{"kind":"resistor","id":"R2","a":"5v","b":"pulled","ohms":4700}},
                {{"kind":"switch","id":"S1","a":"pulled","b":"c"}}{extra}]}}"#
        )
    }

    /// Every point taken from the settled ones equals the solver's.
    #[test]
    fn settled_points_equal_the_solved_ones() {
        let circuit = clocked("");
        let (replayed, run) = points(&circuit, false);
        let known = run.settled.known();
        assert!((2..=16).contains(&known), "{known} points");
        assert!(replayed.len() > 400);
        assert_eq!(replayed, points(&circuit, true).0);
    }

    /// An LED with a capacitor, blinked by a third clock, does not keep the
    /// buses beside it from being taken from settled points while it rests,
    /// and its own voltages stay the solver's.
    #[test]
    fn a_part_at_rest_leaves_the_buses_fast() {
        let blinker = r#",
            {"kind":"logic","id":"K3","chip":"clock","pins":["pin"],"model":{"FREQ":4e4}},
            {"kind":"resistor","id":"R3","a":"pin","b":"lamp","ohms":470},
            {"kind":"capacitor","id":"C1","a":"lamp","b":"0","farads":1e-10},
            {"kind":"diode","id":"D1","anode":"lamp","cathode":"0",
             "model":{"IS":1e-20,"N":1.8,"RS":5,"CJO":2e-11}}"#;
        let circuit = clocked(blinker);
        let (mixed, solved) = (points(&circuit, false), points(&circuit, true));
        let (fast, slow) = (mixed.0.len(), solved.0.len());
        assert!(4 * fast < 3 * slow, "{fast} and {slow} points");
        assert!(mixed.1.settled.known() >= 2);
        // Where a clock's edge has just ended, both have a point.
        let at = |points: &[Vec<u64>], t: f64| {
            points
                .iter()
                .map(|p| p.iter().map(|&v| f64::from_bits(v)).collect::<Vec<_>>())
                .find(|p| (p[0] - t).abs() < 1e-15)
        };
        let mut compared = 0;
        for edge in 1..200 {
            let t = f64::from(edge) * 0.5 / 1.7e6;
            let (Some(a), Some(b)) = (at(&mixed.0, t), at(&solved.0, t)) else {
                continue;
            };
            compared += 1;
            for (a, b) in a[1..].iter().zip(&b[1..]) {
                assert!((a - b).abs() < 5e-3, "{a} and {b} at {t}");
            }
        }
        assert!(compared > 150, "{compared} edges compared");
    }

    /// A pin that charges a capacitor is always solved, and a transistor may
    /// move at any time.
    #[test]
    fn slow_edges_are_solved() {
        let run = |extra: &str| {
            let circuit = format!(
                r#"{{"elements":[
                {{"kind":"voltageSource","id":"V1","pos":"5v","neg":"0","volts":5}},
                {{"kind":"switch","id":"S1","a":"5v","b":"x"}},
                {{"kind":"resistor","id":"R1","a":"x","b":"0","ohms":1000}},
                {{"kind":"logic","id":"K1","chip":"clock","pins":["pin"],"model":{{"FREQ":1e6}}}}{extra}]}}"#
            );
            points(&circuit, false)
        };
        let count = |extra| run(extra).0.len();
        let bare = count(r#",{"kind":"resistor","id":"R2","a":"pin","b":"0","ohms":1000}"#);
        let charging = count(r#",{"kind":"capacitor","id":"C1","a":"pin","b":"0","farads":1e-11}"#);
        assert!(charging > 3 * bare, "{charging} and {bare} points");
        let transistor = r#",{"kind":"bjt","id":"Q1","c":"5v","b":"x","e":"0","polarity":"npn"}"#;
        assert_eq!(run(transistor).1.settled.known(), 0);
    }
}
