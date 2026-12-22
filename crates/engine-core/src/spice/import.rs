//! Import SPICE libraries and netlists: `.model`, `.subckt` / `.ends`,
//! `.param` (global and subcircuit parameters, `{expressions}`), and the
//! element lines R C L D Q M J V I E F G H B K X.
//!
//! Import is forgiving: what it cannot use becomes a warning (with the line
//! number) instead of failing the whole file.
//! - Model parameters the engine does not read (vendor metadata such as
//!   `IAVE`, `VPK`, `MFG`, and effects it does not model) are dropped.
//! - A subcircuit with an unsupported line (POLY sources, switches, ...) is
//!   left out; so is a top-level element.
//!
//! Names are case-insensitive in SPICE, so element ids, node names and
//! parameter names come out in lower case. The first line is a title (as in
//! any SPICE netlist) unless it starts with `.` or `*`, as library files do.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::devices::{BjtParams, DiodeParams, JfetParams, MosParams};
use crate::expr::{evaluate, spice_number, substitute};
use crate::netlist::{ElementSpec, ModelParams, Subcircuit};
use crate::waveform::{Source, Waveform};

/// Device type of a `.model`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelKind {
    /// Diode (`D`).
    D,
    /// NPN bipolar transistor.
    Npn,
    /// PNP bipolar transistor.
    Pnp,
    /// N-channel MOSFET.
    Nmos,
    /// P-channel MOSFET.
    Pmos,
    /// N-channel JFET.
    Njf,
    /// P-channel JFET.
    Pjf,
}

impl ModelKind {
    fn parse(s: &str) -> Option<Self> {
        Some(match s.to_ascii_lowercase().as_str() {
            "d" => Self::D,
            "npn" => Self::Npn,
            "pnp" => Self::Pnp,
            "nmos" => Self::Nmos,
            "pmos" => Self::Pmos,
            "njf" => Self::Njf,
            "pjf" => Self::Pjf,
            _ => return None,
        })
    }

    /// Is `name` a parameter the engine reads for this kind?
    fn accepts(self, name: &str) -> bool {
        match self {
            Self::D => DiodeParams::accepts(name),
            Self::Npn | Self::Pnp => BjtParams::accepts(name) && !BJT_UNSUPPORTED.contains(&name),
            Self::Nmos | Self::Pmos => MosParams::accepts(name),
            Self::Njf | Self::Pjf => JfetParams::accepts(name),
        }
    }
}

/// BJT parameters the engine knows but does not model: dropped on import.
const BJT_UNSUPPORTED: [&str; 4] = ["PTF", "IRB", "CJS", "CCS"];

/// A `.model` card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelDef {
    /// Model name (lower case).
    pub name: String,
    /// Device type.
    pub kind: ModelKind,
    /// Parameters the engine reads (upper case names).
    pub params: ModelParams,
}

/// Everything found in a SPICE text.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Library {
    /// Top-level `.model` cards.
    pub models: Vec<ModelDef>,
    /// Subcircuits, instantiated with their default parameters.
    pub subcircuits: Vec<Subcircuit>,
    /// Top-level elements (when the text is a whole netlist).
    pub elements: Vec<ElementSpec>,
    /// What was skipped or changed, with line numbers.
    pub warnings: Vec<String>,
}

/// Parse SPICE `text`. Never fails: problems become [`Library::warnings`].
pub fn import(text: &str) -> Library {
    let lines = logical_lines(text);
    let mut top = Vec::new();
    let mut defs: Vec<RawSubckt> = Vec::new();
    let mut warnings = Vec::new();
    let mut open: Option<RawSubckt> = None;
    let mut in_control = false;
    for line in lines {
        let lower = line.text.to_ascii_lowercase();
        let word = lower.split_whitespace().next().unwrap_or("");
        match word {
            ".control" => in_control = true,
            ".endc" => in_control = false,
            _ if in_control => {}
            ".end" => break,
            ".subckt" => {
                if let Some(def) = open.take() {
                    warnings.push(format!(
                        "line {}: .subckt inside '{}' is treated as global",
                        line.number, def.name
                    ));
                    defs.push(def);
                }
                match RawSubckt::parse(&line) {
                    Ok(def) => open = Some(def),
                    Err(e) => warnings.push(format!("line {}: {e}", line.number)),
                }
            }
            ".ends" => match open.take() {
                Some(def) => defs.push(def),
                None => warnings.push(format!("line {}: .ends without .subckt", line.number)),
            },
            _ => match &mut open {
                Some(def) => def.body.push(line),
                None => top.push(line),
            },
        }
    }
    if let Some(def) = open {
        warnings.push(format!(
            "subcircuit '{}' has no .ends; used as if it had",
            def.name
        ));
        defs.push(def);
    }

    let mut im = Importer {
        defs: defs.iter().map(|d| (d.name.clone(), d)).collect(),
        warnings,
    };
    let mut global = Scope::default();
    im.declarations(&top, &mut global);
    let mut lib = Library {
        models: global.models.values().cloned().collect(),
        ..Library::default()
    };
    lib.models.sort_by(|a, b| a.name.cmp(&b.name));
    for def in &defs {
        match im.instantiate(def, &HashMap::new(), &global, 0) {
            Ok(sub) => lib.subcircuits.push(sub),
            Err(e) => im
                .warnings
                .push(format!("subcircuit '{}' left out: {e}", def.name)),
        }
    }
    for line in top.iter().filter(|l| !l.text.starts_with('.')) {
        match im.element(line, &global, 0) {
            Ok(mut e) => lib.elements.append(&mut e),
            Err(e) => im
                .warnings
                .push(format!("line {}: {e}; element left out", line.number)),
        }
    }
    lib.warnings = im.warnings;
    lib
}

/// One logical line: continuations joined, comments removed.
#[derive(Debug, Clone)]
struct Line {
    number: usize,
    text: String,
}

fn logical_lines(text: &str) -> Vec<Line> {
    let mut out: Vec<Line> = Vec::new();
    for (k, raw) in text.lines().enumerate() {
        let no = k + 1;
        let trimmed = raw.trim();
        if k == 0 && !trimmed.is_empty() && !trimmed.starts_with(['.', '*']) {
            continue; // title
        }
        if trimmed.is_empty() || trimmed.starts_with('*') {
            continue;
        }
        let code = strip_comment(trimmed);
        if let Some(rest) = code.strip_prefix('+') {
            if let Some(last) = out.last_mut() {
                last.text.push(' ');
                last.text.push_str(rest.trim());
            }
            continue;
        }
        if !code.is_empty() {
            out.push(Line {
                number: no,
                text: code.to_owned(),
            });
        }
    }
    out
}

/// Remove `;` comments and ` $ ` comments (outside braces).
fn strip_comment(line: &str) -> &str {
    let mut depth = 0;
    let b = line.as_bytes();
    for (i, &c) in b.iter().enumerate() {
        match c {
            b'{' => depth += 1,
            b'}' => depth -= 1,
            b';' if depth == 0 => return line[..i].trim_end(),
            b'$' if depth == 0 && (i == 0 || b[i - 1].is_ascii_whitespace()) => {
                return line[..i].trim_end()
            }
            _ => {}
        }
    }
    line
}

/// Split into tokens: whitespace, `,`, `(`, `)` separate; `{...}` and
/// `'...'` stay whole (as `{...}`); `a = b` becomes `a=b`.
fn tokens(text: &str) -> Vec<String> {
    let mut raw: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut chars = text.chars().peekable();
    let flush = |cur: &mut String, raw: &mut Vec<String>| {
        if !cur.is_empty() {
            raw.push(std::mem::take(cur));
        }
    };
    while let Some(c) = chars.next() {
        match c {
            '{' | '\'' => {
                let close = if c == '{' { '}' } else { '\'' };
                let mut depth = 1;
                let mut inner = String::new();
                for d in chars.by_ref() {
                    if c == '{' && d == '{' {
                        depth += 1;
                    } else if d == close {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    inner.push(d);
                }
                cur.push('{');
                cur.push_str(&inner);
                cur.push('}');
            }
            '=' => {
                flush(&mut cur, &mut raw);
                raw.push("=".into());
            }
            c if c.is_whitespace() || matches!(c, ',' | '(' | ')') => flush(&mut cur, &mut raw),
            c => cur.push(c),
        }
    }
    flush(&mut cur, &mut raw);
    // Join `a = b`.
    let mut out: Vec<String> = Vec::with_capacity(raw.len());
    let mut k = 0;
    while k < raw.len() {
        if raw[k] == "=" && !out.is_empty() && k + 1 < raw.len() {
            let prev = out.pop().unwrap_or_default();
            out.push(format!("{prev}={}", raw[k + 1]));
            k += 2;
        } else {
            out.push(raw[k].clone());
            k += 1;
        }
    }
    out
}

/// Split `key=value` (key lower-cased).
fn key_value(token: &str) -> Option<(String, &str)> {
    let (k, v) = token.split_once('=')?;
    Some((k.to_ascii_lowercase(), v))
}

/// A `.subckt` as written, instantiated on use.
#[derive(Debug)]
struct RawSubckt {
    name: String,
    ports: Vec<String>,
    /// Default parameters as (name, value text).
    defaults: Vec<(String, String)>,
    body: Vec<Line>,
}

impl RawSubckt {
    fn parse(line: &Line) -> Result<Self, String> {
        let t = tokens(&line.text);
        let name = t.get(1).ok_or(".subckt needs a name")?.to_ascii_lowercase();
        let mut ports = Vec::new();
        let mut defaults = Vec::new();
        for tok in &t[2..] {
            if tok.eq_ignore_ascii_case("params:") {
                continue;
            }
            match key_value(tok) {
                Some((k, v)) => defaults.push((k, v.to_owned())),
                None if defaults.is_empty() => ports.push(tok.to_ascii_lowercase()),
                None => return Err(format!("unexpected '{tok}' after parameters")),
            }
        }
        Ok(Self {
            name,
            ports,
            defaults,
            body: Vec::new(),
        })
    }
}

/// Parameters and models visible at one level.
#[derive(Debug, Default)]
struct Scope<'p> {
    params: HashMap<String, f64>,
    models: HashMap<String, ModelDef>,
    parent: Option<&'p Scope<'p>>,
}

impl Scope<'_> {
    fn param(&self, name: &str) -> Option<f64> {
        self.params
            .get(name)
            .copied()
            .or_else(|| self.parent.and_then(|p| p.param(name)))
    }

    fn model(&self, name: &str) -> Option<&ModelDef> {
        self.models
            .get(&name.to_ascii_lowercase())
            .or_else(|| self.parent.and_then(|p| p.model(name)))
    }

    /// A number, parameter name or `{expression}`.
    fn value(&self, token: &str) -> Result<f64, String> {
        let lookup = |n: &str| self.param(n);
        if let Some(inner) = token.strip_prefix('{').and_then(|t| t.strip_suffix('}')) {
            return evaluate(inner, &lookup);
        }
        let (sign, unsigned) = match token.strip_prefix('-') {
            Some(rest) => (-1.0, rest),
            None => (1.0, token.strip_prefix('+').unwrap_or(token)),
        };
        spice_number(unsigned)
            .or_else(|| self.param(&unsigned.to_ascii_lowercase()))
            .map(|v| sign * v)
            .ok_or_else(|| format!("'{token}' is not a number"))
    }
}

/// Deepest subcircuit nesting accepted on import.
const MAX_DEPTH: usize = 32;

struct Importer<'d> {
    defs: HashMap<String, &'d RawSubckt>,
    warnings: Vec<String>,
}

impl Importer<'_> {
    /// `.param` and `.model` lines into `scope`, in order; other dot lines
    /// are reported when they matter.
    fn declarations(&mut self, lines: &[Line], scope: &mut Scope<'_>) {
        for line in lines.iter().filter(|l| l.text.starts_with('.')) {
            let t = tokens(&line.text);
            let word = t[0].to_ascii_lowercase();
            let result = match word.as_str() {
                ".param" => t[1..].iter().try_for_each(|tok| {
                    let (k, v) = key_value(tok)
                        .ok_or_else(|| format!("expected name=value, got '{tok}'"))?;
                    let value = scope.value(v)?;
                    scope.params.insert(k, value);
                    Ok(())
                }),
                ".model" => self.model(&t, line.number, scope).map(|m| {
                    if let Some(m) = m {
                        scope.models.insert(m.name.clone(), m);
                    }
                }),
                // `.lib file section` loads a file; a bare `.lib section` /
                // `.endl` only marks a section of the library being read.
                ".include" | ".inc" => {
                    Err("files cannot be included here; import that file too".to_string())
                }
                ".lib" if t.len() >= 3 => {
                    Err("files cannot be included here; import that file too".to_string())
                }
                ".func" => Err(".func is not supported".to_string()),
                _ => Ok(()),
            };
            if let Err(e) = result {
                self.warnings.push(format!("line {}: {e}", line.number));
            }
        }
    }

    fn model(
        &mut self,
        t: &[String],
        no: usize,
        scope: &Scope<'_>,
    ) -> Result<Option<ModelDef>, String> {
        let (Some(name), Some(kind_text)) = (t.get(1), t.get(2)) else {
            return Err(".model needs a name and a type".into());
        };
        let name = name.to_ascii_lowercase();
        let Some(kind) = ModelKind::parse(kind_text) else {
            self.warnings.push(format!(
                "line {no}: model '{name}': type {kind_text} is not supported; left out"
            ));
            return Ok(None);
        };
        let mut params = ModelParams::new();
        let mut dropped = Vec::new();
        for tok in &t[3..] {
            let Some((k, v)) = key_value(tok) else {
                dropped.push(tok.to_ascii_uppercase());
                continue;
            };
            let key = k.to_ascii_uppercase();
            if !kind.accepts(&key) {
                dropped.push(key);
                continue;
            }
            match scope.value(v) {
                Ok(x) => {
                    params.insert(key, x);
                }
                Err(e) => self.warnings.push(format!(
                    "line {no}: model '{name}': {key}: {e}; default used"
                )),
            }
        }
        if let Some(level) = params
            .get("LEVEL")
            .filter(|_| matches!(kind, ModelKind::Nmos | ModelKind::Pmos))
        {
            if *level != 1.0 && *level != 44.0 {
                self.warnings.push(format!(
                    "line {no}: model '{name}': MOSFET LEVEL={level} is not supported (1 or 44); parts using it will not simulate"
                ));
            }
        }
        if !dropped.is_empty() {
            self.warnings.push(format!(
                "line {no}: model '{name}': ignored {}",
                dropped.join(", ")
            ));
        }
        Ok(Some(ModelDef { name, kind, params }))
    }

    /// Instantiate `def` with `given` parameter overrides.
    fn instantiate(
        &mut self,
        def: &RawSubckt,
        given: &HashMap<String, f64>,
        global: &Scope<'_>,
        depth: usize,
    ) -> Result<Subcircuit, String> {
        if depth >= MAX_DEPTH {
            return Err(format!(
                "nested deeper than {MAX_DEPTH} (is '{}' recursive?)",
                def.name
            ));
        }
        let mut scope = Scope {
            parent: Some(global),
            ..Scope::default()
        };
        for (k, v) in &def.defaults {
            let value = match given.get(k) {
                Some(x) => *x,
                None => scope.value(v)?,
            };
            scope.params.insert(k.clone(), value);
        }
        for k in given
            .keys()
            .filter(|k| !def.defaults.iter().any(|(d, _)| d == *k))
        {
            self.warnings.push(format!(
                "subcircuit '{}' has no parameter '{k}'; ignored",
                def.name
            ));
        }
        self.declarations(&def.body, &mut scope);
        let mut elements = Vec::new();
        for line in def.body.iter().filter(|l| !l.text.starts_with('.')) {
            let mut e = self.element(line, &scope, depth).map_err(|e| {
                // Keep the innermost line number only.
                if e.starts_with("line ") {
                    e
                } else {
                    format!("line {}: {e}", line.number)
                }
            })?;
            elements.append(&mut e);
        }
        Ok(Subcircuit {
            name: def.name.clone(),
            ports: def.ports.clone(),
            elements,
        })
    }

    /// One element line.
    fn element(
        &mut self,
        line: &Line,
        scope: &Scope<'_>,
        depth: usize,
    ) -> Result<Vec<ElementSpec>, String> {
        let tokens_of_line = tokens(&line.text);
        // Only separators (`,`, `()`): nothing to read, like a blank line.
        let Some(first) = tokens_of_line.first() else {
            return Ok(Vec::new());
        };
        let id = first.to_ascii_lowercase();
        let letter = id.chars().next().unwrap_or(' ');
        // For messages from the closures below (`id` itself moves into the element).
        let tag = id.clone();
        let node = |k: usize| {
            tokens_of_line
                .get(k)
                .map(|n| n.to_ascii_lowercase())
                .ok_or_else(|| format!("{tag}: missing node {k}"))
        };
        let positional: Vec<&String> = tokens_of_line.iter().filter(|x| !x.contains('=')).collect();
        let value_at = |k: usize| -> Result<f64, String> {
            let token = tokens_of_line
                .get(k)
                .ok_or_else(|| format!("{tag}: missing value"))?;
            // `R1 a b R=1k` style.
            let value = key_value(token).map_or(token.as_str(), |(_, value)| value);
            scope.value(value)
        };
        let mut warn_rest = |from: usize, what: &str| {
            let extra: Vec<&str> = tokens_of_line
                .iter()
                .skip(from)
                .map(String::as_str)
                .collect();
            if !extra.is_empty() {
                self.warnings.push(format!(
                    "line {}: {tag}: ignored {what} {}",
                    line.number,
                    extra.join(" ")
                ));
            }
        };
        let one = |e: ElementSpec| -> Result<Vec<ElementSpec>, String> { Ok(vec![e]) };
        match letter {
            'r' | 'c' | 'l' => {
                let (a, b, x) = (node(1)?, node(2)?, value_at(3)?);
                warn_rest(4, "options");
                one(match letter {
                    'r' => ElementSpec::Resistor { id, a, b, ohms: x },
                    'c' => ElementSpec::Capacitor {
                        id,
                        a,
                        b,
                        farads: x,
                    },
                    _ => ElementSpec::Inductor {
                        id,
                        a,
                        b,
                        henries: x,
                    },
                })
            }
            'd' => {
                let model = self.model_of(scope, tokens_of_line.get(3), &[ModelKind::D], &id)?;
                let mut params = model.params.clone();
                if let Some(area) = area(&tokens_of_line, 4, scope)? {
                    scale(
                        &mut params,
                        &[
                            (&["IS"], 1e-14),
                            (&["CJO", "CJ0", "CJ"], 0.0),
                            (&["IBV"], 1e-3),
                        ],
                        area,
                    );
                    scale(&mut params, &[(&["RS"], 0.0)], 1.0 / area);
                }
                one(ElementSpec::Diode {
                    id,
                    anode: node(1)?,
                    cathode: node(2)?,
                    model: params,
                })
            }
            'q' => {
                // Q c b e [substrate] model [area]
                let four = positional.len() >= 6
                    && scope.model(positional[4]).is_none()
                    && scope.model(positional[5]).is_some();
                let at = if four { 5 } else { 4 };
                if four {
                    self.warnings.push(format!(
                        "line {}: {id}: substrate node ignored",
                        line.number
                    ));
                }
                let model = self.model_of(
                    scope,
                    tokens_of_line.get(at),
                    &[ModelKind::Npn, ModelKind::Pnp],
                    &id,
                )?;
                let mut params = model.params.clone();
                if let Some(area) = area(&tokens_of_line, at + 1, scope)? {
                    let up: &[(&[&str], f64)] = &[
                        (&["IS"], 1e-16),
                        (&["ISE"], 0.0),
                        (&["ISC"], 0.0),
                        (&["IKF", "IK"], 0.0),
                        (&["IKR"], 0.0),
                        (&["ITF"], 0.0),
                        (&["CJE"], 0.0),
                        (&["CJC"], 0.0),
                    ];
                    scale(&mut params, up, area);
                    scale(
                        &mut params,
                        &[(&["RB"], 0.0), (&["RE"], 0.0), (&["RC"], 0.0)],
                        1.0 / area,
                    );
                }
                one(ElementSpec::Bjt {
                    id,
                    c: node(1)?,
                    b: node(2)?,
                    e: node(3)?,
                    pnp: model.kind == ModelKind::Pnp,
                    model: params,
                })
            }
            'm' => {
                let model = self.model_of(
                    scope,
                    tokens_of_line.get(5),
                    &[ModelKind::Nmos, ModelKind::Pmos],
                    &id,
                )?;
                let mut params = model.params.clone();
                let mut mult = 1.0;
                for token in tokens_of_line.iter().skip(6) {
                    let Some((k, value)) = key_value(token) else {
                        continue;
                    };
                    match k.as_str() {
                        "w" | "l" => {
                            params.insert(k.to_ascii_uppercase(), scope.value(value)?);
                        }
                        "m" => mult = scope.value(value)?,
                        _ => self.warnings.push(format!(
                            "line {}: {id}: ignored {}",
                            line.number,
                            token.to_ascii_uppercase()
                        )),
                    }
                }
                if mult != 1.0 {
                    let w = params.get("W").copied().unwrap_or(100e-6);
                    params.insert("W".into(), w * mult);
                }
                one(ElementSpec::Mosfet {
                    id,
                    d: node(1)?,
                    g: node(2)?,
                    s: node(3)?,
                    b: node(4)?,
                    pmos: model.kind == ModelKind::Pmos,
                    model: params,
                })
            }
            'j' => {
                let model = self.model_of(
                    scope,
                    tokens_of_line.get(4),
                    &[ModelKind::Njf, ModelKind::Pjf],
                    &id,
                )?;
                let mut params = model.params.clone();
                if let Some(area) = area(&tokens_of_line, 5, scope)? {
                    scale(
                        &mut params,
                        &[
                            (&["BETA"], 1e-4),
                            (&["IS"], 1e-14),
                            (&["CGS"], 0.0),
                            (&["CGD"], 0.0),
                        ],
                        area,
                    );
                    scale(&mut params, &[(&["RD"], 0.0), (&["RS"], 0.0)], 1.0 / area);
                }
                one(ElementSpec::Jfet {
                    id,
                    d: node(1)?,
                    g: node(2)?,
                    s: node(3)?,
                    pjf: model.kind == ModelKind::Pjf,
                    model: params,
                })
            }
            'v' | 'i' => {
                let (pos, neg) = (node(1)?, node(2)?);
                let source = self.source(&tokens_of_line[3..], scope, line.number, &id)?;
                one(if letter == 'v' {
                    ElementSpec::VoltageSource {
                        id,
                        pos,
                        neg,
                        volts: source,
                    }
                } else {
                    ElementSpec::CurrentSource {
                        id,
                        from: pos,
                        to: neg,
                        amps: source,
                    }
                })
            }
            'e' | 'g' => {
                let (pos, neg) = (node(1)?, node(2)?);
                if let Some(expr) = raw_after_key(&line.text, "value") {
                    let expr = substitute(&expr, &|n| scope.param(n));
                    return one(behavioral(letter == 'e', id, pos, neg, expr));
                }
                if tokens_of_line
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case("poly"))
                {
                    return Err(format!("{id}: POLY sources are not supported"));
                }
                let gain = value_at(5)?;
                let (cpos, cneg) = (node(3)?, node(4)?);
                one(if letter == 'e' {
                    ElementSpec::Vcvs {
                        id,
                        pos,
                        neg,
                        cpos,
                        cneg,
                        gain,
                    }
                } else {
                    ElementSpec::Vccs {
                        id,
                        pos,
                        neg,
                        cpos,
                        cneg,
                        gain,
                    }
                })
            }
            'f' | 'h' => {
                if tokens_of_line
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case("poly"))
                {
                    return Err(format!("{id}: POLY sources are not supported"));
                }
                let (pos, neg, control, gain) = (node(1)?, node(2)?, node(3)?, value_at(4)?);
                one(if letter == 'f' {
                    ElementSpec::Cccs {
                        id,
                        pos,
                        neg,
                        control,
                        gain,
                    }
                } else {
                    ElementSpec::Ccvs {
                        id,
                        pos,
                        neg,
                        control,
                        gain,
                    }
                })
            }
            'b' => {
                let (pos, neg) = (node(1)?, node(2)?);
                let voltage = raw_after_key(&line.text, "v");
                let expr = voltage
                    .clone()
                    .or_else(|| raw_after_key(&line.text, "i"))
                    .ok_or_else(|| format!("{id}: expected V=... or I=..."))?;
                let expr = substitute(&expr, &|n| scope.param(n));
                one(behavioral(voltage.is_some(), id, pos, neg, expr))
            }
            'k' => {
                // K L1 L2 [L3 ...] k
                let Some((k, inductors)) = positional
                    .get(1..)
                    .and_then(<[_]>::split_last)
                    .filter(|(_, l)| l.len() >= 2)
                else {
                    return Err(format!("{id}: needs two inductors and a coupling"));
                };
                let inductors: Vec<String> =
                    inductors.iter().map(|n| n.to_ascii_lowercase()).collect();
                let k = scope.value(k)?;
                let mut out = Vec::new();
                for i in 0..inductors.len() {
                    for j in i + 1..inductors.len() {
                        let id = if inductors.len() == 2 {
                            id.clone()
                        } else {
                            format!("{id}_{}_{}", inductors[i], inductors[j])
                        };
                        out.push(ElementSpec::MutualInductance {
                            id,
                            l1: inductors[i].clone(),
                            l2: inductors[j].clone(),
                            k,
                        });
                    }
                }
                Ok(out)
            }
            'x' => {
                let names: Vec<&String> = tokens_of_line[1..]
                    .iter()
                    .take_while(|x| !x.contains('=') && !x.eq_ignore_ascii_case("params:"))
                    .collect();
                let (sub, pins) = names
                    .split_last()
                    .ok_or_else(|| format!("{id}: missing subcircuit name"))?;
                let sub = sub.to_ascii_lowercase();
                let raw = *self
                    .defs
                    .get(&sub)
                    .ok_or_else(|| format!("{id}: unknown subcircuit '{sub}'"))?;
                let mut given = HashMap::new();
                for token in &tokens_of_line[1 + names.len()..] {
                    if let Some((k, value)) = key_value(token) {
                        given.insert(k, scope.value(value)?);
                    }
                }
                let global = scope_root(scope);
                let def = self.instantiate(raw, &given, global, depth + 1)?;
                one(ElementSpec::Subcircuit {
                    id,
                    pins: pins.iter().map(|p| p.to_ascii_lowercase()).collect(),
                    def,
                })
            }
            's' | 'w' => Err(format!("{id}: switches are not supported")),
            't' | 'o' | 'u' | 'y' => Err(format!("{id}: transmission lines are not supported")),
            'a' | 'n' => Err(format!("{id}: XSPICE / OSDI devices are not supported")),
            _ => Err(format!("{id}: unknown element type")),
        }
    }

    fn model_of<'s>(
        &self,
        scope: &'s Scope<'_>,
        name: Option<&String>,
        kinds: &[ModelKind],
        id: &str,
    ) -> Result<&'s ModelDef, String> {
        let name = name.ok_or_else(|| format!("{id}: missing model name"))?;
        let m = scope
            .model(name)
            .ok_or_else(|| format!("{id}: unknown model '{name}'"))?;
        if !kinds.contains(&m.kind) {
            return Err(format!("{id}: model '{name}' is a {:?} model", m.kind));
        }
        Ok(m)
    }

    /// Independent source value: `[DC] v`, `SIN(...)`, `PULSE(...)`, `PWL(...)`;
    /// `AC` values are skipped (no AC analysis yet).
    fn source(
        &mut self,
        tokens_of_line: &[String],
        scope: &Scope<'_>,
        line_number: usize,
        id: &str,
    ) -> Result<Source, String> {
        let mut dc = None;
        let mut wave = None;
        let mut next = 0;
        let numbers = |from: usize| -> Vec<f64> {
            tokens_of_line[from..]
                .iter()
                .map_while(|x| scope.value(x).ok())
                .collect()
        };
        while next < tokens_of_line.len() {
            let word = tokens_of_line[next].to_ascii_lowercase();
            match word.as_str() {
                "dc" => {
                    dc =
                        Some(scope.value(tokens_of_line.get(next + 1).ok_or("DC needs a value")?)?);
                    next += 2;
                }
                "ac" => {
                    next += 1 + numbers(next + 1).len().min(2);
                }
                "sin" | "pulse" | "pwl" => {
                    let values = numbers(next + 1);
                    next += 1 + values.len();
                    let at = |i: usize, default: f64| values.get(i).copied().unwrap_or(default);
                    wave = Some(match word.as_str() {
                        "sin" => Waveform::Sine {
                            offset: at(0, 0.0),
                            amplitude: at(1, 0.0),
                            freq: at(2, 0.0),
                            delay: at(3, 0.0),
                            damping: at(4, 0.0),
                            phase: at(5, 0.0),
                        },
                        "pulse" => Waveform::Pulse {
                            v1: at(0, 0.0),
                            v2: at(1, 0.0),
                            delay: at(2, 0.0),
                            rise: at(3, 0.0),
                            fall: at(4, 0.0),
                            width: at(5, 1e30),
                            period: at(6, 0.0),
                        },
                        _ => Waveform::Pwl {
                            points: values.chunks_exact(2).map(|p| (p[0], p[1])).collect(),
                        },
                    });
                }
                "exp" | "sffm" | "am" | "trrandom" | "trnoise" => {
                    self.warnings.push(format!(
                        "line {line_number}: {id}: {} waveform is not supported; DC value used",
                        word.to_ascii_uppercase()
                    ));
                    next += 1 + numbers(next + 1).len();
                }
                _ => {
                    match scope.value(&tokens_of_line[next]) {
                        Ok(values) if dc.is_none() => dc = Some(values),
                        _ => self.warnings.push(format!(
                            "line {line_number}: {id}: ignored '{}'",
                            tokens_of_line[next]
                        )),
                    }
                    next += 1;
                }
            }
        }
        let source = match wave {
            Some(w) => Source::Wave(w),
            None => Source::Dc(dc.unwrap_or(0.0)),
        };
        source.validate().map_err(|e| format!("{id}: {e}"))?;
        Ok(source)
    }
}

/// The outermost scope (globals) of a chain.
fn scope_root<'a>(scope: &'a Scope<'a>) -> &'a Scope<'a> {
    scope.parent.map_or(scope, scope_root)
}

/// Optional area factor (a bare number) at token `k`.
fn area(t: &[String], k: usize, scope: &Scope<'_>) -> Result<Option<f64>, String> {
    match t.get(k) {
        Some(tok) if !tok.contains('=') && !tok.eq_ignore_ascii_case("off") => {
            let a = scope.value(tok)?;
            if a <= 0.0 {
                return Err(format!("area factor must be > 0, got {a}"));
            }
            Ok((a != 1.0).then_some(a))
        }
        _ => Ok(None),
    }
}

/// Multiply each parameter (any of its aliases; else its default) by `factor`.
fn scale(params: &mut ModelParams, which: &[(&[&str], f64)], factor: f64) {
    for (names, default) in which {
        let key = params
            .keys()
            .find(|k| names.iter().any(|n| n.eq_ignore_ascii_case(k)))
            .cloned();
        match key {
            Some(k) => {
                if let Some(v) = params.get_mut(&k) {
                    *v *= factor;
                }
            }
            None if *default != 0.0 => {
                params.insert(names[0].to_owned(), default * factor);
            }
            None => {}
        }
    }
}

/// Text after `key=` (case-insensitive, as a whole word), braces removed:
/// the expression of `B1 a b V={...}` or `E1 a b VALUE={...}`.
fn raw_after_key(text: &str, key: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let b = lower.as_bytes();
    let mut from = 0;
    while let Some(k) = lower[from..].find(key).map(|k| k + from) {
        let before_ok = k == 0 || b[k - 1].is_ascii_whitespace();
        let rest = lower[k + key.len()..].trim_start();
        if before_ok && rest.starts_with('=') {
            let start = text.len() - rest.len() + 1;
            let expr = text[start..].trim();
            let expr = expr
                .strip_prefix('{')
                .and_then(|e| e.strip_suffix('}'))
                .unwrap_or(expr);
            return Some(expr.trim().to_owned());
        }
        from = k + key.len();
    }
    None
}

fn behavioral(voltage: bool, id: String, pos: String, neg: String, expr: String) -> ElementSpec {
    if voltage {
        ElementSpec::BehavioralVoltage { id, pos, neg, expr }
    } else {
        ElementSpec::BehavioralCurrent { id, pos, neg, expr }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIB: &str = "\
* vendor library
.model D1N4148 D(Is=2.52n Rs=.568 N=1.752 Cjo=4p M=.4 tt=20n Iave=200m Vpk=75 mfg=OnSemi type=silicon)
.MODEL Q2N3904 NPN(IS=6.734f BF=416.4 VAF=74.03 Ptf=30 Vceo=40 Icrating=200m)
.model J1 NJF(Vto=-1.372 Beta=1.125m Lambda=+2.3m Betatce=-.5)
.param rload=2k
.subckt DIVIDER in out PARAMS: ratio=0.5 rtot={rload}
R1 in out {rtot*(1-ratio)}
R2 out 0 {rtot*ratio}
.ends DIVIDER
.subckt pair c b e
Q1 c b m Q2N3904
Q2 c m e Q2N3904 2 ; area 2
X1 c m half
.ends
.subckt half a b
X2 a b divider ratio=0.25
.ends
";

    #[test]
    fn reads_models_and_drops_metadata() {
        let lib = import(LIB);
        let d = lib.models.iter().find(|m| m.name == "d1n4148").unwrap();
        assert_eq!(d.kind, ModelKind::D);
        assert_eq!(d.params["IS"], 2.52e-9);
        assert_eq!(d.params["TT"], 20e-9);
        assert!(!d.params.contains_key("IAVE"));
        let q = lib.models.iter().find(|m| m.name == "q2n3904").unwrap();
        assert!(!q.params.contains_key("PTF"));
        let j = lib.models.iter().find(|m| m.name == "j1").unwrap();
        assert_eq!((j.params["VTO"], j.params["LAMBDA"]), (-1.372, 2.3e-3));
        let w = lib.warnings.join("\n");
        assert!(w.contains("ignored IAVE, VPK, MFG, TYPE"), "{w}");
        assert!(w.contains("ignored PTF, VCEO, ICRATING"), "{w}");
    }

    #[test]
    fn instantiates_subcircuits_with_parameters() {
        let lib = import(LIB);
        let div = lib
            .subcircuits
            .iter()
            .find(|s| s.name == "divider")
            .unwrap();
        assert_eq!(div.ports, ["in", "out"]);
        let ohms = |e: &ElementSpec| match e {
            ElementSpec::Resistor { ohms, .. } => *ohms,
            _ => panic!("{e:?}"),
        };
        assert_eq!(ohms(&div.elements[0]), 1e3);
        // Nested instance with ratio=0.25 inside `half`, inside `pair`.
        let pair = lib.subcircuits.iter().find(|s| s.name == "pair").unwrap();
        let ElementSpec::Bjt { model, .. } = &pair.elements[1] else {
            panic!()
        };
        assert!(
            (model["IS"] - 2.0 * 6.734e-15).abs() < 1e-27,
            "area scales IS"
        );
        let ElementSpec::Subcircuit { def: half, .. } = &pair.elements[2] else {
            panic!()
        };
        let ElementSpec::Subcircuit { def: inner, .. } = &half.elements[0] else {
            panic!()
        };
        assert_eq!(ohms(&inner.elements[0]), 1.5e3);
        assert_eq!(ohms(&inner.elements[1]), 0.5e3);
    }

    #[test]
    fn reads_sources_and_behavioural_lines() {
        let lib = import(
            "title\n.param f=1k\nV1 in 0 DC 0 AC 1 SIN(0 1 {f})\nI1 0 x PULSE(0 1m 0 1n 1n 5u 10u)\n\
             B1 y 0 V = {2*V(in)*f}\nE1 z 0 VALUE={V(in)+1}\nG1 0 w in 0 1m\nK1 L1 L2 L3 0.9\nS1 a b c d sw\n.end\nR9 a b 1",
        );
        let e = &lib.elements;
        assert!(
            matches!(&e[0], ElementSpec::VoltageSource { volts: Source::Wave(Waveform::Sine { freq, .. }), .. } if *freq == 1e3)
        );
        assert!(
            matches!(&e[1], ElementSpec::CurrentSource { amps: Source::Wave(Waveform::Pulse { width, .. }), .. } if *width == 5e-6)
        );
        assert!(
            matches!(&e[2], ElementSpec::BehavioralVoltage { expr, .. } if expr == "2*V(in)*(1e3)")
        );
        assert!(matches!(&e[3], ElementSpec::BehavioralVoltage { expr, .. } if expr == "V(in)+1"));
        assert!(matches!(&e[4], ElementSpec::Vccs { gain, .. } if *gain == 1e-3));
        assert_eq!(
            e.iter()
                .filter(|x| matches!(x, ElementSpec::MutualInductance { .. }))
                .count(),
            3
        );
        assert_eq!(e.len(), 8, "S1 left out, nothing after .end");
        assert!(lib
            .warnings
            .iter()
            .any(|w| w.contains("switches are not supported")));
    }

    #[test]
    fn reports_problems_with_line_numbers() {
        let lib = import(".subckt bad a b\nE1 a b POLY(1) c d 0 1\n.ends\nX1 a b nothing\n");
        assert!(lib.subcircuits.is_empty());
        let w = lib.warnings.join("\n");
        assert!(
            w.contains("subcircuit 'bad' left out: line 2: e1: POLY"),
            "{w}"
        );
        assert!(
            w.contains("line 4: x1: unknown subcircuit 'nothing'"),
            "{w}"
        );
        let lib = import(".subckt loop a\nX1 a loop\n.ends\n");
        assert!(lib.warnings[0].contains("recursive"), "{:?}", lib.warnings);
    }

    #[test]
    fn malformed_lines_are_reported_not_fatal() {
        let lib = import("* title\nK1\nK2 L1\nK=1\n,\n( )\nR1 a 0 1k\n");
        assert_eq!(lib.elements.len(), 1, "only R1");
        let w = lib.warnings.join("\n");
        for no in [2, 3, 4] {
            assert!(
                w.contains(&format!("line {no}: ")) && w.contains("needs two inductors"),
                "{w}"
            );
        }
        // Lines with no tokens are skipped like blank ones.
        assert_eq!(lib.warnings.len(), 3, "{w}");
    }
}
