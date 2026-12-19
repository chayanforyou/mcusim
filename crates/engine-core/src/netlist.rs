//! Serialisable circuit description shared by the UI, the worker and tests.
//!
//! Nodes are named by strings. The names `0` and `gnd` (any case) are ground.

use serde::{Deserialize, Serialize};

use crate::devices::funcgen::Wave;
pub use crate::devices::params::ModelParams;
use crate::devices::serial::Parity;
use crate::error::EngineError;
use crate::waveform::Source;

/// A subcircuit definition (SPICE `.subckt`): ports and the elements
/// between them. Node names inside are local except ground.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Subcircuit {
    /// Definition name.
    pub name: String,
    /// Port node names, in instance pin order.
    pub ports: Vec<String>,
    /// Body.
    pub elements: Vec<ElementSpec>,
}

/// Nodes on a microcontroller's reset and supply pins
/// ([`ElementSpec::Logic`]); each `None` when the pin is not wired.
///
/// - `reset`: the chip is held in reset while this reads Low (for at least
///   the chip's minimum reset pulse; shorter pulses are ignored).
/// - `enable`: a chip-enable input (ESP8266 `CH_PD` / `EN`): the chip is
///   off, held in reset, while this reads Low; same pulse filter.
/// - `vdd` (and `vss`, ground when absent): outputs swing between their
///   voltages, input thresholds scale with `VDD − VSS`, and below the
///   chip's minimum supply it is held in reset (brown-out).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PowerPins {
    /// Reset input (active low).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset: Option<String>,
    /// Positive supply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vdd: Option<String>,
    /// Negative supply (ground when absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vss: Option<String>,
    /// Chip enable (active high).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enable: Option<String>,
    /// The two oscillator pins: a crystal element joining them sets the
    /// chip's clock to its series resonance (model parameter `XTAL`). No
    /// signal is simulated on them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub osc: Option<[String; 2]>,
}

impl PowerPins {
    /// No pin wired.
    pub fn is_empty(&self) -> bool {
        !self.controls() && self.osc.is_none()
    }

    /// A reset, enable or supply pin is wired (the chip can be held in reset).
    pub fn controls(&self) -> bool {
        [&self.reset, &self.vdd, &self.vss, &self.enable]
            .iter()
            .any(|p| p.is_some())
    }
}

/// The crystal in `elements` that joins exactly the two oscillator nets
/// `osc` (either way round): its id and series resonance 1/(2π√(LmCm)) (Hz).
/// The web's inspector mirrors this rule (`crystalClock`); both are pinned
/// to `tests/data/crystal_clock.json`.
pub fn crystal_across<'a>(
    elements: &'a [ElementSpec],
    [x, y]: &[String; 2],
) -> Option<(&'a str, f64)> {
    elements.iter().find_map(|e| match e {
        ElementSpec::Crystal {
            id, a, b, lm, cm, ..
        } if (a == x && b == y) || (a == y && b == x) => Some((
            id.as_str(),
            1.0 / (2.0 * std::f64::consts::PI * (lm * cm).sqrt()),
        )),
        _ => None,
    })
}

/// The 5 V tolerant inputs of a `logic` element: all (`true`) or none
/// (`false`), or per pin in the element's pin order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Tolerant {
    /// Every input, or none.
    All(bool),
    /// Per pin.
    Pins(Vec<bool>),
}

impl Tolerant {
    /// Whether pin `k` is 5 V tolerant.
    pub fn pin(&self, k: usize) -> bool {
        match self {
            Self::All(t) => *t,
            Self::Pins(p) => p.get(k).copied().unwrap_or(false),
        }
    }
}

/// A list of elements. Connectivity is implied by shared node names.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Netlist {
    /// Circuit elements.
    pub elements: Vec<ElementSpec>,
}

impl Netlist {
    /// True if any element (inside subcircuits too) is a digital part, so
    /// the circuit needs a [`crate::digital::Mixed`] session.
    pub fn has_logic(&self) -> bool {
        fn any(elements: &[ElementSpec]) -> bool {
            elements.iter().any(|e| match e {
                ElementSpec::Logic { .. } => true,
                ElementSpec::Subcircuit { def, .. } => any(&def.elements),
                _ => false,
            })
        }
        any(&self.elements)
    }
}

/// One element of a [`Netlist`]. The `kind` field selects the variant in JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ElementSpec {
    /// Linear resistor between `a` and `b`.
    Resistor {
        /// Unique element id.
        id: String,
        /// First terminal.
        a: String,
        /// Second terminal.
        b: String,
        /// Resistance in ohms (> 0).
        ohms: f64,
    },
    /// Linear capacitor between `a` and `b`.
    Capacitor {
        /// Unique element id.
        id: String,
        /// First terminal.
        a: String,
        /// Second terminal.
        b: String,
        /// Capacitance in farads (> 0).
        farads: f64,
    },
    /// Linear inductor between `a` and `b`; its current (a -> b) is a branch unknown.
    Inductor {
        /// Unique element id.
        id: String,
        /// First terminal.
        a: String,
        /// Second terminal.
        b: String,
        /// Inductance in henries (> 0).
        henries: f64,
    },
    /// Junction diode, conducting from `anode` to `cathode`.
    Diode {
        /// Unique element id.
        id: String,
        /// Anode.
        anode: String,
        /// Cathode.
        cathode: String,
        /// SPICE model parameters by name (`IS`, `N`, `RS`, `CJO`, `BV`, ...);
        /// missing ones take SPICE defaults.
        #[serde(default)]
        model: ModelParams,
    },
    /// Bipolar transistor (Gummel–Poon).
    Bjt {
        /// Unique element id.
        id: String,
        /// Collector.
        c: String,
        /// Base.
        b: String,
        /// Emitter.
        e: String,
        /// PNP instead of NPN.
        #[serde(default)]
        pnp: bool,
        /// SPICE model parameters (`IS`, `BF`, `VAF`, `CJE`, `TF`, ...).
        #[serde(default)]
        model: ModelParams,
    },
    /// MOSFET (SPICE level 1 or EKV, chosen by the model's `LEVEL`).
    Mosfet {
        /// Unique element id.
        id: String,
        /// Drain.
        d: String,
        /// Gate.
        g: String,
        /// Source.
        s: String,
        /// Bulk (body); usually tied to the source.
        b: String,
        /// P-channel instead of N-channel.
        #[serde(default)]
        pmos: bool,
        /// SPICE model parameters (`VTO`, `KP`, `LAMBDA`, `W`, `L`, ...).
        #[serde(default)]
        model: ModelParams,
    },
    /// Junction FET (SPICE level 1).
    Jfet {
        /// Unique element id.
        id: String,
        /// Drain.
        d: String,
        /// Gate.
        g: String,
        /// Source.
        s: String,
        /// P-channel instead of N-channel.
        #[serde(default)]
        pjf: bool,
        /// SPICE model parameters (`VTO`, `BETA`, `LAMBDA`, ...).
        #[serde(default)]
        model: ModelParams,
    },
    /// Voltage-controlled voltage source (SPICE E):
    /// `V(pos) - V(neg) = gain · (V(cpos) - V(cneg))`.
    Vcvs {
        /// Unique element id.
        id: String,
        /// Positive output.
        pos: String,
        /// Negative output.
        neg: String,
        /// Positive control node.
        cpos: String,
        /// Negative control node.
        cneg: String,
        /// Voltage gain.
        gain: f64,
    },
    /// Voltage-controlled current source (SPICE G): `gain · (V(cpos) - V(cneg))`
    /// flows from `pos` through the source to `neg`.
    Vccs {
        /// Unique element id.
        id: String,
        /// Current leaves the circuit here.
        pos: String,
        /// Current enters the circuit here.
        neg: String,
        /// Positive control node.
        cpos: String,
        /// Negative control node.
        cneg: String,
        /// Transconductance (A/V).
        gain: f64,
    },
    /// Current-controlled current source (SPICE F): `gain · I(control)` flows
    /// from `pos` through the source to `neg`.
    Cccs {
        /// Unique element id.
        id: String,
        /// Current leaves the circuit here.
        pos: String,
        /// Current enters the circuit here.
        neg: String,
        /// Element whose branch current controls (voltage source, inductor, ...).
        control: String,
        /// Current gain.
        gain: f64,
    },
    /// Current-controlled voltage source (SPICE H):
    /// `V(pos) - V(neg) = gain · I(control)`.
    Ccvs {
        /// Unique element id.
        id: String,
        /// Positive output.
        pos: String,
        /// Negative output.
        neg: String,
        /// Element whose branch current controls.
        control: String,
        /// Transresistance (V/A).
        gain: f64,
    },
    /// Magnetic coupling between two inductors (SPICE K): `M = k·√(L1·L2)`.
    MutualInductance {
        /// Unique element id.
        id: String,
        /// First inductor's id.
        l1: String,
        /// Second inductor's id.
        l2: String,
        /// Coupling coefficient, 0 < k ≤ 1.
        k: f64,
    },
    /// Quartz crystal (Butterworth–Van Dyke): `rm`, `lm`, `cm` in series, `c0` across.
    Crystal {
        /// Unique element id.
        id: String,
        /// First terminal.
        a: String,
        /// Second terminal.
        b: String,
        /// Motional resistance (Ω).
        rm: f64,
        /// Motional inductance (H).
        lm: f64,
        /// Motional capacitance (F).
        cm: f64,
        /// Shunt capacitance (F).
        c0: f64,
    },
    /// Behavioural voltage source (SPICE `B ... V=expr`): `V(pos) - V(neg) = expr`.
    /// See [`crate::expr`] for the syntax.
    BehavioralVoltage {
        /// Unique element id.
        id: String,
        /// Positive terminal.
        pos: String,
        /// Negative terminal.
        neg: String,
        /// Expression.
        expr: String,
    },
    /// Behavioural current source (SPICE `B ... I=expr`): `expr` flows from
    /// `pos` through the source to `neg`.
    BehavioralCurrent {
        /// Unique element id.
        id: String,
        /// Current leaves the circuit here.
        pos: String,
        /// Current enters the circuit here.
        neg: String,
        /// Expression.
        expr: String,
    },
    /// Op-amp macro-model (gain, GBW, slew rate, rail-limited swing).
    /// Parameters: `AOL GBW SR ROUT RIN VOS VDROP IQ`.
    OpAmp {
        /// Unique element id.
        id: String,
        /// Non-inverting input.
        inp: String,
        /// Inverting input.
        inn: String,
        /// Output.
        out: String,
        /// Positive supply.
        vcc: String,
        /// Negative supply.
        vee: String,
        /// Macro-model parameters.
        #[serde(default)]
        model: ModelParams,
    },
    /// Comparator macro-model, push-pull or open collector.
    /// Parameters: `TD VW VOS ROUT OC RON IQ`.
    Comparator {
        /// Unique element id.
        id: String,
        /// Non-inverting input.
        inp: String,
        /// Inverting input.
        inn: String,
        /// Output.
        out: String,
        /// Positive supply.
        vcc: String,
        /// Negative supply.
        vee: String,
        /// Macro-model parameters.
        #[serde(default)]
        model: ModelParams,
    },
    /// Linear voltage regulator (78xx / LDO).
    /// Parameters: `VOUT DROPOUT IMAX ISINK IQ ROUT`.
    Regulator {
        /// Unique element id.
        id: String,
        /// Input.
        input: String,
        /// Output.
        out: String,
        /// Ground (reference) pin.
        gnd: String,
        /// Macro-model parameters.
        #[serde(default)]
        model: ModelParams,
    },
    /// 555 timer macro-model. Parameters: `RDIV VOH_DROP ROUT RDIS RQ TL VW`.
    Timer555 {
        /// Unique element id.
        id: String,
        /// Pin 1.
        gnd: String,
        /// Pin 2.
        trig: String,
        /// Pin 3.
        out: String,
        /// Pin 4 (active low).
        reset: String,
        /// Pin 5.
        ctrl: String,
        /// Pin 6.
        thr: String,
        /// Pin 7.
        dis: String,
        /// Pin 8.
        vcc: String,
        /// Macro-model parameters.
        #[serde(default)]
        model: ModelParams,
    },
    /// Instance of a subcircuit (SPICE `X`), carrying its definition.
    /// Compiling flattens it: inner elements become `<id>.<inner id>`,
    /// inner nodes `<id>.<node>`.
    Subcircuit {
        /// Unique element id.
        id: String,
        /// Nodes connected to the definition's ports, in order.
        pins: Vec<String>,
        /// The definition.
        def: Subcircuit,
    },
    /// Switch or push button between `a` and `b`; its state can change
    /// while running (element input 0: 1 closed, 0 open).
    Switch {
        /// Unique element id.
        id: String,
        /// Terminals.
        a: String,
        /// See `a`.
        b: String,
        /// Closed at the start.
        #[serde(default)]
        closed: bool,
        /// Closed resistance (Ω).
        #[serde(default = "default_ron")]
        ron: f64,
        /// Open resistance (Ω).
        #[serde(default = "default_roff")]
        roff: f64,
    },
    /// Changeover (SPDT) switch: `com` to `nc`, or to `no` when `on`
    /// (element input 0).
    Changeover {
        /// Unique element id.
        id: String,
        /// Common.
        com: String,
        /// Connected while off.
        nc: String,
        /// Connected while on.
        no: String,
        /// On at the start.
        #[serde(default)]
        on: bool,
        /// Closed resistance (Ω).
        #[serde(default = "default_ron")]
        ron: f64,
        /// Open resistance (Ω).
        #[serde(default = "default_roff")]
        roff: f64,
    },
    /// Potentiometer: track `a`–`b`, wiper position 0 (at `a`) to 1 (at `b`)
    /// (element input 0).
    Potentiometer {
        /// Unique element id.
        id: String,
        /// Track end.
        a: String,
        /// Wiper.
        wiper: String,
        /// Other track end.
        b: String,
        /// Track resistance (Ω).
        ohms: f64,
        /// Wiper position at the start.
        #[serde(default = "default_position")]
        position: f64,
    },
    /// Resistor, voltage or current whose value is element input 0 (a
    /// sensor's reading, set while running). A voltage is at `a` over `b`
    /// behind `rout`; a current leaves `a` into the circuit.
    Variable {
        /// Unique element id.
        id: String,
        /// First terminal.
        a: String,
        /// Second terminal.
        b: String,
        /// Resistor, voltage or current.
        what: crate::devices::VariableKind,
        /// Value at the start (Ω, V or A).
        value: f64,
        /// Output resistance of a voltage (Ω).
        #[serde(default = "default_rout")]
        rout: f64,
    },
    /// SCR, TRIAC or DIAC (see [`crate::devices::Thyristor`]): anode / MT2
    /// `a`, cathode / MT1 `k`, gate `g` (empty for a DIAC). Parameters:
    /// `VDRM IGT VGT IH VT0 RT ROFF VBO DV`.
    Thyristor {
        /// Unique element id.
        id: String,
        /// SCR, TRIAC or DIAC.
        what: crate::devices::ThyristorKind,
        /// Anode (MT2).
        a: String,
        /// Cathode (MT1).
        k: String,
        /// Gate.
        #[serde(default)]
        g: String,
        /// Parameters.
        #[serde(default)]
        model: ModelParams,
    },
    /// Relay with a changeover contact. Parameters: `RCOIL LCOIL ION IOFF RON ROFF`.
    Relay {
        /// Unique element id.
        id: String,
        /// Coil terminals.
        coil1: String,
        /// See `coil1`.
        coil2: String,
        /// Contact common.
        com: String,
        /// Contact closed while released.
        nc: String,
        /// Contact closed while energised.
        no: String,
        /// Relay parameters.
        #[serde(default)]
        model: ModelParams,
    },
    /// Digital part from the built-in library (gates, flip-flops, 74xx and
    /// 40xx chips, clock, ADC, DAC, ...), simulated event by event; see
    /// [`crate::digital`]. Transient sessions only.
    Logic {
        /// Unique element id.
        id: String,
        /// Library name, for example `nand`, `74hc00`, `adc`.
        chip: String,
        /// Nodes on the part's pins, in the library's pin order.
        pins: Vec<String>,
        /// Parameters (`VCC`, family, delays, sizes ...).
        #[serde(default)]
        model: ModelParams,
        /// Program for microcontrollers (Intel HEX text).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        firmware: Option<String>,
        /// Reset and supply pins of a microcontroller (all optional).
        #[serde(default, skip_serializing_if = "PowerPins::is_empty")]
        power: PowerPins,
        /// Which inputs are 5 V tolerant (absent: none; their clamps
        /// conduct above the chip's supply).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tolerant: Option<Tolerant>,
    },
    /// Pin driver: a voltage behind `rout` from `node` to ground (or, with
    /// `rails`, a push-pull stage between them), set from outside while
    /// running (digital outputs, MCU pins). Element inputs:
    /// `[from, to, t0, trise, on]`: the voltage ramps from `from` to `to`
    /// over `[t0, t0 + trise]`; with `on` = 0 the pin is high impedance.
    Driver {
        /// Unique element id.
        id: String,
        /// Driven node.
        node: String,
        /// Output resistance (Ω).
        rout: f64,
        /// Voltage at the start.
        #[serde(default)]
        volts: f64,
        /// Driving at the start (false: high impedance).
        #[serde(default)]
        on: bool,
        /// Supply rails `[high, low]`: the driven value is then a fraction
        /// `f` of the rails (0 = low, 1 = high), driven by `f / rout` to
        /// `high` and `(1 − f) / rout` to `low`, so sourced current comes
        /// from `high` and sunk current returns to `low`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rails: Option<[String; 2]>,
    },
    /// Logic input pin: `rin` from `node` to ground plus the input's
    /// protection diodes to ground and `vcc` (digital inputs, MCU pins).
    LogicInput {
        /// Unique element id.
        id: String,
        /// Input node.
        node: String,
        /// Input resistance to ground (Ω).
        rin: f64,
        /// Supply of the upper clamp diode (V).
        vcc: f64,
        /// Supply rails `[high, low]` of the chip: `rin` and both clamps
        /// then return to `low` (VSS) instead of ground.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rails: Option<[String; 2]>,
        /// 5 V tolerant: the upper clamp starts above 5 V (or `vcc` if
        /// higher) instead of above `vcc`.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        tolerant: bool,
    },
    /// Serial (UART) transmitter: an ideal source idling at the mark level;
    /// bytes written to input 0 while running are sent as frames (see
    /// [`crate::devices::serial`]).
    SerialTx {
        /// Unique element id.
        id: String,
        /// TX.
        pos: String,
        /// Reference.
        neg: String,
        /// Bits per second.
        baud: f64,
        /// Data bits (5..=9).
        #[serde(default = "eight")]
        bits: u32,
        /// Parity bit.
        #[serde(default)]
        parity: Parity,
        /// Stop bits (1 or 2).
        #[serde(default = "one")]
        stop: u32,
        /// Inverted polarity (idle low).
        #[serde(default)]
        invert: bool,
        /// High level (V).
        high: f64,
    },
    /// Function generator: an ideal source whose settings are element inputs
    /// `[wave, freq, amplitude, offset, duty, phase]`, changeable while
    /// running (see [`crate::devices::funcgen`]).
    FunctionGenerator {
        /// Unique element id.
        id: String,
        /// Output.
        pos: String,
        /// Common.
        neg: String,
        /// Waveform.
        #[serde(default)]
        wave: Wave,
        /// Frequency (Hz).
        freq: f64,
        /// Peak amplitude (V).
        amplitude: f64,
        /// DC offset (V).
        #[serde(default)]
        offset: f64,
        /// Duty / symmetry as a fraction (square: time high; triangle: time rising).
        #[serde(default = "half")]
        duty: f64,
        /// Phase (degrees).
        #[serde(default)]
        phase: f64,
    },
    /// Ideal voltage source: `V(pos) - V(neg) = volts(t)`.
    VoltageSource {
        /// Unique element id.
        id: String,
        /// Positive terminal.
        pos: String,
        /// Negative terminal.
        neg: String,
        /// A number (DC) or a waveform.
        volts: Source,
    },
    /// Ideal current source pushing `amps(t)` from `from` through the source into `to`.
    CurrentSource {
        /// Unique element id.
        id: String,
        /// Terminal the current leaves the external circuit from.
        from: String,
        /// Terminal the current is delivered to.
        to: String,
        /// A number (DC) or a waveform.
        amps: Source,
    },
}

impl ElementSpec {
    /// The element's id.
    pub fn id(&self) -> &str {
        match self {
            Self::Resistor { id, .. }
            | Self::Capacitor { id, .. }
            | Self::Inductor { id, .. }
            | Self::Diode { id, .. }
            | Self::Bjt { id, .. }
            | Self::Mosfet { id, .. }
            | Self::Jfet { id, .. }
            | Self::Vcvs { id, .. }
            | Self::Vccs { id, .. }
            | Self::Cccs { id, .. }
            | Self::Ccvs { id, .. }
            | Self::MutualInductance { id, .. }
            | Self::Crystal { id, .. }
            | Self::BehavioralVoltage { id, .. }
            | Self::BehavioralCurrent { id, .. }
            | Self::OpAmp { id, .. }
            | Self::Comparator { id, .. }
            | Self::Regulator { id, .. }
            | Self::Timer555 { id, .. }
            | Self::Subcircuit { id, .. }
            | Self::Switch { id, .. }
            | Self::Changeover { id, .. }
            | Self::Potentiometer { id, .. }
            | Self::Variable { id, .. }
            | Self::Thyristor { id, .. }
            | Self::Relay { id, .. }
            | Self::Logic { id, .. }
            | Self::Driver { id, .. }
            | Self::LogicInput { id, .. }
            | Self::VoltageSource { id, .. }
            | Self::FunctionGenerator { id, .. }
            | Self::SerialTx { id, .. }
            | Self::CurrentSource { id, .. } => id,
        }
    }
}

impl ElementSpec {
    /// Rewrite every node name with `node` and every element id (its own
    /// and those it refers to) with `element`. Used to flatten subcircuits.
    pub fn rename(&mut self, node: &dyn Fn(&str) -> String, element: &dyn Fn(&str) -> String) {
        let n = |s: &mut String| *s = node(s);
        let e = |s: &mut String| *s = element(s);
        match self {
            Self::Resistor { id, a, b, .. }
            | Self::Capacitor { id, a, b, .. }
            | Self::Inductor { id, a, b, .. }
            | Self::Crystal { id, a, b, .. }
            | Self::Variable { id, a, b, .. } => {
                e(id);
                n(a);
                n(b);
            }
            Self::Thyristor { id, a, k, g, .. } => {
                e(id);
                n(a);
                n(k);
                if !g.is_empty() {
                    n(g);
                }
            }
            Self::Diode {
                id, anode, cathode, ..
            } => {
                e(id);
                n(anode);
                n(cathode);
            }
            Self::Bjt {
                id, c, b, e: em, ..
            } => {
                e(id);
                [c, b, em].into_iter().for_each(n);
            }
            Self::Mosfet { id, d, g, s, b, .. } => {
                e(id);
                [d, g, s, b].into_iter().for_each(n);
            }
            Self::Jfet { id, d, g, s, .. } => {
                e(id);
                [d, g, s].into_iter().for_each(n);
            }
            Self::Vcvs {
                id,
                pos,
                neg,
                cpos,
                cneg,
                ..
            }
            | Self::Vccs {
                id,
                pos,
                neg,
                cpos,
                cneg,
                ..
            } => {
                e(id);
                [pos, neg, cpos, cneg].into_iter().for_each(n);
            }
            Self::Cccs {
                id,
                pos,
                neg,
                control,
                ..
            }
            | Self::Ccvs {
                id,
                pos,
                neg,
                control,
                ..
            } => {
                [id, control].into_iter().for_each(e);
                [pos, neg].into_iter().for_each(n);
            }
            Self::MutualInductance { id, l1, l2, .. } => [id, l1, l2].into_iter().for_each(e),
            Self::BehavioralVoltage { id, pos, neg, expr }
            | Self::BehavioralCurrent { id, pos, neg, expr } => {
                e(id);
                [pos, neg].into_iter().for_each(n);
                *expr = crate::expr::rename_probes(expr, node, element);
            }
            Self::OpAmp {
                id,
                inp,
                inn,
                out,
                vcc,
                vee,
                ..
            }
            | Self::Comparator {
                id,
                inp,
                inn,
                out,
                vcc,
                vee,
                ..
            } => {
                e(id);
                [inp, inn, out, vcc, vee].into_iter().for_each(n);
            }
            Self::Regulator {
                id,
                input,
                out,
                gnd,
                ..
            } => {
                e(id);
                [input, out, gnd].into_iter().for_each(n);
            }
            Self::Timer555 {
                id,
                gnd,
                trig,
                out,
                reset,
                ctrl,
                thr,
                dis,
                vcc,
                ..
            } => {
                e(id);
                [gnd, trig, out, reset, ctrl, thr, dis, vcc]
                    .into_iter()
                    .for_each(n);
            }
            Self::Subcircuit { id, pins, .. } => {
                e(id);
                pins.iter_mut().for_each(n);
            }
            Self::Logic {
                id, pins, power, ..
            } => {
                e(id);
                pins.iter_mut()
                    .chain(
                        [
                            &mut power.reset,
                            &mut power.vdd,
                            &mut power.vss,
                            &mut power.enable,
                        ]
                        .into_iter()
                        .flatten()
                        .chain(power.osc.iter_mut().flatten()),
                    )
                    .for_each(n);
            }
            Self::Switch { id, a, b, .. } => {
                e(id);
                [a, b].into_iter().for_each(n);
            }
            Self::Driver {
                id, node, rails, ..
            } => {
                e(id);
                n(node);
                rails.iter_mut().flatten().for_each(n);
            }
            Self::LogicInput {
                id, node, rails, ..
            } => {
                e(id);
                n(node);
                rails.iter_mut().flatten().for_each(n);
            }
            Self::Changeover {
                id, com, nc, no, ..
            } => {
                e(id);
                [com, nc, no].into_iter().for_each(n);
            }
            Self::Potentiometer {
                id, a, wiper, b, ..
            } => {
                e(id);
                [a, wiper, b].into_iter().for_each(n);
            }
            Self::Relay {
                id,
                coil1,
                coil2,
                com,
                nc,
                no,
                ..
            } => {
                e(id);
                [coil1, coil2, com, nc, no].into_iter().for_each(n);
            }
            Self::VoltageSource { id, pos, neg, .. }
            | Self::FunctionGenerator { id, pos, neg, .. }
            | Self::SerialTx { id, pos, neg, .. } => {
                e(id);
                [pos, neg].into_iter().for_each(n);
            }
            Self::CurrentSource { id, from, to, .. } => {
                e(id);
                [from, to].into_iter().for_each(n);
            }
        }
    }
}

fn half() -> f64 {
    0.5
}

fn eight() -> u32 {
    8
}

fn one() -> u32 {
    1
}

fn default_ron() -> f64 {
    0.01
}

fn default_roff() -> f64 {
    1e9
}

fn default_rout() -> f64 {
    1.0
}

fn default_position() -> f64 {
    0.5
}

/// Expand every subcircuit instance, recursively, into plain elements.
/// Inner element ids and node names get the instance id and a dot as
/// prefix; ports map to the instance's pins; ground stays ground.
pub fn flatten(elements: &[ElementSpec]) -> Result<Vec<ElementSpec>, EngineError> {
    let mut out = Vec::with_capacity(elements.len());
    expand(elements, &mut out, 0)?;
    Ok(out)
}

/// Deepest subcircuit nesting accepted (guards against recursive definitions).
const MAX_DEPTH: usize = 32;

fn expand(
    elements: &[ElementSpec],
    out: &mut Vec<ElementSpec>,
    depth: usize,
) -> Result<(), EngineError> {
    for e in elements {
        let ElementSpec::Subcircuit { id, pins, def } = e else {
            out.push(e.clone());
            continue;
        };
        let invalid = |reason: String| EngineError::InvalidParameter {
            id: id.clone(),
            reason,
        };
        if depth >= MAX_DEPTH {
            return Err(invalid(format!(
                "subcircuits nested deeper than {MAX_DEPTH} (is '{}' recursive?)",
                def.name
            )));
        }
        if pins.len() != def.ports.len() {
            return Err(invalid(format!(
                "'{}' has {} ports, the instance connects {}",
                def.name,
                def.ports.len(),
                pins.len()
            )));
        }
        let node = |name: &str| {
            if is_ground(name) {
                name.to_owned()
            } else if let Some(k) = def.ports.iter().position(|p| p == name) {
                pins[k].clone()
            } else {
                format!("{id}.{name}")
            }
        };
        let element = |name: &str| format!("{id}.{name}");
        let mut inner = Vec::new();
        expand(&def.elements, &mut inner, depth + 1)?;
        for mut child in inner {
            child.rename(&node, &element);
            out.push(child);
        }
    }
    Ok(())
}

/// True if `name` refers to the ground node.
pub fn is_ground(name: &str) -> bool {
    name == "0" || name.eq_ignore_ascii_case("gnd")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(id: &str, a: &str, b: &str) -> ElementSpec {
        ElementSpec::Resistor {
            id: id.into(),
            a: a.into(),
            b: b.into(),
            ohms: 1.0,
        }
    }

    fn x(id: &str, pins: &[&str], def: &Subcircuit) -> ElementSpec {
        ElementSpec::Subcircuit {
            id: id.into(),
            pins: pins.iter().map(|p| p.to_string()).collect(),
            def: def.clone(),
        }
    }

    #[test]
    fn flattens_nested_subcircuits() {
        let inner = Subcircuit {
            name: "inner".into(),
            ports: vec!["p".into()],
            elements: vec![r("R1", "p", "mid"), r("R2", "mid", "0")],
        };
        let outer = Subcircuit {
            name: "outer".into(),
            ports: vec!["a".into(), "b".into()],
            elements: vec![r("R1", "a", "b"), x("X1", &["b"], &inner)],
        };
        let flat = flatten(&[x("X9", &["in", "out"], &outer)]).unwrap();
        let ends: Vec<(String, String, String)> = flat
            .iter()
            .map(|e| match e {
                ElementSpec::Resistor { id, a, b, .. } => (id.clone(), a.clone(), b.clone()),
                other => panic!("{other:?}"),
            })
            .collect();
        let want = [
            ("X9.R1", "in", "out"),
            ("X9.X1.R1", "out", "X9.X1.mid"),
            ("X9.X1.R2", "X9.X1.mid", "0"),
        ];
        let want: Vec<(String, String, String)> = want
            .iter()
            .map(|(i, a, b)| (i.to_string(), a.to_string(), b.to_string()))
            .collect();
        assert_eq!(ends, want);
    }

    #[test]
    fn rejects_pin_count_mismatch() {
        let def = Subcircuit {
            name: "pair".into(),
            ports: vec!["a".into(), "b".into()],
            elements: vec![r("R1", "a", "b")],
        };
        let err = flatten(&[x("X1", &["n1"], &def)]).unwrap_err().to_string();
        assert!(err.contains("X1"), "{err}");
    }
}
