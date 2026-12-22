//! The built-in digital parts: generic gates and flip-flops, 74HC/74HCT and
//! CD4000 chips, a clock, an ADC, a DAC and analog switches.
//!
//! Chips have no supply pins: `VCC` is a parameter, outputs swing between
//! ground and `VCC`. Timing defaults per family are typical datasheet values
//! at 5 V (74HC: TI SN74HC00, CD4000: TI CD4011B), rounded:
//!
//! | family | VIL / VIH      | TPD   | TR    | ROUT  |
//! |--------|----------------|-------|-------|-------|
//! | 74HC   | 0.3 / 0.7·VCC  | 10 ns | 6 ns  | 50 Ω  |
//! | 74HCT  | 0.8 V / 2.0 V  | 12 ns | 6 ns  | 50 Ω  |
//! | CD4000 | 0.3 / 0.7·VCC  | 60 ns | 50 ns | 400 Ω |
//!
//! Generic parts (`nand`, `dff`, `clock`, `adc` ...) use the 74HC values.
//! Flip-flops and counters power up at 0.

use super::{Io, Logic, PinKind, Timing};
use crate::devices::params::{param, read, ModelParams, Param};

/// A chip ready to simulate.
#[derive(Debug)]
pub struct ChipDef {
    /// Pin names and kinds, in netlist order.
    pub pins: Vec<(String, PinKind)>,
    /// Behaviour.
    pub logic: Box<dyn Logic>,
    /// Pin electrical behaviour.
    pub timing: Timing,
}

/// A library entry, for part pickers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChipInfo {
    /// Library name (as in [`crate::netlist::ElementSpec::Logic`]).
    pub name: &'static str,
    /// What it is.
    pub title: &'static str,
}

const fn info(name: &'static str, title: &'static str) -> ChipInfo {
    ChipInfo { name, title }
}

/// Every chip in the library. 74HC names also exist as 74HCT.
pub const CATALOG: &[ChipInfo] = &[
    info("not", "Inverter"),
    info("buf", "Buffer"),
    info("and", "AND gate"),
    info("nand", "NAND gate"),
    info("or", "OR gate"),
    info("nor", "NOR gate"),
    info("xor", "XOR gate"),
    info("xnor", "XNOR gate"),
    info("dff", "D flip-flop"),
    info("jkff", "JK flip-flop"),
    info("clock", "Clock"),
    info("adc", "ADC"),
    info("dac", "DAC"),
    info("aswitch", "Analog switch"),
    info("74hc00", "Quad 2-input NAND"),
    info("74hc02", "Quad 2-input NOR"),
    info("74hc04", "Hex inverter"),
    info("74hc08", "Quad 2-input AND"),
    info("74hc14", "Hex Schmitt-trigger inverter"),
    info("74hc32", "Quad 2-input OR"),
    info("74hc86", "Quad 2-input XOR"),
    info("74hc74", "Dual D flip-flop"),
    info("74hc138", "3-to-8 decoder"),
    info("74hc161", "4-bit binary counter"),
    info("74hc595", "8-bit shift register"),
    info("4001", "Quad 2-input NOR"),
    info("4011", "Quad 2-input NAND"),
    info("4013", "Dual D flip-flop"),
    info("4017", "Decade counter"),
    info("4040", "12-bit ripple counter"),
    info("4066", "Quad analog switch"),
    info("4069", "Hex inverter"),
    info("4070", "Quad 2-input XOR"),
    info("4071", "Quad 2-input OR"),
    info("4081", "Quad 2-input AND"),
    info("4511", "BCD to 7-segment decoder"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Family {
    Hc,
    Hct,
    Cmos,
}

/// Parameters every chip takes. `NaN` = family default.
const COMMON: [Param; 8] = [
    param(&["VCC"], 5.0),
    param(&["VIL"], f64::NAN),
    param(&["VIH"], f64::NAN),
    param(&["TPD"], f64::NAN),
    param(&["TR"], f64::NAN),
    param(&["ROUT"], f64::NAN),
    param(&["RIN"], 1e9),
    param(&["RON"], 100.0),
];

/// Parameters only some chips take (checked per chip).
const EXTRA: [Param; 5] = [
    param(&["INPUTS"], 2.0),
    param(&["BITS"], 8.0),
    param(&["VREF"], f64::NAN),
    param(&["FREQ"], 1e3),
    param(&["DUTY"], 0.5),
];

/// Build chip `name` (case-insensitive, `CD`/`74HCT` prefixes accepted).
pub fn build(name: &str, given: &ModelParams) -> Result<ChipDef, String> {
    let lower = name.to_ascii_lowercase();
    let (family, key) = if let Some(rest) = lower.strip_prefix("74hct") {
        (Family::Hct, format!("74hc{rest}"))
    } else if let Some(rest) = lower.strip_prefix("cd") {
        (Family::Cmos, rest.to_owned())
    } else if lower.starts_with("40") {
        (Family::Cmos, lower.clone())
    } else {
        (Family::Hc, lower.clone())
    };
    if !CATALOG.iter().any(|c| c.name == key) {
        return Err(format!("unknown digital part '{name}'"));
    }

    let extras: &[&str] = match key.as_str() {
        "and" | "nand" | "or" | "nor" | "xor" | "xnor" => &["INPUTS"],
        "adc" | "dac" => &["BITS", "VREF"],
        "clock" => &["FREQ", "DUTY"],
        _ => &[],
    };
    let (mut common, mut extra) = (ModelParams::new(), ModelParams::new());
    for (k, v) in given {
        let upper = k.to_ascii_uppercase();
        if extras.contains(&upper.as_str()) {
            extra.insert(upper, *v);
        } else {
            common.insert(k.clone(), *v);
        }
    }
    let [vcc, vil, vih, tpd, tr, rout, rin, ron] = read(name, &COMMON, &common)?;
    let [inputs, bits, vref, freq, duty] = read(name, &EXTRA, &extra)?;
    let or = |v: f64, d: f64| if v.is_nan() { d } else { v };
    let (dvil, dvih, dtpd, dtr, drout) = match family {
        Family::Hc => (0.3 * vcc, 0.7 * vcc, 10e-9, 6e-9, 50.0),
        Family::Hct => (0.8, 2.0, 12e-9, 6e-9, 50.0),
        Family::Cmos => (0.3 * vcc, 0.7 * vcc, 60e-9, 50e-9, 400.0),
    };
    let (dvil, dvih) = if key == "74hc14" {
        (0.36 * vcc, 0.6 * vcc)
    } else {
        (dvil, dvih)
    };
    let timing = Timing {
        vcc,
        vil: or(vil, dvil),
        vih: or(vih, dvih),
        delay: if key == "clock" { 0.0 } else { or(tpd, dtpd) },
        transition: or(tr, dtr),
        rout: or(rout, drout),
        rin,
        rpull: 35e3,
        ron,
    };
    let t = &timing;
    if !(t.vcc > 0.0
        && t.vil < t.vih
        && t.delay >= 0.0
        && t.transition >= 0.0
        && t.rout > 0.0
        && t.rin > 0.0
        && t.ron > 0.0)
    {
        return Err(format!(
            "{name}: need VCC > 0, VIL < VIH, TPD and TR >= 0, ROUT, RIN, RON > 0"
        ));
    }
    let count = |x: f64, lo: f64, hi: f64, what: &str| {
        if x.fract() == 0.0 && (lo..=hi).contains(&x) {
            Ok(x as usize)
        } else {
            Err(format!(
                "{name}: {what} must be a whole number from {lo} to {hi}"
            ))
        }
    };
    let vref = or(vref, vcc);

    let (pins, logic): (Vec<(String, PinKind)>, Box<dyn Logic>) = match key.as_str() {
        "not" => gate(Op::Not, 1),
        "buf" => gate(Op::Buf, 1),
        "and" => gate(Op::And, count(inputs, 2.0, 8.0, "INPUTS")?),
        "nand" => gate(Op::Nand, count(inputs, 2.0, 8.0, "INPUTS")?),
        "or" => gate(Op::Or, count(inputs, 2.0, 8.0, "INPUTS")?),
        "nor" => gate(Op::Nor, count(inputs, 2.0, 8.0, "INPUTS")?),
        "xor" => gate(Op::Xor, count(inputs, 2.0, 8.0, "INPUTS")?),
        "xnor" => gate(Op::Xnor, count(inputs, 2.0, 8.0, "INPUTS")?),
        "74hc00" | "4011" => gates(Op::Nand, 2, 4),
        "74hc02" | "4001" => gates(Op::Nor, 2, 4),
        "74hc04" | "74hc14" | "4069" => gates(Op::Not, 1, 6),
        "74hc08" | "4081" => gates(Op::And, 2, 4),
        "74hc32" | "4071" => gates(Op::Or, 2, 4),
        "74hc86" | "4070" => gates(Op::Xor, 2, 4),
        "dff" => flip_flops(FlipFlop::D, 1),
        "74hc74" => flip_flops(FlipFlop::D74, 2),
        "4013" => flip_flops(FlipFlop::D4013, 2),
        "jkff" => flip_flops(FlipFlop::Jk, 1),
        "74hc138" => decoder(),
        "74hc161" => counter161(),
        "74hc595" => shift595(),
        "4017" => decade4017(),
        "4040" => ripple4040(),
        "4511" => bcd4511(),
        "4066" => switches(4),
        "aswitch" => switches(1),
        "clock" => {
            if !(freq > 0.0 && duty > 0.0 && duty < 1.0) {
                return Err(format!("{name}: need FREQ > 0 and 0 < DUTY < 1"));
            }
            (
                vec![output_pin("CLK")],
                Box::new(Clock {
                    period: 1.0 / freq,
                    duty,
                    edge: 0,
                }),
            )
        }
        "adc" => {
            let n = count(bits, 1.0, 16.0, "BITS")?;
            positive_ref(name, vref)?;
            let mut pins = vec![("VIN".to_owned(), PinKind::AnalogIn), input_pin("CLK")];
            pins.extend((0..n).map(|k| output_pin(&format!("D{k}"))));
            (pins, Box::new(Adc { bits: n, vref }))
        }
        "dac" => {
            let n = count(bits, 1.0, 16.0, "BITS")?;
            positive_ref(name, vref)?;
            let mut pins: Vec<_> = (0..n).map(|k| input_pin(&format!("D{k}"))).collect();
            pins.push(("OUT".to_owned(), PinKind::AnalogOut));
            (pins, Box::new(Dac { bits: n, vref }))
        }
        _ => unreachable!("every catalog entry is built"),
    };
    Ok(ChipDef {
        pins,
        logic,
        timing,
    })
}

fn positive_ref(name: &str, vref: f64) -> Result<(), String> {
    if vref > 0.0 {
        Ok(())
    } else {
        Err(format!("{name}: VREF must be > 0"))
    }
}

fn input_pin(name: &str) -> (String, PinKind) {
    (name.to_owned(), PinKind::In)
}

fn output_pin(name: &str) -> (String, PinKind) {
    (name.to_owned(), PinKind::Out)
}

/// Gate operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Op {
    And,
    Nand,
    Or,
    Nor,
    Xor,
    Xnor,
    Buf,
    Not,
}

impl Op {
    fn apply(self, ins: &[bool]) -> bool {
        let all = ins.iter().all(|&b| b);
        let any = ins.iter().any(|&b| b);
        let odd = ins.iter().filter(|&&b| b).count() % 2 == 1;
        match self {
            Self::And | Self::Buf => all,
            Self::Nand | Self::Not => !all,
            Self::Or => any,
            Self::Nor => !any,
            Self::Xor => odd,
            Self::Xnor => !odd,
        }
    }
}

/// `units` gates of `width` inputs each; inputs unit by unit.
#[derive(Debug)]
struct Gates {
    op: Op,
    width: usize,
}

impl Logic for Gates {
    fn eval(&mut self, io: &mut Io<'_>) {
        for (u, o) in io.outputs.iter_mut().enumerate() {
            *o = Some(
                self.op
                    .apply(&io.inputs[u * self.width..(u + 1) * self.width]),
            );
        }
    }
}

/// One gate: inputs `A`, `B`, ... and output `Y`.
fn gate(op: Op, width: usize) -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins: Vec<_> = (0..width)
        .map(|k| input_pin(&char::from(b'A' + k as u8).to_string()))
        .collect();
    pins.push(output_pin("Y"));
    (pins, Box::new(Gates { op, width }))
}

/// A multi-gate chip: unit `n` has inputs `nA`, `nB` and output `nY`.
fn gates(op: Op, width: usize, units: usize) -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins = Vec::new();
    for u in 1..=units {
        pins.extend((0..width).map(|k| input_pin(&format!("{u}{}", char::from(b'A' + k as u8)))));
        pins.push(output_pin(&format!("{u}Y")));
    }
    (pins, Box::new(Gates { op, width }))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FlipFlop {
    /// D, CLK → Q, ~Q (rising edge).
    D,
    /// 74HC74 unit: ~CLR, D, CLK, ~PRE (asynchronous, active low).
    D74,
    /// CD4013 unit: D, CLK, S, R (asynchronous, active high).
    D4013,
    /// J, K, CLK → Q, ~Q (rising edge).
    Jk,
}

#[derive(Debug)]
struct FlipFlops {
    kind: FlipFlop,
    outputs: Vec<bool>,
}

impl Logic for FlipFlops {
    fn eval(&mut self, io: &mut Io<'_>) {
        let w = match self.kind {
            FlipFlop::D => 2,
            FlipFlop::Jk => 3,
            FlipFlop::D74 | FlipFlop::D4013 => 4,
        };
        for (u, q) in self.outputs.iter_mut().enumerate() {
            let i = |k: usize| io.inputs[u * w + k];
            let rose = |k: usize| io.rose(u * w + k);
            // Asynchronous set / reset: (set, reset).
            let (set, reset, clocked) = match self.kind {
                FlipFlop::D => (false, false, rose(1).then(|| i(0))),
                FlipFlop::Jk => (
                    false,
                    false,
                    rose(2).then(|| match (i(0), i(1)) {
                        (true, true) => !*q,
                        (j, _) if j => true,
                        (_, k) if k => false,
                        _ => *q,
                    }),
                ),
                FlipFlop::D74 => (!i(3), !i(0), rose(2).then(|| i(1))),
                FlipFlop::D4013 => (i(2), i(3), rose(1).then(|| i(0))),
            };
            let (qo, nq) = match (set, reset) {
                // Both asserted: both outputs High, as on the real chips.
                (true, true) => {
                    *q = true;
                    (true, true)
                }
                (true, false) => {
                    *q = true;
                    (true, false)
                }
                (false, true) => {
                    *q = false;
                    (false, true)
                }
                (false, false) => {
                    if let Some(d) = clocked {
                        *q = d;
                    }
                    (*q, !*q)
                }
            };
            io.outputs[2 * u] = Some(qo);
            io.outputs[2 * u + 1] = Some(nq);
        }
    }
}

fn flip_flops(kind: FlipFlop, units: usize) -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let names: &[&str] = match kind {
        FlipFlop::D => &["D", "CLK"],
        FlipFlop::Jk => &["J", "K", "CLK"],
        FlipFlop::D74 => &["~CLR", "D", "CLK", "~PRE"],
        FlipFlop::D4013 => &["D", "CLK", "S", "R"],
    };
    let prefix = |u: usize| {
        if units == 1 {
            String::new()
        } else {
            u.to_string()
        }
    };
    let mut pins = Vec::new();
    for u in 1..=units {
        pins.extend(
            names
                .iter()
                .map(|n| input_pin(&format!("{}{n}", prefix(u)))),
        );
        pins.push(output_pin(&format!("{}Q", prefix(u))));
        pins.push(output_pin(&format!("{}~Q", prefix(u))));
    }
    (
        pins,
        Box::new(FlipFlops {
            kind,
            outputs: vec![false; units],
        }),
    )
}

/// 74HC138: A0..A2, ~E1, ~E2, E3 → ~Y0..~Y7.
#[derive(Debug)]
struct Decoder;

impl Logic for Decoder {
    fn eval(&mut self, io: &mut Io<'_>) {
        let on = !io.inputs[3] && !io.inputs[4] && io.inputs[5];
        let a = io.word(0, 3) as usize;
        for (k, o) in io.outputs.iter_mut().enumerate() {
            *o = Some(!(on && a == k));
        }
    }
}

fn decoder() -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins: Vec<_> = ["A0", "A1", "A2", "~E1", "~E2", "E3"].map(input_pin).into();
    pins.extend((0..8).map(|k| output_pin(&format!("~Y{k}"))));
    (pins, Box::new(Decoder))
}

/// 74HC161: ~CLR (async), CLK, D0..D3, ENP, ENT, ~LOAD → Q0..Q3, RCO.
#[derive(Debug, Default)]
struct Counter161 {
    count: u32,
}

impl Logic for Counter161 {
    fn eval(&mut self, io: &mut Io<'_>) {
        let (clr, load, enp, ent) = (!io.inputs[0], !io.inputs[8], io.inputs[6], io.inputs[7]);
        if clr {
            self.count = 0;
        } else if io.rose(1) {
            if load {
                self.count = io.word(2, 4);
            } else if enp && ent {
                self.count = (self.count + 1) & 15;
            }
        }
        io.set_word(0, 4, self.count);
        io.outputs[4] = Some(ent && self.count == 15);
    }
}

fn counter161() -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins = vec![input_pin("~CLR"), input_pin("CLK")];
    pins.extend((0..4).map(|k| input_pin(&format!("D{k}"))));
    pins.extend(["ENP", "ENT", "~LOAD"].map(input_pin));
    pins.extend((0..4).map(|k| output_pin(&format!("Q{k}"))));
    pins.push(output_pin("RCO"));
    (pins, Box::<Counter161>::default())
}

/// 74HC595: SER, SRCLK, ~SRCLR, RCLK, ~OE → QA..QH (tri-state), QH'.
#[derive(Debug, Default)]
struct Shift595 {
    shift: u32,
    latch: u32,
}

impl Logic for Shift595 {
    fn eval(&mut self, io: &mut Io<'_>) {
        // The storage register takes the shift register as it was before
        // this edge, so tying both clocks together lags one bit (as on the chip).
        if io.rose(3) {
            self.latch = self.shift;
        }
        if !io.inputs[2] {
            self.shift = 0;
        } else if io.rose(1) {
            self.shift = (self.shift << 1 | u32::from(io.inputs[0])) & 0xff;
        }
        let enabled = !io.inputs[4];
        for (k, o) in io.outputs[..8].iter_mut().enumerate() {
            *o = enabled.then_some(self.latch >> k & 1 == 1);
        }
        io.outputs[8] = Some(self.shift >> 7 & 1 == 1);
    }
}

fn shift595() -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins: Vec<_> = ["SER", "SRCLK", "~SRCLR", "RCLK", "~OE"]
        .map(input_pin)
        .into();
    pins.extend(["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH", "QH'"].map(output_pin));
    (pins, Box::<Shift595>::default())
}

/// CD4017: CLK, INH (clock inhibit), RST → Q0..Q9 (one-hot), CO.
#[derive(Debug, Default)]
struct Decade4017 {
    count: usize,
}

impl Logic for Decade4017 {
    fn eval(&mut self, io: &mut Io<'_>) {
        if io.inputs[2] {
            self.count = 0;
        } else if io.rose(0) && !io.inputs[1] {
            self.count = (self.count + 1) % 10;
        }
        for (k, o) in io.outputs[..10].iter_mut().enumerate() {
            *o = Some(k == self.count);
        }
        io.outputs[10] = Some(self.count < 5);
    }
}

fn decade4017() -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins: Vec<_> = ["CLK", "INH", "RST"].map(input_pin).into();
    pins.extend((0..10).map(|k| output_pin(&format!("Q{k}"))));
    pins.push(output_pin("CO"));
    (pins, Box::<Decade4017>::default())
}

/// CD4040: CLK (falling edge), RST → Q1..Q12.
#[derive(Debug, Default)]
struct Ripple4040 {
    count: u32,
}

impl Logic for Ripple4040 {
    fn eval(&mut self, io: &mut Io<'_>) {
        if io.inputs[1] {
            self.count = 0;
        } else if io.fell(0) {
            self.count = (self.count + 1) & 0xfff;
        }
        io.set_word(0, 12, self.count);
    }
}

fn ripple4040() -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins = vec![input_pin("CLK"), input_pin("RST")];
    pins.extend((1..=12).map(|k| output_pin(&format!("Q{k}"))));
    (pins, Box::<Ripple4040>::default())
}

/// Segments `a..g` (bit 0 = a) for 0..9; CD4511 draws 6 and 9 without tails.
const SEGMENTS: [u32; 10] = [
    0b011_1111, 0b000_0110, 0b101_1011, 0b100_1111, 0b110_0110, 0b110_1101, 0b111_1100, 0b000_0111,
    0b111_1111, 0b110_0111,
];

/// CD4511: A, B, C, D, ~LT, ~BI, LE → a..g (active high). Codes above 9 blank.
#[derive(Debug, Default)]
struct Bcd4511 {
    latched: u32,
}

impl Logic for Bcd4511 {
    fn eval(&mut self, io: &mut Io<'_>) {
        if !io.inputs[6] {
            self.latched = io.word(0, 4);
        }
        let segs = if !io.inputs[4] {
            0x7f
        } else if !io.inputs[5] {
            0
        } else {
            SEGMENTS.get(self.latched as usize).copied().unwrap_or(0)
        };
        io.set_word(0, 7, segs);
    }
}

fn bcd4511() -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins: Vec<_> = ["A", "B", "C", "D", "~LT", "~BI", "LE"]
        .map(input_pin)
        .into();
    pins.extend(["a", "b", "c", "d", "e", "f", "g"].map(output_pin));
    (pins, Box::<Bcd4511>::default())
}

/// Analog switches: switch `k` closes while control input `k` is High.
#[derive(Debug)]
struct Switches;

impl Logic for Switches {
    fn eval(&mut self, io: &mut Io<'_>) {
        io.switches.copy_from_slice(io.inputs);
    }
}

/// One switch: `A`, `B`, `CTRL`; several: `nA`, `nB`, `nC`.
fn switches(units: usize) -> (Vec<(String, PinKind)>, Box<dyn Logic>) {
    let mut pins = Vec::new();
    for u in 0..units {
        let prefix = if units == 1 {
            String::new()
        } else {
            (u + 1).to_string()
        };
        let ctrl = if units == 1 { "CTRL" } else { "C" };
        pins.push((format!("{prefix}A"), PinKind::Switch(u)));
        pins.push((format!("{prefix}B"), PinKind::Switch(u)));
        pins.push(input_pin(&format!("{prefix}{ctrl}")));
    }
    (pins, Box::new(Switches))
}

/// Square wave: High for `duty·period` from every multiple of `period`.
#[derive(Debug)]
struct Clock {
    period: f64,
    duty: f64,
    /// Edges already taken (even: rising, odd: falling).
    edge: u64,
}

impl Clock {
    fn edge_time(&self, k: u64) -> f64 {
        let base = (k / 2) as f64 * self.period;
        if k % 2 == 0 {
            base
        } else {
            base + self.duty * self.period
        }
    }
}

impl Logic for Clock {
    fn eval(&mut self, io: &mut Io<'_>) {
        let slack = 1e-9 * self.period;
        while self.edge_time(self.edge) <= io.time + slack {
            self.edge += 1;
        }
        // The last edge taken was `edge - 1`: rising if even.
        io.outputs[0] = Some((self.edge - 1) % 2 == 0);
        io.wake = Some(self.edge_time(self.edge));
    }
}

/// ADC: converts `VIN` on every rising `CLK` edge; `D0` = LSB.
/// Code = floor(VIN / VREF · 2^bits), clamped.
#[derive(Debug)]
struct Adc {
    bits: usize,
    vref: f64,
}

impl Logic for Adc {
    fn eval(&mut self, io: &mut Io<'_>) {
        if io.rose(0) {
            let full = (1u32 << self.bits) - 1;
            let code = (io.analog[0] / self.vref * f64::from(full + 1)).floor();
            io.set_word(0, self.bits, code.clamp(0.0, f64::from(full)) as u32);
        } else if io.outputs[0].is_none() {
            io.set_word(0, self.bits, 0);
        }
    }
}

/// DAC: `OUT = VREF · code / 2^bits`; `D0` = LSB.
#[derive(Debug)]
struct Dac {
    bits: usize,
    vref: f64,
}

impl Logic for Dac {
    fn eval(&mut self, io: &mut Io<'_>) {
        let code = io.word(0, self.bits);
        io.analog_out[0] = self.vref * f64::from(code) / f64::from(1u32 << self.bits);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Evaluate `chip` on inputs `now` after `before`; returns the outputs.
    fn eval(chip: &mut ChipDef, before: &[bool], now: &[bool], outs: &mut [Option<bool>]) {
        let mut io = Io {
            time: 0.0,
            inputs: now,
            prev: before,
            analog: &[],
            outputs: outs,
            analog_out: &mut [],
            switches: &mut [],
            wake: None,
            forecast: None,
            bursts: None,
        };
        chip.logic.eval(&mut io);
    }

    fn bits(outs: &[Option<bool>]) -> u32 {
        outs.iter()
            .enumerate()
            .map(|(k, o)| u32::from(o.unwrap()) << k)
            .sum()
    }

    #[test]
    fn gates_follow_their_truth_tables() {
        let mut nand = build("74HC00", &ModelParams::new()).unwrap();
        assert_eq!(nand.pins.len(), 12);
        let mut outs = [None; 4];
        let ins = [true, true, true, false, false, false, false, true];
        eval(&mut nand, &ins, &ins, &mut outs);
        assert_eq!(outs, [Some(false), Some(true), Some(true), Some(true)]);

        let given = ModelParams::from([("inputs".into(), 3.0)]);
        let mut xor = build("xor", &given).unwrap();
        let mut out = [None];
        eval(&mut xor, &[false; 3], &[true, true, true], &mut out);
        assert_eq!(out, [Some(true)], "odd parity");
        assert!(
            build("74hc00", &given).is_err(),
            "INPUTS is for generic gates"
        );
        assert!(build("7400x", &ModelParams::new()).is_err());
    }

    #[test]
    fn families_set_thresholds_and_delays() {
        let hct = build("74HCT04", &ModelParams::new()).unwrap();
        assert_eq!((hct.timing.vil, hct.timing.vih), (0.8, 2.0));
        let cd = build("CD4011", &ModelParams::from([("VCC".into(), 10.0)])).unwrap();
        assert_eq!((cd.timing.vih, cd.timing.delay), (7.0, 60e-9));
    }

    #[test]
    fn d_flip_flop_takes_d_on_the_rising_edge_only() {
        let mut ff = build("74hc74", &ModelParams::new()).unwrap();
        let mut outs = [None; 4];
        // Unit 1: ~CLR=1, D=1, CLK 0→1, ~PRE=1.
        let idle = [true, true, false, true, true, false, false, true];
        let clocked = [true, true, true, true, true, false, false, true];
        eval(&mut ff, &idle, &clocked, &mut outs);
        assert_eq!(&outs[..2], &[Some(true), Some(false)]);
        // D falls while CLK stays high: no change.
        let d_low = [true, false, true, true, true, false, false, true];
        eval(&mut ff, &clocked, &d_low, &mut outs);
        assert_eq!(outs[0], Some(true));
        // ~CLR wins without a clock.
        let clear = [false, false, true, true, true, false, false, true];
        eval(&mut ff, &d_low, &clear, &mut outs);
        assert_eq!(&outs[..2], &[Some(false), Some(true)]);
    }

    #[test]
    fn counters_count_and_reset() {
        let mut c = build("74hc161", &ModelParams::new()).unwrap();
        let mut outs = [None; 5];
        // ~CLR=1, CLK, D=0, ENP=ENT=1, ~LOAD=1.
        let low = [true, false, false, false, false, false, true, true, true];
        let high = [true, true, false, false, false, false, true, true, true];
        for _ in 0..15 {
            eval(&mut c, &low, &high, &mut outs);
            eval(&mut c, &high, &low, &mut outs);
        }
        assert_eq!(bits(&outs[..4]), 15);
        assert_eq!(outs[4], Some(true), "ripple carry at 15");
        eval(&mut c, &low, &high, &mut outs);
        assert_eq!(bits(&outs[..4]), 0);

        let mut d = build("4017", &ModelParams::new()).unwrap();
        let mut outs = [None; 11];
        for _ in 0..3 {
            eval(&mut d, &[false; 3], &[true, false, false], &mut outs);
        }
        assert_eq!(outs[3], Some(true));
        assert_eq!(outs[10], Some(true), "carry out high for 0..4");
    }

    #[test]
    fn shift_register_shifts_latches_and_tristates() {
        let mut s = build("74hc595", &ModelParams::new()).unwrap();
        let mut outs = [None; 9];
        // Shift in 1, 0, 1 (SER, SRCLK edge), then latch.
        for bit in [true, false, true] {
            eval(
                &mut s,
                &[bit, false, true, false, false],
                &[bit, true, true, false, false],
                &mut outs,
            );
        }
        eval(
            &mut s,
            &[false, false, true, false, false],
            &[false, false, true, true, false],
            &mut outs,
        );
        assert_eq!(bits(&outs[..8]), 0b101);
        eval(
            &mut s,
            &[false, false, true, true, false],
            &[false, false, true, true, true],
            &mut outs,
        );
        assert_eq!(outs[0], None, "~OE high: outputs off");
    }

    #[test]
    fn bcd_decoder_draws_digits() {
        let mut d = build("cd4511", &ModelParams::new()).unwrap();
        let mut outs = [None; 7];
        // 7 = 0b0111, ~LT=1, ~BI=1, LE=0.
        let seven = [true, true, true, false, true, true, false];
        eval(&mut d, &seven, &seven, &mut outs);
        assert_eq!(bits(&outs), 0b000_0111);
        let test = [true, true, true, false, false, true, false];
        eval(&mut d, &seven, &test, &mut outs);
        assert_eq!(bits(&outs), 0x7f, "lamp test lights all");
    }

    #[test]
    fn clock_wakes_at_its_edges() {
        let mut c = build(
            "clock",
            &ModelParams::from([("FREQ".into(), 1e3), ("duty".into(), 0.25)]),
        )
        .unwrap();
        let mut outs = [None];
        let mut io = Io {
            time: 0.0,
            inputs: &[],
            prev: &[],
            analog: &[],
            outputs: &mut outs,
            analog_out: &mut [],
            switches: &mut [],
            wake: None,
            forecast: None,
            bursts: None,
        };
        c.logic.eval(&mut io);
        assert_eq!((io.outputs[0], io.wake), (Some(true), Some(0.25e-3)));
        io.time = 0.25e-3;
        c.logic.eval(&mut io);
        assert_eq!((io.outputs[0], io.wake), (Some(false), Some(1e-3)));
    }

    #[test]
    fn adc_and_dac_convert() {
        let mut adc = build("adc", &ModelParams::from([("BITS".into(), 4.0)])).unwrap();
        let mut outs = [None; 4];
        let mut io = Io {
            time: 0.0,
            inputs: &[true],
            prev: &[false],
            analog: &[2.0],
            outputs: &mut outs,
            analog_out: &mut [],
            switches: &mut [],
            wake: None,
            forecast: None,
            bursts: None,
        };
        adc.logic.eval(&mut io);
        // 2 V of 5 V on 4 bits: floor(6.4) = 6.
        assert_eq!(bits(&outs), 6);

        let mut dac = build(
            "dac",
            &ModelParams::from([("BITS".into(), 4.0), ("VREF".into(), 3.2)]),
        )
        .unwrap();
        let mut v = [0.0];
        let mut io = Io {
            time: 0.0,
            inputs: &[true, false, true, false],
            prev: &[false; 4],
            analog: &[],
            outputs: &mut [],
            analog_out: &mut v,
            switches: &mut [],
            wake: None,
            forecast: None,
            bursts: None,
        };
        dac.logic.eval(&mut io);
        assert!((v[0] - 1.0).abs() < 1e-12, "5/16 of 3.2 V");
    }
}
