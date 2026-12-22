//! Behavioural source (SPICE B): a voltage or current given by an
//! expression of node voltages, branch currents and time.

use std::cell::RefCell;

use crate::device::{Ctx, Device, Node, Resolver, Slots, Stamper};
use crate::expr::{Expr, Probe, Scratch};

use super::controlled::Output;

/// Bound for an infinite expression value (a NaN value becomes 0).
const CLAMP: f64 = 1e12;

/// A resolved probe.
#[derive(Debug, Clone, Copy)]
enum Input {
    Voltage(Node, Node),
    Branch(usize),
}

/// Behavioural source between `pos` and `neg`.
#[derive(Debug, Clone)]
pub struct Behavioral {
    /// Element id.
    pub id: String,
    /// Positive terminal.
    pub pos: Node,
    /// Negative terminal.
    pub neg: Node,
    /// Voltage `V(pos) - V(neg) = f`, or current `f` from `pos` through the
    /// source to `neg`.
    pub output: Output,
    expr: Expr,
    inputs: Vec<Input>,
    /// Buffers reused by every `stamp` (which takes `&self`), so stamping
    /// does not allocate.
    buffers: RefCell<Buffers>,
}

/// Working memory of one stamp.
#[derive(Debug, Clone, Default)]
struct Buffers {
    /// Probe values at the current iterate.
    values: Vec<f64>,
    /// Partial derivatives with respect to the probes.
    grad: Vec<f64>,
    scratch: Scratch,
}

impl Behavioral {
    /// A source whose value is `expr`.
    pub fn new(id: String, pos: Node, neg: Node, output: Output, expr: Expr) -> Self {
        Self {
            id,
            pos,
            neg,
            output,
            expr,
            inputs: Vec::new(),
            buffers: RefCell::default(),
        }
    }
}

impl Device for Behavioral {
    fn id(&self) -> &str {
        &self.id
    }

    fn terminals(&self) -> Vec<Node> {
        vec![self.pos, self.neg]
    }

    fn branch_count(&self) -> usize {
        usize::from(self.output == Output::Voltage)
    }

    fn is_nonlinear(&self) -> bool {
        true
    }

    fn resolve(&mut self, r: &Resolver<'_>) -> Result<(), String> {
        self.inputs = self
            .expr
            .probes()
            .iter()
            .map(|p| match p {
                Probe::Voltage(a, b) => {
                    let neg = b.as_deref().map_or(Ok(Node::GROUND), |b| r.node(b))?;
                    Ok(Input::Voltage(r.node(a)?, neg))
                }
                Probe::Current(id) => Ok(Input::Branch(r.branch(id)?)),
            })
            .collect::<Result<_, String>>()?;
        Ok(())
    }

    fn stamp(&self, stamper: &mut Stamper<'_>, ctx: &mut Ctx<'_>, at: Slots) {
        let mut buffers = self.buffers.borrow_mut();
        let Buffers {
            values,
            grad,
            scratch,
        } = &mut *buffers;
        values.clear();
        values.extend(self.inputs.iter().map(|i| match *i {
            Input::Voltage(p, n) => ctx.voltage_at(p) - ctx.voltage_at(n),
            Input::Branch(b) => ctx.iterate[stamper.branch(b)],
        }));
        grad.clear();
        grad.resize(values.len(), 0.0);
        let mut f = self.expr.eval_in(scratch, values, ctx.time, grad);
        // `1/V(b)` or `ln(V(a))` is inf/NaN at some iterates (Newton starts at
        // all zeros). Keep the matrix finite and mark the iteration as not
        // converged so Newton moves on to a point where the expression is defined.
        if !f.is_finite() || grad.iter().any(|g| !g.is_finite()) {
            ctx.limited = true;
            f = if f.is_nan() {
                0.0
            } else {
                f.clamp(-CLAMP, CLAMP)
            };
            grad.iter_mut()
                .filter(|g| !g.is_finite())
                .for_each(|g| *g = 0.0);
        }
        // Linearised: f ≈ f0 + Σ g·(x − x0). `sign` puts it on the row's side.
        let linear = |stamper: &mut Stamper<'_>, row: Option<usize>, sign: f64| {
            let mut rhs = sign * f;
            for ((input, &g), &x0) in self.inputs.iter().zip(&*grad).zip(&*values) {
                match *input {
                    Input::Voltage(p, n) => {
                        stamper.add(row, p.0, -sign * g);
                        stamper.add(row, n.0, sign * g);
                    }
                    Input::Branch(b) => {
                        let k = stamper.branch(b);
                        stamper.add(row, Some(k), -sign * g);
                    }
                }
                rhs -= sign * g * x0;
            }
            stamper.add_rhs(row, rhs);
        };
        match self.output {
            Output::Voltage => {
                // V(pos) - V(neg) - f = 0
                let k = Some(stamper.branch_kcl(self.pos, self.neg, at.branch));
                stamper.add(k, self.pos.0, 1.0);
                stamper.add(k, self.neg.0, -1.0);
                linear(stamper, k, 1.0);
            }
            Output::Current => {
                // KCL rows: + f leaves pos, enters neg.
                linear(stamper, self.pos.0, -1.0);
                linear(stamper, self.neg.0, 1.0);
            }
        }
    }
}
