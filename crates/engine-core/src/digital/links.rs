//! Serial links between chips that nobody looks at.
//!
//! A display on SPI takes over a million clock pulses per picture. When a
//! microcontroller's clock and data pins go straight to chips that know
//! [`Burst`]s and to nothing else that would notice, and neither net is
//! watched (by a probe or a meter), the sender forecasts whole transfers and
//! [`super::Mixed`] hands their bits to the receivers: no edges, no time
//! points. The two nets then keep their voltage during a transfer.

use super::islands::Islands;
use super::Burst;

/// A clock and a data line from one chip to others.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    /// The sending chip and its clock and data `Io` pins.
    pub sender: usize,
    pub pins: (usize, usize),
    pub receivers: Vec<usize>,
}

/// What a chip has on the circuit's nodes, for finding links.
#[derive(Debug)]
pub struct Wiring<'a> {
    /// Node of each logic input (`None`: ground or open).
    pub inputs: &'a [Option<usize>],
    /// How many of the last logic inputs are bidirectional pins.
    pub io_pins: usize,
    /// Nodes of anything else that drives or senses: outputs, analog pins, reset.
    pub others: Vec<usize>,
    /// The logic inputs that take bursts.
    pub burst_inputs: Option<(usize, usize)>,
    /// Voltage of a pin driven High, and what the inputs need to read High.
    pub high: f64,
    pub needs: f64,
}

/// Share of the sender's High that a light load leaves at least (assumed).
const LOADED: f64 = 0.9;

/// The links among `chips`. `heavy`: nodes that a part may pull away from
/// their level; `watched`: nodes whose waveform somebody wants.
pub fn find(
    chips: &[Wiring<'_>],
    islands: &Islands,
    heavy: &[usize],
    watched: &[usize],
) -> Vec<Link> {
    let mut links: Vec<Link> = Vec::new();
    for (receiver, chip) in chips.iter().enumerate() {
        let Some((clock, data)) = chip.burst_inputs else {
            continue;
        };
        let (Some(clock), Some(data)) = (chip.inputs[clock], chip.inputs[data]) else {
            continue;
        };
        let lines = [clock, data].map(|n| islands.of(n));
        let on_lines = |n: usize| islands.of(n).is_some_and(|i| lines.contains(&Some(i)));
        let disturbed = lines[0] == lines[1]
            || lines.contains(&None)
            || [clock, data].iter().any(|&n| islands.is_slow(n))
            || heavy.iter().chain(watched).any(|&n| on_lines(n))
            || chips.iter().any(|c| c.others.iter().any(|&n| on_lines(n)));
        if disturbed {
            continue;
        }
        // Every logic input on the lines is a receiver's own, but for the sender's pins.
        let mut sender = None;
        let mut receivers = Vec::new();
        let mut clear = true;
        for (k, c) in chips.iter().enumerate() {
            let touching: Vec<usize> = (0..c.inputs.len())
                .filter(|&i| c.inputs[i].is_some_and(on_lines))
                .collect();
            if touching.is_empty() {
                continue;
            }
            let at = |n: usize| touching.iter().copied().find(|&i| c.inputs[i] == Some(n));
            let (Some(clock), Some(data), 2) = (at(clock), at(data), touching.len()) else {
                clear = false;
                break;
            };
            if c.burst_inputs == Some((clock, data)) {
                receivers.push(k);
                continue;
            }
            let first_io = c.inputs.len() - c.io_pins;
            clear &= sender.is_none() && clock >= first_io && data >= first_io;
            if !clear {
                break;
            }
            sender = Some((k, (clock - first_io, data - first_io)));
        }
        let Some((sender, pins)) = sender.filter(|_| clear) else {
            continue;
        };
        let high = LOADED * chips[sender].high;
        let link = Link {
            sender,
            pins,
            receivers,
        };
        if link.receivers.iter().all(|&r| high >= chips[r].needs) && !links.contains(&link) {
            debug_assert!(link.receivers.contains(&receiver));
            links.push(link);
        }
    }
    links
}

/// A burst on its way into a receiver.
#[derive(Debug)]
pub struct Incoming {
    pub sender: usize,
    pub burst: Burst,
    /// Bits taken so far.
    pub taken: u32,
}

impl Incoming {
    /// How many of its bits have been clocked by time `t`.
    pub fn due(&self, t: f64) -> u32 {
        let Burst {
            first,
            period,
            count,
            ..
        } = self.burst;
        if t < first {
            return 0;
        }
        // Half a period off an edge neither way.
        let clocked = ((t - first) / period + 1.0).floor();
        if clocked >= f64::from(count) {
            count
        } else {
            clocked as u32
        }
    }
}
