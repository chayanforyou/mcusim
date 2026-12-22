//! The parts of a circuit that cannot affect each other.
//!
//! The nodes that ideal constant sources hold, ground among them, divide a
//! circuit into islands: whatever happens on one leaves the others alone.

use crate::circuit::Circuit;
use crate::device::Memory;

/// Which island each node is on.
#[derive(Debug)]
pub struct Islands {
    /// The island's number by node; `None`: held by a source.
    of: Vec<Option<usize>>,
    /// Whether an island has a part whose past matters ([`Memory`]).
    slow: Vec<bool>,
}

impl Islands {
    pub fn new(circuit: &Circuit) -> Self {
        let nodes = circuit.node_count();
        let devices = || circuit.devices.iter().map(|placed| &placed.device);
        // Nodes held by sources, from ground outwards.
        let mut held = vec![false; nodes];
        loop {
            let before = held.clone();
            for device in devices().filter(|device| device.is_constant_voltage()) {
                let ends = device.terminals();
                if ends.iter().any(|end| end.0.map_or(true, |n| held[n])) {
                    ends.iter()
                        .filter_map(|end| end.0)
                        .for_each(|n| held[n] = true);
                }
            }
            if held == before {
                break;
            }
        }
        // Each node starts on its own island; a device joins the ones it touches.
        let mut of: Vec<Option<usize>> = (0..nodes).map(|n| (!held[n]).then_some(n)).collect();
        for device in devices() {
            let mut touched = (device.coupled_nodes().iter())
                .filter_map(|n| of[n.0?])
                .collect::<Vec<_>>();
            touched.sort_unstable();
            let Some(&first) = touched.first() else {
                continue;
            };
            for island in of.iter_mut().flatten() {
                if touched.contains(island) {
                    *island = first;
                }
            }
        }
        let mut slow = vec![false; nodes];
        for device in devices().filter(|device| device.memory() != Memory::None) {
            for island in device.coupled_nodes().iter().filter_map(|n| of[n.0?]) {
                slow[island] = true;
            }
        }
        Self { of, slow }
    }

    /// The island of node `n`, unless a source holds the node.
    pub fn of(&self, n: usize) -> Option<usize> {
        self.of[n]
    }

    /// Whether an edge at node `n` meets a part whose past matters.
    pub fn is_slow(&self, n: usize) -> bool {
        self.of[n].is_some_and(|island| self.slow[island])
    }
}
