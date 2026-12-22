//! Parts whose state changes while the simulation runs: switches, push
//! buttons, potentiometers (set from outside through device inputs) and
//! relays (whose contact follows the coil current).

use crate::device::{Ctx, Device, Memory, Node, Slots, Solution, Stamper};

use super::basic::inductor;
use super::params::{param, read, ModelParams, Param};

/// Single-pole switch between `a` and `b`. Input 0: 1 = closed, 0 = open.
#[derive(Debug, Clone)]
pub struct Switch {
    /// Element id.
    pub id: String,
    /// Terminals.
    pub a: Node,
    /// See `a`.
    pub b: Node,
    /// Closed at the start.
    pub closed: bool,
    /// On and off resistance (Ω).
    pub ron: f64,
    /// See `ron`.
    pub roff: f64,
}

impl Device for Switch {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.a, self.b]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        // Open, it is still `roff`.
        vec![(self.a, self.b)]
    }

    fn input_count(&self) -> usize {
        1
    }

    fn initial_inputs(&self) -> Vec<f64> {
        vec![f64::from(u8::from(self.closed))]
    }

    fn memory(&self) -> Memory {
        Memory::None
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let on = ctx.input(at, 0) >= 0.5;
        stamper.conductance(self.a, self.b, 1.0 / if on { self.ron } else { self.roff });
    }
}

/// Changeover switch: `com` connects to `nc` (input 0 = 0) or `no` (input 0 = 1).
#[derive(Debug, Clone)]
pub struct Changeover {
    /// Element id.
    pub id: String,
    /// Pins `[com, nc, no]`.
    pub pins: [Node; 3],
    /// Starts on `no`.
    pub to_no: bool,
    /// On and off resistance (Ω).
    pub ron: f64,
    /// See `ron`.
    pub roff: f64,
}

impl Device for Changeover {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        self.pins.to_vec()
    }

    fn input_count(&self) -> usize {
        1
    }

    fn initial_inputs(&self) -> Vec<f64> {
        vec![f64::from(u8::from(self.to_no))]
    }

    fn memory(&self) -> Memory {
        Memory::None
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        contacts(
            stamper,
            self.pins,
            ctx.input(at, 0) >= 0.5,
            self.ron,
            self.roff,
        );
    }
}

/// `com`–`nc` and `com`–`no` contact resistances for a changeover contact.
fn contacts(s: &mut Stamper<'_>, [com, nc, no]: [Node; 3], to_no: bool, ron: f64, roff: f64) {
    let (g_on, g_off) = (1.0 / ron, 1.0 / roff);
    s.conductance(com, nc, if to_no { g_off } else { g_on });
    s.conductance(com, no, if to_no { g_on } else { g_off });
}

/// Potentiometer: track `a`–`b` of `ohms`, wiper `w`. Input 0: wiper
/// position from 0 (at `a`) to 1 (at `b`).
#[derive(Debug, Clone)]
pub struct Potentiometer {
    /// Element id.
    pub id: String,
    /// Pins `[a, wiper, b]`.
    pub pins: [Node; 3],
    /// Track resistance (Ω).
    pub ohms: f64,
    /// Wiper position at the start (0..1).
    pub position: f64,
}

/// Smallest share of the track between the wiper and an end, so a wiper at
/// an end is a small resistance rather than a short.
const WIPER_MIN: f64 = 1e-6;

impl Device for Potentiometer {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        self.pins.to_vec()
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        let [a, w, b] = self.pins;
        vec![(a, w), (w, b)]
    }

    fn input_count(&self) -> usize {
        1
    }

    fn initial_inputs(&self) -> Vec<f64> {
        vec![self.position]
    }

    fn memory(&self) -> Memory {
        Memory::None
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let [a, w, b] = self.pins;
        let pos = ctx.input(at, 0).clamp(0.0, 1.0);
        stamper.conductance(a, w, 1.0 / (self.ohms * pos.max(WIPER_MIN)));
        stamper.conductance(w, b, 1.0 / (self.ohms * (1.0 - pos).max(WIPER_MIN)));
    }
}

/// What a [`Variable`] element is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum VariableKind {
    /// A resistance (Ω) between `a` and `b`.
    Resistor,
    /// A voltage (V) at `a` over `b`, behind `rout`.
    Voltage,
    /// A current (A) pushed out of `a` into the circuit (and back into `b`).
    Current,
}

/// Two-terminal element whose value is input 0, set while running: the
/// quantity a sensor turns into a resistance, a voltage or a current.
#[derive(Debug, Clone)]
pub struct Variable {
    /// Element id.
    pub id: String,
    /// Terminals.
    pub a: Node,
    /// See `a`.
    pub b: Node,
    /// Resistor, voltage or current.
    pub what: VariableKind,
    /// Value at the start.
    pub value: f64,
    /// Output resistance of a voltage (Ω).
    pub rout: f64,
}

impl Device for Variable {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.a, self.b]
    }

    fn dc_links(&self) -> Vec<(Node, Node)> {
        match self.what {
            VariableKind::Current => Vec::new(),
            VariableKind::Resistor | VariableKind::Voltage => vec![(self.a, self.b)],
        }
    }

    fn input_count(&self) -> usize {
        1
    }

    fn initial_inputs(&self) -> Vec<f64> {
        vec![self.value]
    }

    fn memory(&self) -> Memory {
        Memory::None
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let v = ctx.input(at, 0);
        match self.what {
            VariableKind::Resistor => stamper.conductance(self.a, self.b, 1.0 / v.max(1e-6)),
            VariableKind::Voltage => {
                // Norton equivalent: v / rout into `a`, rout across.
                stamper.conductance(self.a, self.b, 1.0 / self.rout);
                stamper.current(self.b, self.a, v / self.rout);
            }
            VariableKind::Current => stamper.current(self.b, self.a, v),
        }
    }
}

/// Relay parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
#[allow(missing_docs)]
pub struct RelayParams {
    pub rcoil: f64,
    pub lcoil: f64,
    pub ion: f64,
    pub ioff: f64,
    pub ron: f64,
    pub roff: f64,
}

/// Defaults: a small 5 V signal relay (70 Ω coil, pulls in at 3.75 V).
const RELAY: [Param; 6] = [
    param(&["RCOIL"], 70.0),
    param(&["LCOIL"], 0.2),
    param(&["ION"], 53e-3),
    param(&["IOFF"], 7e-3),
    param(&["RON"], 0.05),
    param(&["ROFF"], 1e9),
];

impl RelayParams {
    /// Read parameters (unknown names are an error).
    pub fn from_model(given: &ModelParams) -> Result<Self, String> {
        let [rcoil, lcoil, ion, ioff, ron, roff] = read("relay", &RELAY, given)?;
        if [rcoil, lcoil, ion, ron, roff].iter().any(|x| *x <= 0.0) || !(0.0..ion).contains(&ioff) {
            return Err(
                "relay RCOIL, LCOIL, ION, RON, ROFF must be > 0 and 0 <= IOFF < ION".into(),
            );
        }
        Ok(Self {
            rcoil,
            lcoil,
            ion,
            ioff,
            ron,
            roff,
        })
    }
}

/// Relay: coil `RCOIL` + `LCOIL` between `coil_a` and `coil_b`; changeover
/// contact `[com, nc, no]`. The contact moves to `no` once the coil current
/// (either direction) reaches `ION` and back once it falls below `IOFF`,
/// checked at every accepted time point. Input 0: contact on `no`.
#[derive(Debug, Clone)]
pub struct Relay {
    /// Element id.
    pub id: String,
    /// Coil terminals.
    pub coil: [Node; 2],
    /// Contact pins `[com, nc, no]`.
    pub contact: [Node; 3],
    /// Parameters.
    pub params: RelayParams,
}

impl Device for Relay {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        [self.coil.as_slice(), self.contact.as_slice()].concat()
    }

    fn branch_count(&self) -> usize {
        1
    }

    fn branch_is_state(&self) -> bool {
        true
    }

    fn internal_count(&self) -> usize {
        1
    }

    fn state_count(&self) -> usize {
        2
    }

    fn input_count(&self) -> usize {
        1
    }

    fn after_step(&self, x: &Solution<'_>, at: Slots, inputs: &mut [f64]) -> bool {
        let i = x.branch(at, 0).abs();
        let on = inputs[0] >= 0.5;
        let next = if on {
            i >= self.params.ioff
        } else {
            i >= self.params.ion
        };
        inputs[0] = f64::from(u8::from(next));
        next != on
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let [a, b] = self.coil;
        let mid = stamper.internal(at, 0);
        stamper.conductance(a, mid, 1.0 / self.params.rcoil);
        inductor(stamper, ctx, mid, b, self.params.lcoil, at.branch, at.state);
        contacts(
            stamper,
            self.contact,
            ctx.input(at, 0) >= 0.5,
            self.params.ron,
            self.params.roff,
        );
    }
}

/// Pin driver (see [`crate::netlist::ElementSpec::Driver`]). Inputs:
/// `[from, to, t0, trise, on]`.
#[derive(Debug, Clone)]
pub struct Driver {
    /// Element id.
    pub id: String,
    /// Driven node.
    pub node: Node,
    /// Output resistance (Ω).
    pub rout: f64,
    /// Voltage at the start.
    pub volts: f64,
    /// Driving at the start.
    pub on: bool,
    /// Supply rails (high, low): the driven value is a fraction of them.
    pub rails: Option<(Node, Node)>,
}

/// Leakage of a pin in high impedance (S), so a node driven only by it is
/// never floating.
const HI_Z: f64 = 1e-9;

impl Driver {
    /// Driver input slots: start and end voltage of the ramp, its start time
    /// and duration, and whether the pin drives at all.
    pub const FROM: usize = 0;
    /// See [`Self::FROM`].
    pub const TO: usize = 1;
    /// See [`Self::FROM`].
    pub const T0: usize = 2;
    /// See [`Self::FROM`].
    pub const TRISE: usize = 3;
    /// See [`Self::FROM`].
    pub const ON: usize = 4;

    /// Driven voltage at time `t` for inputs `i`.
    pub fn volts_at(i: &[f64], t: f64) -> f64 {
        let (from, to, t0, trise) = (i[Self::FROM], i[Self::TO], i[Self::T0], i[Self::TRISE]);
        if trise <= 0.0 || t >= t0 + trise {
            to
        } else if t <= t0 {
            from
        } else {
            from + (to - from) * (t - t0) / trise
        }
    }
}

impl Device for Driver {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        match self.rails {
            None => vec![self.node],
            Some((hi, lo)) => vec![self.node, hi, lo],
        }
    }

    fn input_count(&self) -> usize {
        5
    }

    fn initial_inputs(&self) -> Vec<f64> {
        vec![
            self.volts,
            self.volts,
            0.0,
            0.0,
            f64::from(u8::from(self.on)),
        ]
    }

    fn memory(&self) -> Memory {
        Memory::None
    }

    fn is_light_load(&self) -> bool {
        true
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let i = &ctx.states.inputs[at.input..at.input + 5];
        let on = i[Self::ON] >= 0.5;
        let Some((hi, lo)) = self.rails else {
            let g = if on { 1.0 / self.rout } else { HI_Z };
            stamper.conductance(self.node, Node::GROUND, g);
            if on {
                stamper.current(Node::GROUND, self.node, g * Self::volts_at(i, ctx.time));
            }
            return;
        };
        // Push-pull between the rails: f / rout up, (1 − f) / rout down,
        // so the pin sits at V(lo) + f·(V(hi) − V(lo)) behind `rout`. Both
        // are stamped (zero when off), so the matrix pattern does not
        // change with the pin's state; the off leak goes to `lo`.
        let (up, down) = if on {
            let f = Self::volts_at(i, ctx.time).clamp(0.0, 1.0);
            (f / self.rout, (1.0 - f) / self.rout)
        } else {
            (0.0, HI_Z)
        };
        stamper.conductance(self.node, hi, up);
        stamper.conductance(self.node, lo, down);
    }
}

/// Logic input pin (see [`crate::netlist::ElementSpec::LogicInput`]): `rin`
/// to ground and the input's protection diodes to ground and `vcc`.
///
/// The diodes are piecewise linear: off (no current; stamped as zero, so
/// that the matrix pattern stays the same when one starts to conduct) within `CLAMP_KNEE` of the rails (ground and `vcc`, or `TOLERANT` for a
/// 5 V tolerant input), then `CLAMP_OHMS`. Between the rails
/// the pin is exactly the plain `rin` resistor. Being piecewise linear it
/// reports segment changes (`Ctx::switched`) instead of being nonlinear, so
/// a circuit that is otherwise linear keeps its one solve per point.
#[derive(Debug, Clone)]
pub struct LogicInput {
    /// Element id.
    pub id: String,
    /// Input node.
    pub node: Node,
    /// Input resistance to ground (Ω).
    pub rin: f64,
    /// Supply voltage of the clamp to the upper rail (V).
    pub vcc: f64,
    /// Chip supply (high, low): `rin` and the clamps return to `low`
    /// (assumed: both clamps, which keeps every pin current within the
    /// chip's VDD and VSS pins).
    pub rails: Option<(Node, Node)>,
    /// 5 V tolerant: the upper clamp starts at `TOLERANT` (or `vcc` if
    /// higher).
    pub tolerant: bool,
}

/// Forward voltage where a CMOS input's protection diode starts to conduct
/// (V) and its resistance beyond (Ω). Assumed typical: 74HC datasheets rate
/// the clamp current (±20 mA) from 0.5 V beyond the rails.
const CLAMP_KNEE: f64 = 0.6;
/// See [`CLAMP_KNEE`].
const CLAMP_OHMS: f64 = 10.0;
/// Where a 5 V tolerant input's upper clamp starts (V, plus the knee): a
/// 5 V logic signal into such a 3.3 V input draws no clamp current. Other
/// inputs clamp above their supply.
const TOLERANT: f64 = 5.0;

impl Device for LogicInput {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        match self.rails {
            None => vec![self.node],
            Some((hi, lo)) => vec![self.node, hi, lo],
        }
    }

    /// The segment (-1 below, 0 between, 1 above the rails) of the last stamp.
    fn state_count(&self) -> usize {
        1
    }

    fn memory(&self) -> Memory {
        Memory::None
    }

    fn is_light_load(&self) -> bool {
        true
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let reference = self.rails.map_or(Node::GROUND, |r| r.1);
        stamper.conductance(self.node, reference, 1.0 / self.rin);
        let v = ctx.voltage_at(self.node) - ctx.voltage_at(reference);
        let top = if self.tolerant {
            self.vcc.max(TOLERANT)
        } else {
            self.vcc
        };
        let (lo, hi) = (-CLAMP_KNEE, top + CLAMP_KNEE);
        let (segment, edge) = if v > hi {
            (1.0, hi)
        } else if v < lo {
            (-1.0, lo)
        } else {
            (0.0, f64::NAN)
        };
        if ctx.states.now[at.state] != segment {
            ctx.states.now[at.state] = segment;
            ctx.switched = true;
        }
        if segment == 0.0 {
            stamper.conductance(self.node, reference, 0.0);
            return;
        }
        // i = (v - edge) / CLAMP_OHMS out of the node.
        let g = 1.0 / CLAMP_OHMS;
        stamper.conductance(self.node, reference, g);
        stamper.current(self.node, reference, -g * edge);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::device::{Mode, States};
    use crate::linalg::Triplets;

    /// A clamp that starts to conduct changes values only: a new matrix
    /// pattern would be sorted and ordered again at every edge of a bus
    /// pulled up beyond the chip's supply.
    #[test]
    fn a_clamp_keeps_the_matrix_pattern() {
        let pin = LogicInput {
            id: "U:A".into(),
            node: Node(Some(0)),
            rin: 1e9,
            vcc: 3.3,
            rails: None,
            tolerant: false,
        };
        let stamped = |volts: f64| {
            let (mut a, mut z) = (Triplets::new(1), vec![0.0]);
            let mut ctx = Ctx {
                iterate: &[volts],
                states: &mut States::new(1),
                mode: Mode::Transient,
                time: 0.0,
                integration: None,
                source_scale: 1.0,
                gmin: 0.0,
                limited: false,
                switched: false,
            };
            pin.stamp(
                &mut Stamper::new(&mut a, &mut z, 1),
                &mut ctx,
                Slots::default(),
            );
            let at: Vec<_> = a.entries().iter().map(|e| (e.0, e.1)).collect();
            (at, a.entries().iter().map(|e| e.2).sum::<f64>())
        };
        let (inside, above, below) = (stamped(2.0), stamped(5.0), stamped(-2.0));
        assert_eq!(inside.0, above.0);
        assert_eq!(inside.0, below.0);
        assert_eq!(
            inside.1, 1e-9,
            "only the input resistance between the rails"
        );
        assert!(above.1 > 0.09 && below.1 > 0.09);
    }
}
