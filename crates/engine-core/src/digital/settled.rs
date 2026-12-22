//! The settled points of a circuit, kept to be met again.
//!
//! Between chips' pins, resistors and constant supplies nothing stores charge,
//! so once every pin has finished its edge the voltages follow from what the
//! pins drive, whatever happened before. A bus runs through the same few
//! combinations of levels (clock and data, high and low) millions of times:
//! each is solved once, and [`super::Mixed`] then takes the point from here
//! instead of the analog solver.
//!
//! Capacitors, inductors and diodes elsewhere do not matter while they rest.
//! They are on other [`islands`](super::islands) of the circuit; a pin's edge is taken from here if
//! its island has no such part and the others are at rest. A circuit with a
//! part that may move on its own (a transistor, a 555, a signal source) is
//! always solved.

use crate::circuit::Circuit;
use crate::device::Memory;

use super::islands::Islands;

/// What an inactive driver counts as (no pin drives this voltage).
const OFF: f64 = f64::MAX;

/// Most points kept. A bus meets a handful; a ramping DAC never the same one
/// twice, and starts afresh here instead of filling the memory.
const MAX_POINTS: usize = 64;

/// The circuit at rest with its pins driving `drives`.
#[derive(Debug)]
pub struct SettledPoint {
    drives: Vec<f64>,
    pub solution: Vec<f64>,
    /// Device states (the segments of piecewise linear devices).
    pub states: Vec<f64>,
    /// Terminal currents of the probed devices.
    pub currents: Vec<Vec<f64>>,
}

/// The points met so far and where the circuit is among them.
#[derive(Debug, Default)]
pub struct SettledPoints {
    /// Every part comes to rest, so that points can be taken from here at all.
    usable: bool,
    /// Place in `drives` of the driver at each input slot (`usize::MAX`: none).
    place: Vec<usize>,
    /// Whether the circuit follows each driver at once: nothing in its island
    /// stores charge or flux.
    immediate: Vec<bool>,
    /// What each driver drives now, or [`OFF`].
    drives: Vec<f64>,
    /// `drives` after the changes looked up last.
    next_drives: Vec<f64>,
    points: Vec<SettledPoint>,
    /// The point the circuit rests at, if it is a known one.
    present: Option<usize>,
    /// When the latest edge ends (s).
    settled_at: f64,
    /// Something that stores charge or flux has moved since the points were met.
    disturbed: bool,
    /// The devices whose currents the points hold.
    probes: Vec<usize>,
}

impl SettledPoints {
    /// For `circuit`, whose pin drivers start at input slots `drivers` with
    /// the given drives (`None`: off).
    pub fn new(circuit: &Circuit, drivers: impl Iterator<Item = (usize, Option<f64>)>) -> Self {
        let devices = &circuit.devices;
        let usable = devices.iter().all(|p| p.device.memory() != Memory::Lasting);
        let mut place = vec![usize::MAX; circuit.input_count];
        let (mut drives, mut immediate) = (Vec::new(), Vec::new());
        if usable {
            let islands = Islands::new(circuit);
            for (slot, drive) in drivers {
                place[slot] = drives.len();
                drives.push(drive.unwrap_or(OFF));
                let driver = devices
                    .iter()
                    .find(|p| p.at.input == slot && p.device.input_count() > 0);
                let nodes = driver.map_or(Vec::new(), |p| p.device.coupled_nodes());
                immediate.push(
                    !nodes
                        .iter()
                        .any(|n| n.0.is_some_and(|n| islands.is_slow(n))),
                );
            }
        }
        Self {
            usable,
            place,
            immediate,
            drives,
            ..Self::default()
        }
    }

    /// The driver at `slot` starts an edge to `drive` that ends at `until`.
    pub fn drive(&mut self, slot: usize, drive: Option<f64>, until: f64) {
        if self.usable {
            let driver = self.place[slot];
            self.drives[driver] = drive.unwrap_or(OFF);
            self.disturbed |= !self.immediate[driver];
            self.moves(until);
        }
    }

    /// Something other than a pin driver changes, until `until`: a chip's
    /// analog switch or an input set by the user. No point holds any more.
    pub fn forget(&mut self, until: f64) {
        self.disturbed = true;
        self.moves(until);
    }

    fn moves(&mut self, until: f64) {
        self.present = None;
        self.settled_at = self.settled_at.max(until);
    }

    /// The point the solver reaches at `t` is to be learned, if the circuit rests there.
    pub fn wants(&self, t: f64) -> bool {
        self.usable && self.present.is_none() && t >= self.settled_at
    }

    /// The circuit rests, with `probes` probed, at the point the solver found.
    pub fn learn(
        &mut self,
        probes: &[usize],
        solution: &[f64],
        states: &[f64],
        currents: &[Vec<f64>],
    ) {
        if self.probes != probes || std::mem::take(&mut self.disturbed) {
            self.probes = probes.to_vec();
            self.points.clear();
        }
        self.present = self.find(&self.drives);
        if self.present.is_some() {
            return;
        }
        if self.points.len() == MAX_POINTS {
            self.points.clear();
        }
        self.present = Some(self.points.len());
        self.points.push(SettledPoint {
            drives: self.drives.clone(),
            solution: solution.to_vec(),
            states: states.to_vec(),
            currents: currents.to_vec(),
        });
    }

    fn find(&self, drives: &[f64]) -> Option<usize> {
        self.points.iter().position(|point| point.drives == drives)
    }

    /// How many points are known.
    #[cfg(test)]
    pub fn known(&self) -> usize {
        self.points.len()
    }

    /// Whether the circuit rests at a known point, with `probes` probed.
    pub fn at_rest(&self, probes: &[usize]) -> bool {
        self.present.is_some() && self.probes == probes
    }

    /// The point the circuit rests at.
    pub fn present(&self) -> Option<&SettledPoint> {
        self.present.map(|index| &self.points[index])
    }

    /// The point the circuit comes to after the drivers' `changes` (slot,
    /// drive), if it comes there at once and the point is known.
    pub fn after(&mut self, changes: impl Iterator<Item = (usize, Option<f64>)>) -> Option<usize> {
        self.next_drives.clone_from(&self.drives);
        for (slot, drive) in changes {
            let driver = self.place[slot];
            if !self.immediate[driver] {
                return None;
            }
            self.next_drives[driver] = drive.unwrap_or(OFF);
        }
        self.find(&self.next_drives)
    }

    /// Move to the point found by [`Self::after`], at rest from `t` on.
    pub fn rest_at(&mut self, point: usize, t: f64) -> &SettledPoint {
        std::mem::swap(&mut self.drives, &mut self.next_drives);
        (self.present, self.settled_at) = (Some(point), t);
        &self.points[point]
    }
}
