//! Expressions for behavioural sources, in SPICE (ngspice B-source) syntax.
//!
//! ```text
//! 0.5 * V(in) ^ 2 + 1m * I(V1) * sin(2 * pi * 1k * time)
//! V(a, b) > 0 ? V(a, b) : 0
//! ```
//!
//! - Numbers take SPICE scale suffixes (`1k`, `4.7u`, `2meg`).
//! - `V(n)`, `V(n1, n2)` read node voltages, `I(id)` the current through an
//!   element with a branch (voltage source, inductor, E/H/B-voltage source),
//!   flowing into its first terminal. `time` is the simulation time (0 in DC),
//!   `pi` is π.
//! - Operators, loosest first: `?:`, `||`, `&&`, comparisons, `+ -`, `* /`,
//!   unary `- + !`, `^` (or `**`, right-associative). Comparisons and logic
//!   give 1 or 0.
//! - Functions: `abs sqrt exp ln log log10 sin cos tan asin acos atan sinh
//!   cosh tanh asinh acosh atanh floor ceil sgn u uramp min max pow pwr limit`
//!   (`log` is the natural logarithm, as in ngspice; `u` is the unit step).
//!
//! Evaluation is forward-mode automatic differentiation: besides the value
//! it returns the exact partial derivative with respect to every probe, which
//! the Newton iteration needs.

use std::f64::consts::{LN_10, PI};

/// Something an expression reads from the circuit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Probe {
    /// `V(pos)` or `V(pos, neg)`.
    Voltage(String, Option<String>),
    /// `I(element id)`.
    Current(String),
}

/// Reusable working memory for [`Expr::eval_in`].
#[derive(Debug, Clone, Default)]
pub struct Scratch {
    stack: Vec<f64>,
}

/// A parsed expression.
#[derive(Debug, Clone, PartialEq)]
pub struct Expr {
    root: Node,
    probes: Vec<Probe>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Bin {
    Add,
    Sub,
    Mul,
    Div,
    Pow,
    Lt,
    Gt,
    Le,
    Ge,
    Eq,
    Ne,
    And,
    Or,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Func {
    Abs,
    Sqrt,
    Exp,
    Ln,
    Log10,
    Sin,
    Cos,
    Tan,
    Asin,
    Acos,
    Atan,
    Sinh,
    Cosh,
    Tanh,
    Asinh,
    Acosh,
    Atanh,
    Floor,
    Ceil,
    Sgn,
    Step,
    Ramp,
    Min,
    Max,
    Pow,
    Pwr,
    Limit,
}

impl Func {
    fn lookup(name: &str) -> Option<(Self, usize)> {
        use Func::*;
        Some(match name {
            "abs" => (Abs, 1),
            "sqrt" => (Sqrt, 1),
            "exp" => (Exp, 1),
            "ln" | "log" => (Ln, 1),
            "log10" => (Log10, 1),
            "sin" => (Sin, 1),
            "cos" => (Cos, 1),
            "tan" => (Tan, 1),
            "asin" => (Asin, 1),
            "acos" => (Acos, 1),
            "atan" => (Atan, 1),
            "sinh" => (Sinh, 1),
            "cosh" => (Cosh, 1),
            "tanh" => (Tanh, 1),
            "asinh" => (Asinh, 1),
            "acosh" => (Acosh, 1),
            "atanh" => (Atanh, 1),
            "floor" => (Floor, 1),
            "ceil" => (Ceil, 1),
            "sgn" => (Sgn, 1),
            "u" => (Step, 1),
            "uramp" => (Ramp, 1),
            "min" => (Min, 2),
            "max" => (Max, 2),
            "pow" => (Pow, 2),
            "pwr" => (Pwr, 2),
            "limit" => (Limit, 3),
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Node {
    Num(f64),
    Time,
    Probe(usize),
    Neg(Box<Node>),
    Not(Box<Node>),
    Bin(Bin, Box<Node>, Box<Node>),
    Call(Func, Vec<Node>),
    Cond(Box<Node>, Box<Node>, Box<Node>),
}

impl Node {
    fn uses_time(&self) -> bool {
        match self {
            Node::Time => true,
            Node::Num(_) | Node::Probe(_) => false,
            Node::Neg(a) | Node::Not(a) => a.uses_time(),
            Node::Bin(_, a, b) => a.uses_time() || b.uses_time(),
            Node::Call(_, args) => args.iter().any(Node::uses_time),
            Node::Cond(c, a, b) => c.uses_time() || a.uses_time() || b.uses_time(),
        }
    }
}

/// Parse a SPICE number with an optional scale suffix (`4.7k`, `10meg`,
/// `1e-3`, `2.2uF`); letters after the suffix are ignored, as in SPICE.
pub fn spice_number(s: &str) -> Option<f64> {
    let s = s.trim();
    let end = number_end(s.as_bytes(), 0)?;
    let (digits, rest) = s.split_at(end);
    if !rest.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let suffix = rest.to_ascii_lowercase();
    if suffix.starts_with("mil") {
        return Some(digits.parse::<f64>().ok()? * 25.4e-6);
    }
    // Apply the scale as a decimal exponent so `4.7k` is exactly 4700.
    let (mantissa, exp) = match digits.find(['e', 'E']) {
        Some(k) => (&digits[..k], digits[k + 1..].parse::<i32>().ok()?),
        None => (digits, 0),
    };
    format!("{mantissa}e{}", exp + scale_exponent(&suffix))
        .parse()
        .ok()
}

/// End of the numeric part (digits, point, exponent) starting at `i`.
fn number_end(b: &[u8], mut i: usize) -> Option<usize> {
    let start = i;
    while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.') {
        i += 1;
    }
    if i == start || (i == start + 1 && b[start] == b'.') {
        return None;
    }
    // Exponent only if digits follow (so `1meg` keeps its suffix).
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        let mut j = i + 1;
        if j < b.len() && (b[j] == b'+' || b[j] == b'-') {
            j += 1;
        }
        if j < b.len() && b[j].is_ascii_digit() {
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            i = j;
        }
    }
    Some(i)
}

/// Decimal exponent of a SPICE scale suffix (lower case; unknown = 0).
fn scale_exponent(suffix: &str) -> i32 {
    if suffix.starts_with("meg") {
        return 6;
    }
    match suffix.chars().next() {
        Some('t') => 12,
        Some('g') => 9,
        Some('k') => 3,
        Some('m') => -3,
        Some('u') => -6,
        Some('n') => -9,
        Some('p') => -12,
        Some('f') => -15,
        _ => 0,
    }
}

impl Expr {
    /// Parse `src`.
    pub fn parse(src: &str) -> Result<Self, String> {
        Self::parse_with(src, None)
    }

    fn parse_with(src: &str, params: Option<Lookup<'_>>) -> Result<Self, String> {
        let mut p = Parser {
            bytes: src.as_bytes(),
            src,
            position: 0,
            probes: Vec::new(),
            params,
        };
        let root = p.ternary()?;
        p.skip_ws();
        if p.position < p.bytes.len() {
            return Err(p.error("unexpected text"));
        }
        Ok(Self {
            root,
            probes: p.probes,
        })
    }

    /// Distinct probes in order of first use; `eval`'s `values` and
    /// `grad` follow this order.
    pub fn probes(&self) -> &[Probe] {
        &self.probes
    }

    /// Value at the given probe values and time; writes the partial
    /// derivative with respect to each probe into `grad`.
    pub fn eval(&self, values: &[f64], time: f64, grad: &mut [f64]) -> f64 {
        self.eval_in(&mut Scratch::default(), values, time, grad)
    }

    /// [`Expr::eval`] with working memory kept in `scratch`, so repeated
    /// evaluation does not allocate.
    pub fn eval_in(
        &self,
        scratch: &mut Scratch,
        values: &[f64],
        time: f64,
        grad: &mut [f64],
    ) -> f64 {
        let stack = &mut scratch.stack;
        stack.clear();
        let v = Env {
            values,
            time,
            stack,
        }
        .eval(&self.root);
        for (g, x) in grad.iter_mut().zip(stack.iter()) {
            *g = *x;
        }
        v
    }
}

/// Value of a constant expression whose names are looked up in `params`
/// (names arrive in lower case). Probes and `time` are not allowed.
pub fn evaluate(src: &str, params: &dyn Fn(&str) -> Option<f64>) -> Result<f64, String> {
    let e = Expr::parse_with(src, Some(params))?;
    if !e.probes.is_empty() || e.root.uses_time() {
        return Err(format!("\"{src}\" must be a constant"));
    }
    Ok(e.eval(&[], 0.0, &mut []))
}

/// Replace every name in `src` that `params` knows (and that is not a
/// function call or a probe argument) with its value in parentheses, so the
/// expression no longer depends on `.param` definitions.
pub fn substitute(src: &str, params: &dyn Fn(&str) -> Option<f64>) -> String {
    let b = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < b.len() {
        let starts_word = (b[i].is_ascii_alphabetic() || b[i] == b'_')
            && (i == 0
                || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_' || b[i - 1] == b'.'));
        if !starts_word {
            out.push(b[i] as char);
            i += 1;
            continue;
        }
        let start = i;
        while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_') {
            i += 1;
        }
        let word = &src[start..i];
        let rest = src[i..].trim_start();
        let lower = word.to_ascii_lowercase();
        if rest.starts_with('(') && (lower == "v" || lower == "i") {
            // Keep probe arguments verbatim.
            let close = src[i..].find(')').map_or(src.len(), |k| i + k + 1);
            out.push_str(&src[start..close]);
            i = close;
        } else if rest.starts_with('(') {
            out.push_str(word);
        } else if let Some(v) = params(&lower) {
            out.push_str(&format!("({v:e})"));
        } else {
            out.push_str(word);
        }
    }
    out
}

/// Rewrite the arguments of every `V(...)` and `I(...)` in `src` (node
/// names and element ids) with `node` and `element`; the rest is kept as
/// written. Used to export an expression to SPICE.
pub fn rename_probes(
    src: &str,
    node: impl Fn(&str) -> String,
    element: impl Fn(&str) -> String,
) -> String {
    let b = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < b.len() {
        let ident = b[i].is_ascii_alphabetic() || b[i] == b'_';
        let start_of_word = i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_');
        if ident && start_of_word {
            let start = i;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_') {
                i += 1;
            }
            let word = &src[start..i];
            out.push_str(word);
            let mut j = i;
            while j < b.len() && b[j].is_ascii_whitespace() {
                j += 1;
            }
            let is_v = word.eq_ignore_ascii_case("v");
            if (is_v || word.eq_ignore_ascii_case("i")) && b.get(j) == Some(&b'(') {
                let Some(close) = src[j..].find(')').map(|k| j + k) else {
                    continue;
                };
                let args: Vec<String> = src[j + 1..close]
                    .split(',')
                    .map(|a| {
                        if is_v {
                            node(a.trim())
                        } else {
                            element(a.trim())
                        }
                    })
                    .collect();
                out.push('(');
                out.push_str(&args.join(", "));
                out.push(')');
                i = close + 1;
            }
            continue;
        }
        out.push(b[i] as char);
        i += 1;
    }
    out
}

/// Value of a named constant (lower-case name), if defined.
type Lookup<'a> = &'a dyn Fn(&str) -> Option<f64>;

struct Parser<'a> {
    bytes: &'a [u8],
    src: &'a str,
    position: usize,
    probes: Vec<Probe>,
    /// Named constants (`.param`), if any.
    params: Option<Lookup<'a>>,
}

impl Parser<'_> {
    fn error(&self, what: &str) -> String {
        format!(
            "{what} at position {} in \"{}\"",
            self.position + 1,
            self.src
        )
    }

    fn skip_ws(&mut self) {
        while self.position < self.bytes.len() && self.bytes[self.position].is_ascii_whitespace() {
            self.position += 1;
        }
    }

    /// Consume `tok` (after whitespace) if it comes next.
    fn eat(&mut self, tok: &str) -> bool {
        self.skip_ws();
        if self.bytes[self.position..].starts_with(tok.as_bytes()) {
            self.position += tok.len();
            true
        } else {
            false
        }
    }

    fn expect(&mut self, tok: &str) -> Result<(), String> {
        if self.eat(tok) {
            Ok(())
        } else {
            Err(self.error(&format!("expected '{tok}'")))
        }
    }

    fn ternary(&mut self) -> Result<Node, String> {
        let c = self.binary(0)?;
        if !self.eat("?") {
            return Ok(c);
        }
        let a = self.ternary()?;
        self.expect(":")?;
        let b = self.ternary()?;
        Ok(Node::Cond(Box::new(c), Box::new(a), Box::new(b)))
    }

    /// Binary operators by precedence level (0 = loosest), left-associative.
    fn binary(&mut self, level: usize) -> Result<Node, String> {
        const LEVELS: [&[(&str, Bin)]; 5] = [
            &[("||", Bin::Or)],
            &[("&&", Bin::And)],
            &[
                ("<=", Bin::Le),
                (">=", Bin::Ge),
                ("==", Bin::Eq),
                ("!=", Bin::Ne),
                ("<", Bin::Lt),
                (">", Bin::Gt),
            ],
            &[("+", Bin::Add), ("-", Bin::Sub)],
            &[("*", Bin::Mul), ("/", Bin::Div)],
        ];
        let Some(ops) = LEVELS.get(level) else {
            return self.unary();
        };
        let mut lhs = self.binary(level + 1)?;
        'outer: loop {
            self.skip_ws();
            for &(tok, op) in *ops {
                // `*` must not swallow the `**` power operator.
                if tok == "*" && self.bytes[self.position..].starts_with(b"**") {
                    break 'outer;
                }
                if self.eat(tok) {
                    let rhs = self.binary(level + 1)?;
                    lhs = Node::Bin(op, Box::new(lhs), Box::new(rhs));
                    continue 'outer;
                }
            }
            break;
        }
        Ok(lhs)
    }

    fn unary(&mut self) -> Result<Node, String> {
        if self.eat("-") {
            return Ok(Node::Neg(Box::new(self.unary()?)));
        }
        if self.eat("+") {
            return self.unary();
        }
        // `!` but not `!=` (which cannot start an operand anyway).
        if self.eat("!") {
            return Ok(Node::Not(Box::new(self.unary()?)));
        }
        self.power()
    }

    fn power(&mut self) -> Result<Node, String> {
        let base = self.primary()?;
        if self.eat("^") || self.eat("**") {
            let exp = self.unary()?;
            return Ok(Node::Bin(Bin::Pow, Box::new(base), Box::new(exp)));
        }
        Ok(base)
    }

    fn primary(&mut self) -> Result<Node, String> {
        self.skip_ws();
        let Some(&c) = self.bytes.get(self.position) else {
            return Err(self.error("expression ends early"));
        };
        if c == b'(' {
            self.position += 1;
            let e = self.ternary()?;
            self.expect(")")?;
            return Ok(e);
        }
        if c.is_ascii_digit() || c == b'.' {
            let end =
                number_end(self.bytes, self.position).ok_or_else(|| self.error("bad number"))?;
            let mut stop = end;
            while stop < self.bytes.len() && self.bytes[stop].is_ascii_alphabetic() {
                stop += 1;
            }
            let v = spice_number(&self.src[self.position..stop])
                .ok_or_else(|| self.error("bad number"))?;
            self.position = stop;
            return Ok(Node::Num(v));
        }
        if c.is_ascii_alphabetic() || c == b'_' {
            let start = self.position;
            while self.position < self.bytes.len()
                && (self.bytes[self.position].is_ascii_alphanumeric()
                    || self.bytes[self.position] == b'_')
            {
                self.position += 1;
            }
            let name = self.src[start..self.position].to_ascii_lowercase();
            return self.named(&name, start);
        }
        Err(self.error("unexpected character"))
    }

    fn named(&mut self, name: &str, start: usize) -> Result<Node, String> {
        let call = self.eat("(");
        match (name, call) {
            ("time", false) => Ok(Node::Time),
            ("pi", false) => Ok(Node::Num(PI)),
            ("v", true) => {
                let a = self.raw_arg()?;
                let b = if self.eat(",") {
                    Some(self.raw_arg()?)
                } else {
                    None
                };
                self.expect(")")?;
                Ok(self.probe(Probe::Voltage(a, b)))
            }
            ("i", true) => {
                let id = self.raw_arg()?;
                self.expect(")")?;
                Ok(self.probe(Probe::Current(id)))
            }
            (_, true) => {
                let (f, arity) = Func::lookup(name).ok_or_else(|| {
                    self.position = start;
                    self.error(&format!("unknown function '{name}'"))
                })?;
                let mut args = vec![self.ternary()?];
                while self.eat(",") {
                    args.push(self.ternary()?);
                }
                self.expect(")")?;
                if args.len() != arity {
                    return Err(self.error(&format!("{name}() takes {arity} argument(s)")));
                }
                Ok(Node::Call(f, args))
            }
            (_, false) => {
                if let Some(v) = self.params.and_then(|lookup| lookup(name)) {
                    return Ok(Node::Num(v));
                }
                self.position = start;
                Err(self.error(&format!("unknown name '{name}'")))
            }
        }
    }

    /// A node name or element id inside `V(...)` / `I(...)`.
    fn raw_arg(&mut self) -> Result<String, String> {
        self.skip_ws();
        let start = self.position;
        while self.position < self.bytes.len() && !matches!(self.bytes[self.position], b',' | b')')
        {
            self.position += 1;
        }
        let arg = self.src[start..self.position].trim();
        if arg.is_empty() {
            return Err(self.error("expected a name"));
        }
        Ok(arg.to_owned())
    }

    fn probe(&mut self, p: Probe) -> Node {
        let k = self.probes.iter().position(|q| *q == p).unwrap_or_else(|| {
            self.probes.push(p);
            self.probes.len() - 1
        });
        Node::Probe(k)
    }
}

/// Evaluation state. The gradients of pending operands live on one stack,
/// `n` (number of probes) entries each, so evaluation allocates nothing once
/// the stack has grown to the expression's depth. Each `eval` pushes exactly
/// one gradient and returns the matching value.
struct Env<'a> {
    values: &'a [f64],
    time: f64,
    stack: &'a mut Vec<f64>,
}

impl Env<'_> {
    fn n(&self) -> usize {
        self.values.len()
    }

    /// Push the (zero) gradient of a constant.
    fn push_zero(&mut self) {
        let len = self.stack.len() + self.n();
        self.stack.resize(len, 0.0);
    }

    /// Gradient of the top operand.
    fn top(&mut self) -> &mut [f64] {
        let start = self.stack.len() - self.n();
        &mut self.stack[start..]
    }

    /// Drop the top operand.
    fn pop(&mut self) {
        let len = self.stack.len() - self.n();
        self.stack.truncate(len);
    }

    /// Replace the top `m` operands by the constant `v`.
    fn constant(&mut self, m: usize, v: f64) -> f64 {
        let len = self.stack.len() - (m - 1) * self.n();
        self.stack.truncate(len);
        self.top().fill(0.0);
        v
    }

    /// `f(a)` for the top operand `a`, given `f` and `f'` at its value.
    fn chain(&mut self, v: f64, slope: f64) -> f64 {
        self.top().iter_mut().for_each(|x| *x *= slope);
        v
    }

    /// Replace the top two operands `a`, `b` by one with gradient
    /// `ca·a + cb·b` and value `v`.
    fn combine(&mut self, ca: f64, cb: f64, v: f64) -> f64 {
        let n = self.n();
        let len = self.stack.len();
        let (a, b) = self.stack[len - 2 * n..].split_at_mut(n);
        for (x, y) in a.iter_mut().zip(&*b) {
            *x = ca * *x + cb * y;
        }
        self.stack.truncate(len - n);
        v
    }

    /// Replace the top `m` operands by the `k`-th of them (0 = deepest).
    fn keep(&mut self, k: usize, m: usize, v: f64) -> f64 {
        let n = self.n();
        let base = self.stack.len() - m * n;
        self.stack
            .copy_within(base + k * n..base + (k + 1) * n, base);
        self.stack.truncate(base + n);
        v
    }

    fn eval(&mut self, node: &Node) -> f64 {
        match node {
            Node::Num(v) => {
                self.push_zero();
                *v
            }
            Node::Time => {
                self.push_zero();
                self.time
            }
            Node::Probe(k) => {
                self.push_zero();
                self.top()[*k] = 1.0;
                self.values[*k]
            }
            Node::Neg(a) => {
                let x = self.eval(a);
                self.chain(-x, -1.0)
            }
            Node::Not(a) => {
                let x = self.eval(a);
                self.constant(1, flag(x == 0.0))
            }
            Node::Cond(c, a, b) => {
                let c = self.eval(c);
                self.pop();
                if c != 0.0 {
                    self.eval(a)
                } else {
                    self.eval(b)
                }
            }
            Node::Bin(op, a, b) => {
                let (x, y) = (self.eval(a), self.eval(b));
                match op {
                    Bin::Add => self.combine(1.0, 1.0, x + y),
                    Bin::Sub => self.combine(1.0, -1.0, x - y),
                    Bin::Mul => self.combine(y, x, x * y),
                    Bin::Div => self.combine(1.0 / y, -x / (y * y), x / y),
                    Bin::Pow => self.pow(x, y),
                    Bin::Lt => self.constant(2, flag(x < y)),
                    Bin::Gt => self.constant(2, flag(x > y)),
                    Bin::Le => self.constant(2, flag(x <= y)),
                    Bin::Ge => self.constant(2, flag(x >= y)),
                    Bin::Eq => self.constant(2, flag(x == y)),
                    Bin::Ne => self.constant(2, flag(x != y)),
                    Bin::And => self.constant(2, flag(x != 0.0 && y != 0.0)),
                    Bin::Or => self.constant(2, flag(x != 0.0 || y != 0.0)),
                }
            }
            Node::Call(f, args) => {
                // At most three arguments (checked at parse time).
                let mut v = [0.0; 3];
                for (v, a) in v.iter_mut().zip(args) {
                    *v = self.eval(a);
                }
                let [x, y, z] = v;
                match f {
                    Func::Abs => self.chain(x.abs(), if x < 0.0 { -1.0 } else { 1.0 }),
                    Func::Sqrt => {
                        let r = x.sqrt();
                        self.chain(r, if r > 0.0 { 0.5 / r } else { 0.0 })
                    }
                    Func::Exp => {
                        let e = x.exp();
                        self.chain(e, e)
                    }
                    Func::Ln => self.chain(x.ln(), 1.0 / x),
                    Func::Log10 => self.chain(x.log10(), 1.0 / (x * LN_10)),
                    Func::Sin => self.chain(x.sin(), x.cos()),
                    Func::Cos => self.chain(x.cos(), -x.sin()),
                    Func::Tan => {
                        let c = x.cos();
                        self.chain(x.tan(), 1.0 / (c * c))
                    }
                    Func::Asin => self.chain(x.asin(), 1.0 / (1.0 - x * x).sqrt()),
                    Func::Acos => self.chain(x.acos(), -1.0 / (1.0 - x * x).sqrt()),
                    Func::Atan => self.chain(x.atan(), 1.0 / (1.0 + x * x)),
                    Func::Sinh => self.chain(x.sinh(), x.cosh()),
                    Func::Cosh => self.chain(x.cosh(), x.sinh()),
                    Func::Tanh => {
                        let t = x.tanh();
                        self.chain(t, 1.0 - t * t)
                    }
                    Func::Asinh => self.chain(x.asinh(), 1.0 / (x * x + 1.0).sqrt()),
                    Func::Acosh => self.chain(x.acosh(), 1.0 / (x * x - 1.0).sqrt()),
                    Func::Atanh => self.chain(x.atanh(), 1.0 / (1.0 - x * x)),
                    Func::Floor => self.constant(1, x.floor()),
                    Func::Ceil => self.constant(1, x.ceil()),
                    Func::Sgn => self.constant(
                        1,
                        if x > 0.0 {
                            1.0
                        } else if x < 0.0 {
                            -1.0
                        } else {
                            0.0
                        },
                    ),
                    Func::Step => self.constant(1, flag(x > 0.0)),
                    Func::Ramp => {
                        if x > 0.0 {
                            x
                        } else {
                            self.constant(1, 0.0)
                        }
                    }
                    Func::Min | Func::Max => {
                        if (y > x) == (*f == Func::Min) {
                            self.keep(0, 2, x)
                        } else {
                            self.keep(1, 2, y)
                        }
                    }
                    Func::Pow => self.pow(x, y),
                    Func::Pwr => {
                        // sign(x)·|x|^y
                        let s = if x < 0.0 { -1.0 } else { 1.0 };
                        let m = x.abs();
                        let v = s * m.powf(y);
                        let dx = if m > 0.0 { y * m.powf(y - 1.0) } else { 0.0 };
                        let dy = if m > 0.0 { v * m.ln() } else { 0.0 };
                        self.combine(dx, dy, v)
                    }
                    Func::Limit => {
                        if x < y {
                            self.keep(1, 3, y)
                        } else if x > z {
                            self.keep(2, 3, z)
                        } else {
                            self.keep(0, 3, x)
                        }
                    }
                }
            }
        }
    }

    /// `x^y` for the top two operands (the `ln x` term only where it is
    /// defined).
    fn pow(&mut self, x: f64, y: f64) -> f64 {
        let v = x.powf(y);
        let dx = if x != 0.0 || y >= 1.0 {
            y * x.powf(y - 1.0)
        } else {
            0.0
        };
        let dy = if x > 0.0 { v * x.ln() } else { 0.0 };
        self.combine(dx, dy, v)
    }
}

/// 1 for true, 0 for false.
fn flag(b: bool) -> f64 {
    if b {
        1.0
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value(src: &str) -> f64 {
        Expr::parse(src).unwrap().eval(&[], 0.5, &mut [])
    }

    #[test]
    fn numbers_take_spice_suffixes() {
        assert_eq!(spice_number("4.7k"), Some(4700.0));
        assert_eq!(spice_number("10Meg"), Some(1e7));
        assert_eq!(spice_number("2.2uF"), Some(2.2e-6));
        assert_eq!(spice_number("1e-3"), Some(1e-3));
        assert_eq!(spice_number("3m"), Some(3e-3));
        assert_eq!(spice_number("k"), None);
        assert_eq!(spice_number("4.7k"), Some(4700.0));
        assert_eq!(spice_number("5u"), Some(5e-6));
        assert_eq!(spice_number("1.5e3k"), Some(1.5e6));
        assert_eq!(spice_number(".5"), Some(0.5));
        assert_eq!(value("1k + 2.5"), 1002.5);
    }

    #[test]
    fn operators_follow_precedence() {
        assert_eq!(value("1 + 2 * 3"), 7.0);
        assert_eq!(value("-2^2"), -4.0);
        assert_eq!(value("2^3^2"), 512.0);
        assert_eq!(value("2**3"), 8.0);
        assert_eq!(value("10 - 4 - 3"), 3.0);
        assert_eq!(value("8 / 4 / 2"), 1.0);
        assert_eq!(value("1 < 2 && 3 >= 3"), 1.0);
        assert_eq!(value("!(1 == 1) || 0"), 0.0);
        assert_eq!(value("2 > 1 ? 5 : 6"), 5.0);
        assert_eq!(value("time * 4"), 2.0);
        assert_eq!(
            value("max(1, min(4, 3)) + limit(7, 0, 5) + u(-1) + uramp(2)"),
            10.0
        );
        assert!((value("sin(pi / 2) + ln(exp(2)) + log10(100)") - 5.0).abs() < 1e-12);
    }

    #[test]
    fn gradient_matches_finite_differences() {
        let e = Expr::parse(
            "V(a) * tanh(V(a, b) / 2) + 1m * I(V1)^2 / (1 + V(b)^2) + pwr(V(a) - 3, 1.5)",
        )
        .unwrap();
        assert_eq!(e.probes().len(), 4);
        let x = [1.3, 0.4, 2e-3, -0.7];
        let mut g = [0.0; 4];
        e.eval(&x, 0.0, &mut g);
        for k in 0..4 {
            let h = 1e-6 * x[k].abs().max(1e-3);
            let (mut lo, mut hi) = (x, x);
            lo[k] -= h;
            hi[k] += h;
            let fd =
                (e.eval(&hi, 0.0, &mut [0.0; 4]) - e.eval(&lo, 0.0, &mut [0.0; 4])) / (2.0 * h);
            assert!(
                (fd - g[k]).abs() < 1e-6 * fd.abs().max(1.0),
                "probe {k}: {fd} vs {}",
                g[k]
            );
        }
    }

    #[test]
    fn renames_probe_arguments_only() {
        let out = rename_probes(
            "v(a-1, 0) + I( V1 )*vin + iv(2)",
            |n| n.replace('-', "_"),
            |e| format!("V{e}"),
        );
        assert_eq!(out, "v(a_1, 0) + I(VV1)*vin + iv(2)");
    }

    #[test]
    fn evaluates_and_substitutes_parameters() {
        let params = |n: &str| match n {
            "rb" => Some(10e3),
            "gain" => Some(-5.0),
            _ => None,
        };
        assert_eq!(
            evaluate("{rb*10}".trim_matches(['{', '}']), &params),
            Ok(100e3)
        );
        assert_eq!(evaluate("rb / abs(gain)", &params), Ok(2e3));
        assert!(evaluate("V(a) * 2", &params)
            .unwrap_err()
            .contains("constant"));
        assert!(evaluate("time", &params).unwrap_err().contains("constant"));
        let s = substitute("gain*V(rb) + max(rb, 1) + I(gain)", &params);
        assert_eq!(s, "(-5e0)*V(rb) + max((1e4), 1) + I(gain)");
    }

    #[test]
    fn reports_errors_with_position() {
        assert!(Expr::parse("1 +").unwrap_err().contains("ends early"));
        assert!(Expr::parse("foo(1)")
            .unwrap_err()
            .contains("unknown function 'foo'"));
        assert!(Expr::parse("x + 1")
            .unwrap_err()
            .contains("unknown name 'x'"));
        assert!(Expr::parse("max(1)").unwrap_err().contains("takes 2"));
        assert!(Expr::parse("(1 + 2").unwrap_err().contains("expected ')'"));
        assert!(Expr::parse("V()").unwrap_err().contains("expected a name"));
    }
}
