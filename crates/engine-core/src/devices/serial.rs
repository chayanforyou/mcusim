//! Serial transmitter: a voltage source that sends UART frames. Bytes arrive
//! as a device input while the circuit runs (text typed into the Serial tab);
//! each is scheduled after the previous frame, so typing faster than the
//! line can carry queues rather than garbles. Bit edges are breakpoints.

use serde::{Deserialize, Serialize};

use crate::device::{Ctx, Device, Node, Slots, Stamper};

/// Parity bit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Parity {
    /// No parity bit.
    #[default]
    None,
    /// Even number of ones over data and parity.
    Even,
    /// Odd number of ones over data and parity.
    Odd,
}

/// Line settings.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Line {
    /// Bits per second (> 0).
    pub baud: f64,
    /// Data bits (5..=9).
    pub bits: u32,
    /// Parity bit.
    pub parity: Parity,
    /// Stop bits (1 or 2).
    pub stop: u32,
    /// Idle low and start bit high (RS-232 levels after a non-inverting buffer).
    pub invert: bool,
    /// Voltage of a high level (low is 0 V).
    pub high: f64,
}

impl Line {
    /// Bits in one frame: start, data, parity, stop.
    pub fn frame_bits(&self) -> u32 {
        1 + self.bits + u32::from(self.parity != Parity::None) + self.stop
    }

    /// Frame duration (s).
    pub fn frame_time(&self) -> f64 {
        f64::from(self.frame_bits()) / self.baud
    }

    /// Logical value (mark = true) of bit `k` of the frame carrying `byte`.
    pub fn bit(&self, byte: u32, k: u32) -> bool {
        let data = self.bits;
        if k == 0 {
            return false;
        }
        if k <= data {
            return byte >> (k - 1) & 1 == 1;
        }
        if k == data + 1 && self.parity != Parity::None {
            let ones = (byte & ((1 << data) - 1)).count_ones();
            return (ones % 2 == 1) == (self.parity == Parity::Even);
        }
        true
    }
}

/// Input slots.
pub mod input {
    /// Write a byte (0..=255, or up to 511 with 9 data bits) to send it.
    pub const SEND: usize = 0;
    /// Bookkeeping, not set from outside: bytes scheduled so far.
    pub const COUNT: usize = 1;
    /// End time of the last scheduled frame.
    pub const END: usize = 2;
    /// Ring of (start time, byte) pairs.
    pub const RING: usize = 3;
    /// Frames the ring holds (bytes queued beyond this while it is full are dropped).
    pub const SLOTS: usize = 256;
    /// Number of input slots.
    pub const TOTAL: usize = RING + 2 * SLOTS;
}

/// Edge time as a fraction of a bit.
const EDGE: f64 = 0.01;

/// Serial transmitter between `pos` (TX) and `neg` (reference), an ideal source.
#[derive(Debug, Clone)]
pub struct SerialTx {
    /// Element id.
    pub id: String,
    /// TX.
    pub pos: Node,
    /// Reference.
    pub neg: Node,
    /// Line settings.
    pub line: Line,
}

impl SerialTx {
    /// Scheduled frames as (start, byte), from the inputs.
    fn frames<'a>(&self, i: &'a [f64]) -> impl Iterator<Item = (f64, u32)> + 'a {
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let n = (i[input::COUNT] as usize).min(input::SLOTS);
        (0..n).map(move |s| {
            let at = input::RING + 2 * s;
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            (i[at], i[at + 1] as u32)
        })
    }

    /// Logical line level at `t` (mark = true) and the level of the bit before, if inside an edge.
    fn level(&self, i: &[f64], t: f64) -> f64 {
        let l = &self.line;
        let tb = 1.0 / l.baud;
        let logical = |m: bool| if m != l.invert { 1.0 } else { 0.0 };
        for (start, byte) in self.frames(i) {
            let x = (t - start) / tb;
            if x < 0.0 || x >= f64::from(l.frame_bits()) {
                continue;
            }
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let k = x.floor() as u32;
            let now = logical(l.bit(byte, k));
            let before = if k == 0 {
                logical(true)
            } else {
                logical(l.bit(byte, k - 1))
            };
            let f = x - x.floor();
            return if f < EDGE {
                before + (now - before) * f / EDGE
            } else {
                now
            };
        }
        // Between frames the line idles at mark; the end of a frame (stop bit)
        // is mark too, so no edge is needed there.
        logical(true)
    }
}

/// Schedule `byte` at time `t`: after the last frame, or now if the line is idle.
pub fn send(line: &Line, i: &mut [f64], byte: f64, t: f64) {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let count = i[input::COUNT] as usize;
    let slot = count % input::SLOTS;
    let at = input::RING + 2 * slot;
    // The slot to reuse still holds a frame not yet sent: the queue is full.
    if count >= input::SLOTS && i[at] + line.frame_time() > t {
        return;
    }
    let start = i[input::END].max(t);
    i[at] = start;
    i[at + 1] = byte.round().clamp(0.0, f64::from((1u32 << line.bits) - 1));
    i[input::END] = start + line.frame_time();
    #[allow(clippy::cast_precision_loss)]
    {
        i[input::COUNT] = (count + 1) as f64;
    }
}

impl Device for SerialTx {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.pos, self.neg]
    }

    fn branch_count(&self) -> usize {
        1
    }

    fn input_count(&self) -> usize {
        input::TOTAL
    }

    fn initial_inputs(&self) -> Vec<f64> {
        vec![0.0; input::TOTAL]
    }

    fn set_input(&self, inputs: &mut [f64], k: usize, value: f64, t: f64) {
        if k == input::SEND {
            send(&self.line, inputs, value, t);
        }
    }

    fn next_breakpoint(&self, t: f64, i: &[f64]) -> Option<f64> {
        let tb = 1.0 / self.line.baud;
        let n = self.line.frame_bits();
        let after = t + 1e-6 * tb;
        self.frames(i)
            .filter(|&(start, _)| start + f64::from(n) * tb > after)
            .flat_map(|(start, _)| {
                (0..n).flat_map(move |k| {
                    let edge = start + f64::from(k) * tb;
                    [edge, edge + EDGE * tb]
                })
            })
            .filter(|&b| b > after)
            .min_by(f64::total_cmp)
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let i = &ctx.states.inputs[at.input..at.input + input::TOTAL];
        let v = self.level(i, ctx.time) * self.line.high * ctx.source_scale;
        stamper.voltage(self.pos, self.neg, at.branch, v);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tx(parity: Parity) -> SerialTx {
        SerialTx {
            id: "T".into(),
            pos: Node(None),
            neg: Node(None),
            line: Line {
                baud: 1000.0,
                bits: 8,
                parity,
                stop: 1,
                invert: false,
                high: 5.0,
            },
        }
    }

    #[test]
    fn frame_bits_and_parity() {
        let l = tx(Parity::Even).line;
        assert_eq!(l.frame_bits(), 11);
        // 0x03 has two ones: even parity bit 0, odd parity bit 1.
        assert!(!l.bit(0x03, 9));
        assert!(tx(Parity::Odd).line.bit(0x03, 9));
        assert!(l.bit(0x03, 10));
    }

    #[test]
    fn bytes_queue_one_after_another() {
        let d = tx(Parity::None);
        let mut i = d.initial_inputs();
        d.set_input(&mut i, input::SEND, f64::from(b'A'), 0.5e-3);
        d.set_input(&mut i, input::SEND, f64::from(b'B'), 0.6e-3);
        // 'A' = 0x41 = 0100_0001: start low, d0 high, d1 low ... d6 high, d7 low, stop high.
        let mid = |k: f64| 0.5e-3 + (k + 0.5) * 1e-3;
        let bits: Vec<f64> = (0..10).map(|k| d.level(&i, mid(f64::from(k)))).collect();
        assert_eq!(bits, [0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0]);
        // 'B' starts when 'A' ends, 10 ms later.
        assert_eq!(d.level(&i, 10.5e-3 + 0.5e-3), 0.0);
        assert_eq!(d.level(&i, 0.4e-3), 1.0);
        // Breakpoints on the bit edges.
        let b = d.next_breakpoint(0.0, &i).unwrap();
        assert!((b - 0.5e-3).abs() < 1e-12);
        let b = d.next_breakpoint(0.5e-3 + 0.02e-3, &i).unwrap();
        assert!((b - 1.5e-3).abs() < 1e-12);
    }
}
