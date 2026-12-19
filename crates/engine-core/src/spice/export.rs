//! Export a [`Netlist`] as SPICE element lines.
//!
//! Used to cross-check the engine against ngspice and, later, for "export to
//! SPICE". Node names are reduced to `[A-Za-z0-9_]` (ground becomes `0`);
//! element names get the SPICE type letter prepended when missing.

use std::fmt::Write;

use crate::devices::VariableKind;
use crate::expr::rename_probes;
use crate::netlist::{is_ground, ElementSpec, ModelParams, Netlist, Subcircuit};
use crate::waveform::{Source, Waveform, MIN_EDGE};

/// SPICE name for a node.
pub fn node_name(name: &str) -> String {
    if is_ground(name) {
        return "0".into();
    }
    name.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

/// SPICE name for an element: `letter` + id, unless the id already starts with it.
pub fn element_name(letter: char, id: &str) -> String {
    let id = node_name(id);
    if id.to_ascii_uppercase().starts_with(letter) {
        id
    } else {
        format!("{letter}{id}")
    }
}

fn source(s: &Source) -> String {
    match s {
        Source::Dc(v) => format!("DC {v:e}"),
        Source::Wave(Waveform::Sine {
            offset,
            amplitude,
            freq,
            delay,
            damping,
            phase,
        }) => format!("SIN({offset:e} {amplitude:e} {freq:e} {delay:e} {damping:e} {phase:e})"),
        Source::Wave(Waveform::Pulse {
            v1,
            v2,
            delay,
            rise,
            fall,
            width,
            period,
        }) => {
            let e = |v: f64| if v > 0.0 { v } else { MIN_EDGE };
            let period = if *period > 0.0 { *period } else { 1e30 };
            format!(
                "PULSE({v1:e} {v2:e} {delay:e} {:e} {:e} {width:e} {period:e})",
                e(*rise),
                e(*fall)
            )
        }
        Source::Wave(Waveform::Pwl { points }) => {
            let pts: Vec<String> = points.iter().map(|(t, v)| format!("{t:e} {v:e}")).collect();
            format!("PWL({})", pts.join(" "))
        }
    }
}

/// `NAME=value` pairs of a model, upper-case names.
fn params(model: &ModelParams) -> String {
    let pairs: Vec<String> = model
        .iter()
        .map(|(k, v)| format!("{}={v:e}", k.to_ascii_uppercase()))
        .collect();
    pairs.join(" ")
}

/// SPICE type letter of an element.
fn letter(e: &ElementSpec) -> char {
    match e {
        ElementSpec::Resistor { .. } => 'R',
        ElementSpec::Capacitor { .. } => 'C',
        ElementSpec::Inductor { .. } => 'L',
        ElementSpec::Diode { .. } => 'D',
        ElementSpec::Bjt { .. } => 'Q',
        ElementSpec::Mosfet { .. } => 'M',
        ElementSpec::Jfet { .. } => 'J',
        ElementSpec::Vcvs { .. } => 'E',
        ElementSpec::Vccs { .. } => 'G',
        ElementSpec::Cccs { .. } => 'F',
        ElementSpec::Ccvs { .. } => 'H',
        ElementSpec::MutualInductance { .. } => 'K',
        // Exported as its R, L, C parts, named after it.
        ElementSpec::Crystal { .. } => 'Y',
        ElementSpec::BehavioralVoltage { .. } | ElementSpec::BehavioralCurrent { .. } => 'B',
        ElementSpec::OpAmp { .. }
        | ElementSpec::Comparator { .. }
        | ElementSpec::Regulator { .. }
        | ElementSpec::Timer555 { .. } => 'X',
        ElementSpec::Subcircuit { .. } => 'X',
        // Exported as resistors in their present position.
        ElementSpec::Switch { .. } | ElementSpec::Changeover { .. } => 'S',
        ElementSpec::Potentiometer { .. } => 'R',
        ElementSpec::Variable { what, .. } => match what {
            VariableKind::Resistor => 'R',
            VariableKind::Voltage => 'V',
            VariableKind::Current => 'I',
        },
        ElementSpec::Relay { .. }
        | ElementSpec::Logic { .. }
        | ElementSpec::Driver { .. }
        | ElementSpec::LogicInput { .. }
        | ElementSpec::Thyristor { .. } => 'X',
        ElementSpec::VoltageSource { .. }
        | ElementSpec::FunctionGenerator { .. }
        | ElementSpec::SerialTx { .. } => 'V',
        ElementSpec::CurrentSource { .. } => 'I',
    }
}

/// Element and model lines for `netlist` (no title, analysis or `.end`).
/// Subcircuit definitions come first, one `.subckt` per distinct name.
pub fn to_spice(netlist: &Netlist) -> String {
    let mut defs = Vec::new();
    collect_defs(&netlist.elements, &mut defs);
    let mut out = String::new();
    for d in defs {
        let ports: Vec<String> = d.ports.iter().map(|p| node_name(p)).collect();
        let _ = writeln!(out, ".subckt {} {}", node_name(&d.name), ports.join(" "));
        write_elements(&mut out, &d.elements);
        let _ = writeln!(out, ".ends {}", node_name(&d.name));
    }
    write_elements(&mut out, &netlist.elements);
    out
}

/// Every subcircuit definition used in `elements`, inner ones first.
fn collect_defs<'a>(elements: &'a [ElementSpec], defs: &mut Vec<&'a Subcircuit>) {
    for e in elements {
        if let ElementSpec::Subcircuit { def, .. } = e {
            collect_defs(&def.elements, defs);
            if !defs.iter().any(|d| d.name == def.name) {
                defs.push(def);
            }
        }
    }
}

fn write_elements(out: &mut String, elements: &[ElementSpec]) {
    let n = node_name;
    // SPICE names of the elements, for references (F, H, K, B's `I(...)`).
    let names: std::collections::HashMap<&str, String> = elements
        .iter()
        .map(|e| (e.id(), element_name(letter(e), e.id())))
        .collect();
    let named = |id: &str| names.get(id).cloned().unwrap_or_else(|| node_name(id));
    for e in elements {
        // Writing to a String cannot fail.
        let _ = match e {
            ElementSpec::Resistor { id, a, b, ohms } => {
                writeln!(out, "{} {} {} {ohms:e}", element_name('R', id), n(a), n(b))
            }
            ElementSpec::Capacitor { id, a, b, farads } => {
                writeln!(
                    out,
                    "{} {} {} {farads:e}",
                    element_name('C', id),
                    n(a),
                    n(b)
                )
            }
            ElementSpec::Inductor { id, a, b, henries } => {
                writeln!(
                    out,
                    "{} {} {} {henries:e}",
                    element_name('L', id),
                    n(a),
                    n(b)
                )
            }
            ElementSpec::Diode {
                id,
                anode,
                cathode,
                model,
            } => {
                let name = element_name('D', id);
                writeln!(out, "{name} {} {} M_{name}", n(anode), n(cathode))
                    .and_then(|_| writeln!(out, ".model M_{name} D({})", params(model)))
            }
            ElementSpec::Bjt {
                id,
                c,
                b,
                e,
                pnp,
                model,
            } => {
                let name = element_name('Q', id);
                let kind = if *pnp { "PNP" } else { "NPN" };
                writeln!(out, "{name} {} {} {} M_{name}", n(c), n(b), n(e))
                    .and_then(|_| writeln!(out, ".model M_{name} {kind}({})", params(model)))
            }
            ElementSpec::Mosfet {
                id,
                d,
                g,
                s,
                b,
                pmos,
                model,
            } => {
                // W and L belong on the instance line in SPICE; the rest is the model.
                let name = element_name('M', id);
                let kind = if *pmos { "PMOS" } else { "NMOS" };
                let mut rest = model.clone();
                let mut size = String::new();
                for key in ["W", "L"] {
                    if let Some(k) = rest.keys().find(|k| k.eq_ignore_ascii_case(key)).cloned() {
                        size.push_str(&format!(" {key}={:e}", rest.remove(&k).unwrap_or_default()));
                    }
                }
                writeln!(
                    out,
                    "{name} {} {} {} {} M_{name}{size}",
                    n(d),
                    n(g),
                    n(s),
                    n(b)
                )
                .and_then(|_| writeln!(out, ".model M_{name} {kind}({})", params(&rest)))
            }
            ElementSpec::Jfet {
                id,
                d,
                g,
                s,
                pjf,
                model,
            } => {
                let name = element_name('J', id);
                let kind = if *pjf { "PJF" } else { "NJF" };
                writeln!(out, "{name} {} {} {} M_{name}", n(d), n(g), n(s))
                    .and_then(|_| writeln!(out, ".model M_{name} {kind}({})", params(model)))
            }
            ElementSpec::Vcvs {
                id,
                pos,
                neg,
                cpos,
                cneg,
                gain,
            }
            | ElementSpec::Vccs {
                id,
                pos,
                neg,
                cpos,
                cneg,
                gain,
            } => writeln!(
                out,
                "{} {} {} {} {} {gain:e}",
                names[id.as_str()],
                n(pos),
                n(neg),
                n(cpos),
                n(cneg)
            ),
            ElementSpec::Cccs {
                id,
                pos,
                neg,
                control,
                gain,
            }
            | ElementSpec::Ccvs {
                id,
                pos,
                neg,
                control,
                gain,
            } => writeln!(
                out,
                "{} {} {} {} {gain:e}",
                names[id.as_str()],
                n(pos),
                n(neg),
                named(control)
            ),
            ElementSpec::MutualInductance { id, l1, l2, k } => {
                writeln!(
                    out,
                    "{} {} {} {k:e}",
                    names[id.as_str()],
                    named(l1),
                    named(l2)
                )
            }
            ElementSpec::Crystal {
                id,
                a,
                b,
                rm,
                lm,
                cm,
                c0,
            } => {
                let name = &names[id.as_str()];
                let (n1, n2) = (format!("{name}_n1"), format!("{name}_n2"));
                writeln!(out, "R{name}_m {} {n1} {rm:e}", n(a))
                    .and_then(|_| writeln!(out, "L{name}_m {n1} {n2} {lm:e}"))
                    .and_then(|_| writeln!(out, "C{name}_m {n2} {} {cm:e}", n(b)))
                    .and_then(|_| writeln!(out, "C{name}_0 {} {} {c0:e}", n(a), n(b)))
            }
            ElementSpec::BehavioralVoltage { id, pos, neg, expr }
            | ElementSpec::BehavioralCurrent { id, pos, neg, expr } => {
                let kind = if matches!(e, ElementSpec::BehavioralVoltage { .. }) {
                    'V'
                } else {
                    'I'
                };
                let expr = rename_probes(expr, node_name, named);
                writeln!(
                    out,
                    "{} {} {} {kind}={{{expr}}}",
                    names[id.as_str()],
                    n(pos),
                    n(neg)
                )
            }
            // Macro-models have no SPICE primitive; say so in the deck.
            ElementSpec::OpAmp { id, .. }
            | ElementSpec::Comparator { id, .. }
            | ElementSpec::Regulator { id, .. }
            | ElementSpec::Timer555 { id, .. } => {
                writeln!(out, "* {}: macro-model not exported", names[id.as_str()])
            }
            ElementSpec::Switch {
                id,
                a,
                b,
                closed,
                ron,
                roff,
            } => {
                let r = if *closed { ron } else { roff };
                writeln!(out, "{} {} {} {r:e}", element_name('R', id), n(a), n(b))
            }
            ElementSpec::Changeover {
                id,
                com,
                nc,
                no,
                on,
                ron,
                roff,
            } => {
                let name = element_name('R', id);
                let (rnc, rno) = if *on { (roff, ron) } else { (ron, roff) };
                writeln!(
                    out,
                    "{name}_NC {} {} {rnc:e}\n{name}_NO {} {} {rno:e}",
                    n(com),
                    n(nc),
                    n(com),
                    n(no)
                )
            }
            ElementSpec::Variable {
                id,
                a,
                b,
                what,
                value,
                rout,
            } => {
                // Exported at its present value.
                let name = element_name(letter(e), id);
                match what {
                    VariableKind::Resistor => writeln!(out, "{name} {} {} {value:e}", n(a), n(b)),
                    VariableKind::Voltage => writeln!(
                        out,
                        "{name} {name}_int {} DC {value:e}\nR{name}_out {} {name}_int {rout:e}",
                        n(b),
                        n(a)
                    ),
                    VariableKind::Current => writeln!(out, "{name} {} {} DC {value:e}", n(b), n(a)),
                }
            }
            ElementSpec::Potentiometer {
                id,
                a,
                wiper,
                b,
                ohms,
                position,
            } => {
                let name = element_name('R', id);
                let (ra, rb) = (ohms * position.max(1e-6), ohms * (1.0 - position).max(1e-6));
                writeln!(
                    out,
                    "{name}_A {} {} {ra:e}\n{name}_B {} {} {rb:e}",
                    n(a),
                    n(wiper),
                    n(wiper),
                    n(b)
                )
            }
            ElementSpec::Relay { id, .. }
            | ElementSpec::Logic { id, .. }
            | ElementSpec::Driver { id, .. }
            | ElementSpec::LogicInput { id, .. }
            | ElementSpec::Thyristor { id, .. } => {
                writeln!(
                    out,
                    "* {}: not exported (no SPICE primitive)",
                    names[id.as_str()]
                )
            }
            ElementSpec::Subcircuit { id, pins, def } => {
                let pins: Vec<String> = pins.iter().map(|p| n(p)).collect();
                writeln!(
                    out,
                    "{} {} {}",
                    names[id.as_str()],
                    pins.join(" "),
                    node_name(&def.name)
                )
            }
            ElementSpec::VoltageSource {
                id,
                pos,
                neg,
                volts,
            } => writeln!(
                out,
                "{} {} {} {}",
                element_name('V', id),
                n(pos),
                n(neg),
                source(volts)
            ),
            // As a source with its starting settings.
            ElementSpec::FunctionGenerator {
                id,
                pos,
                neg,
                wave,
                freq,
                amplitude,
                offset,
                duty,
                phase,
            } => {
                let settings = crate::devices::funcgen::Settings {
                    wave: *wave,
                    freq: *freq,
                    amplitude: *amplitude,
                    offset: *offset,
                    duty: *duty,
                    phase: *phase,
                };
                writeln!(
                    out,
                    "{} {} {} {}",
                    element_name('V', id),
                    n(pos),
                    n(neg),
                    source(&settings.as_source())
                )
            }
            // Idle line: nothing is sent in a SPICE run.
            ElementSpec::SerialTx {
                id,
                pos,
                neg,
                invert,
                high,
                ..
            } => writeln!(
                out,
                "{} {} {} DC {:e}",
                element_name('V', id),
                n(pos),
                n(neg),
                if *invert { 0.0 } else { *high }
            ),
            ElementSpec::CurrentSource { id, from, to, amps } => writeln!(
                out,
                "{} {} {} {}",
                element_name('I', id),
                n(from),
                n(to),
                source(amps)
            ),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exports_elements() {
        let net: Netlist = serde_json::from_str(
            r#"{"elements":[
              {"kind":"voltageSource","id":"Vin","pos":"in","neg":"gnd","volts":
                {"shape":"pulse","v1":0,"v2":5,"width":1e-3,"period":2e-3}},
              {"kind":"resistor","id":"load","a":"in","b":"out-1","ohms":1000},
              {"kind":"diode","id":"D1","anode":"out-1","cathode":"0","model":{"is":1e-14,"Rs":2}}]}"#,
        )
        .unwrap();
        let s = to_spice(&net);
        assert!(s.contains("Vin in 0 PULSE(0e0 5e0 0e0 1e-9 1e-9 1e-3 2e-3)"));
        assert!(s.contains("Rload in out_1 1e3"));
        assert!(s.contains("D1 out_1 0 M_D1\n.model M_D1 D(RS=2e0 IS=1e-14)"));
    }
}
