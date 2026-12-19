//! Newton–Raphson iteration over the stamped MNA system.

use crate::circuit::Circuit;
use crate::device::{Ctx, Integration, Mode, Stamper, States};
use crate::error::EngineError;
use crate::linalg::{CscBuilder, LuError, SparseLu, Triplets};

use super::Tolerances;

/// Conditions for one solve.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Env {
    pub mode: Mode,
    pub time: f64,
    pub integration: Option<Integration>,
    /// Source stepping factor (1 = full sources).
    pub source_scale: f64,
    /// Extra conductance from every node to ground (gmin stepping), 0 normally.
    pub node_gmin: f64,
}

impl Env {
    pub fn dc() -> Self {
        Self {
            mode: Mode::Dc,
            time: 0.0,
            integration: None,
            source_scale: 1.0,
            node_gmin: 0.0,
        }
    }
}

/// Why an iteration failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Failure {
    Singular,
    NoConvergence,
}

/// Assembly buffers and the LU of a [`Newton`] solver. Kept between solvers
/// (see [`Newton::reuse`]) so the LU's ordering and every allocation survive.
#[derive(Debug, Clone, Default)]
pub(crate) struct Workspace {
    lu: SparseLu,
    a: Triplets,
    csc: CscBuilder,
    z: Vec<f64>,
    /// The next iterate.
    x_new: Vec<f64>,
}

/// Newton–Raphson solver for one circuit.
pub(crate) struct Newton<'c> {
    pub circuit: &'c Circuit,
    pub tol: Tolerances,
    ws: Workspace,
    /// Node voltages the `node_gmin` shunts pull towards (empty: ground).
    anchor: Vec<f64>,
}

impl<'c> Newton<'c> {
    pub fn new(circuit: &'c Circuit, tol: Tolerances) -> Self {
        Self::reuse(circuit, tol, Workspace::default())
    }

    /// A solver using `ws` (from [`Self::into_workspace`]) if it fits the circuit.
    pub fn reuse(circuit: &'c Circuit, tol: Tolerances, ws: Workspace) -> Self {
        let n = circuit.unknown_count();
        let ws = if ws.a.size() == n && ws.z.len() == n {
            ws
        } else {
            Workspace {
                a: Triplets::new(n),
                z: vec![0.0; n],
                ..Workspace::default()
            }
        };
        Self {
            circuit,
            tol,
            ws,
            anchor: Vec::new(),
        }
    }

    /// The buffers, for a later [`Self::reuse`].
    pub fn into_workspace(self) -> Workspace {
        self.ws
    }

    /// Iterate from `x` until converged; `x` holds the result on success.
    /// `states.now` must hold the starting device state.
    pub fn solve(
        &mut self,
        x: &mut Vec<f64>,
        states: &mut States,
        env: &Env,
        max_iter: usize,
    ) -> Result<usize, Failure> {
        for iter in 0..max_iter {
            let (limited, _) = self.load(x, states, env);
            // A non-finite matrix or right-hand side comes from a device
            // evaluated far from its domain: let the caller back off (gmin or
            // source stepping, a shorter step) instead of giving up as singular.
            if self.ws.z.iter().any(|v| !v.is_finite()) {
                return Err(Failure::NoConvergence);
            }
            self.ws
                .lu
                .factor(self.ws.csc.build(&self.ws.a))
                .map_err(|e| match e {
                    LuError::Singular { .. } => Failure::Singular,
                    LuError::NonFinite { .. } => Failure::NoConvergence,
                })?;
            self.ws.lu.solve_into(&self.ws.z, &mut self.ws.x_new);
            let x_new = &self.ws.x_new;
            if x_new.iter().any(|v| !v.is_finite()) {
                return Err(Failure::NoConvergence);
            }
            let converged = iter > 0 && !limited && self.close(x, x_new, self.current_floor(x_new));
            std::mem::swap(x, &mut self.ws.x_new);
            if !self.circuit.nonlinear || converged {
                // Re-evaluate devices at the solution so `states.now` (charges,
                // junction voltages) belongs to `x`, not to the previous iterate.
                let (_, switched) = self.load(x, states, env);
                // A linear circuit is solved exactly in one step unless a
                // piecewise-linear device was stamped on another segment
                // than the one the solution lies on: solve again from there.
                if converged || !switched {
                    return Ok(iter + 1);
                }
            }
        }
        Err(Failure::NoConvergence)
    }

    /// The smallest current change the solve can resolve: round-off in a
    /// node equation is about ε × (largest conductance) × (largest voltage).
    /// A large capacitor at a short time step (C/h) lifts it above ABSTOL,
    /// and a current would then never settle within ABSTOL however small
    /// the step (the noise only grows as the step shrinks).
    fn current_floor(&self, x: &[f64]) -> f64 {
        let nodes = self.circuit.node_count();
        let gmax = self
            .ws
            .a
            .entries()
            .iter()
            .fold(0.0_f64, |m, e| m.max(e.2.abs()));
        let vmax = x[..nodes].iter().fold(0.0_f64, |m, v| m.max(v.abs()));
        4.0 * f64::EPSILON * gmax * vmax
    }

    /// Stamp every device at iterate `x`. Returns whether any device limited
    /// its update and whether any piecewise-linear device changed segment.
    fn load(&mut self, x: &[f64], states: &mut States, env: &Env) -> (bool, bool) {
        let nodes = self.circuit.node_count();
        self.ws.a.clear();
        self.ws.z.fill(0.0);
        let mut ctx = Ctx {
            x,
            states,
            mode: env.mode,
            time: env.time,
            integration: env.integration,
            source_scale: env.source_scale,
            gmin: self.tol.gmin,
            limited: false,
            switched: false,
        };
        let mut s = Stamper::new(&mut self.ws.a, &mut self.ws.z, nodes);
        for p in &self.circuit.devices {
            p.device.stamp(&mut s, &mut ctx, p.at);
        }
        for &i in &self.circuit.floating {
            s.add(Some(i), Some(i), self.tol.gmin);
        }
        if env.node_gmin > 0.0 {
            for i in 0..nodes {
                s.add(Some(i), Some(i), env.node_gmin);
                if let Some(&v) = self.anchor.get(i) {
                    s.add_rhs(Some(i), env.node_gmin * v);
                }
            }
        }
        (ctx.limited, ctx.switched)
    }

    /// Current flowing into each terminal of device `index` at solution `x`
    /// (same `env` and `states` as the solve). Computed as the device's own
    /// KCL residual, so it works for any device; ground terminals take the
    /// balance. Re-stamping at a converged solution leaves `states` unchanged.
    pub fn terminal_currents(
        &mut self,
        index: usize,
        x: &[f64],
        states: &mut States,
        env: &Env,
    ) -> Vec<f64> {
        let nodes = self.circuit.node_count();
        let placed = &self.circuit.devices[index];
        self.ws.a.clear();
        self.ws.z.fill(0.0);
        let mut ctx = Ctx {
            x,
            states,
            mode: env.mode,
            time: env.time,
            integration: env.integration,
            source_scale: env.source_scale,
            gmin: self.tol.gmin,
            limited: false,
            switched: false,
        };
        let mut s = Stamper::new(&mut self.ws.a, &mut self.ws.z, nodes);
        placed.device.stamp(&mut s, &mut ctx, placed.at);
        let residual = |row: usize| {
            let ax: f64 = self
                .ws
                .a
                .entries()
                .iter()
                .filter(|e| e.0 == row)
                .map(|&(_, c, v)| v * x[c])
                .sum();
            ax - self.ws.z[row]
        };
        let terminals = placed.device.terminals();
        let mut out: Vec<f64> = terminals
            .iter()
            .map(|t| t.0.map_or(0.0, residual))
            .collect();
        let balance: f64 = out.iter().sum();
        let grounds = terminals.iter().filter(|t| t.0.is_none()).count();
        for (i, t) in terminals.iter().enumerate() {
            if t.0.is_none() {
                out[i] = -balance / grounds as f64;
            }
        }
        out
    }

    /// SPICE-style convergence test between successive iterates.
    fn close(&self, old: &[f64], new: &[f64], current_floor: f64) -> bool {
        let nodes = self.circuit.node_count();
        old.iter().zip(new).enumerate().all(|(i, (&a, &b))| {
            let abs = if i < nodes {
                self.tol.vntol
            } else {
                self.tol.abstol.max(current_floor)
            };
            (a - b).abs() <= self.tol.reltol * a.abs().max(b.abs()) + abs
        })
    }

    /// Gmin stepping: solve with a large shunt from every node to ground,
    /// relax it decade by decade, then solve `env` itself from there.
    pub fn gmin_stepping(
        &mut self,
        x: &mut Vec<f64>,
        states: &mut States,
        env: &Env,
        max_iter: usize,
    ) -> Result<(), Failure> {
        for k in (0..=10).rev() {
            let stepped = Env {
                node_gmin: 10f64.powi(-(12 - k)),
                ..*env
            };
            self.solve(x, states, &stepped, max_iter)?;
        }
        self.solve(x, states, env, max_iter).map(|_| ())
    }

    /// Pseudo-transient continuation: every node gets a shunt `g` to its
    /// value at the previous pseudo step (backward Euler with a capacitance
    /// `g·h` on each node), so one step moves the circuit only a little.
    /// `g` halves after each easy step and grows eightfold after a failed
    /// one; once it is down to the device gmin, `env` itself is solved from
    /// there. Unlike gmin stepping, which pulls every node to ground and
    /// then lets go of all of them at once, a chain of high-gain stages
    /// settles stage by stage in pseudo time, so no iterate puts all of
    /// them in their linear region together.
    pub fn pseudo_transient(
        &mut self,
        x: &mut Vec<f64>,
        states: &mut States,
        env: &Env,
        max_iter: usize,
    ) -> Result<(), Failure> {
        const MAX_STEPS: usize = 2000;
        let (g_end, nodes) = (self.tol.gmin.max(1e-12), self.circuit.node_count());
        let mut g = 1e-2;
        let (mut x_ok, mut s_ok) = (x.clone(), states.now.clone());
        let mut result = Err(Failure::NoConvergence);
        for _ in 0..MAX_STEPS {
            self.anchor.clear();
            self.anchor.extend_from_slice(&x_ok[..nodes]);
            let stepped = Env {
                node_gmin: g,
                ..*env
            };
            match self.solve(x, states, &stepped, max_iter) {
                Ok(iters) => {
                    x_ok.clone_from(x);
                    s_ok.clone_from(&states.now);
                    if g <= g_end {
                        result = Ok(());
                        break;
                    }
                    if iters <= max_iter / 4 {
                        g = (g / 2.0).max(g_end);
                    }
                }
                Err(f) => {
                    result = Err(f);
                    x.clone_from(&x_ok);
                    states.now.clone_from(&s_ok);
                    g *= 8.0;
                    if g > 1e6 {
                        break;
                    }
                }
            }
        }
        self.anchor.clear();
        result?;
        self.solve(x, states, env, max_iter).map(|_| ())
    }

    /// Gmin stepping, then pseudo-transient continuation from `x` if that
    /// fails. `x` and `states.now` must hold the starting point; on failure
    /// they hold whatever the last attempt left.
    pub fn stepping(
        &mut self,
        x: &mut Vec<f64>,
        states: &mut States,
        env: &Env,
        max_iter: usize,
    ) -> Result<(), Failure> {
        let (x0, s0) = (x.clone(), states.now.clone());
        let gmin = self.gmin_stepping(x, states, env, max_iter);
        if gmin.is_ok() {
            return gmin;
        }
        x.clone_from(&x0);
        states.now.clone_from(&s0);
        self.pseudo_transient(x, states, env, max_iter)
    }

    /// DC operating point with gmin stepping and source stepping as fallbacks.
    /// On success `states.now` holds the operating-point device state.
    pub fn operating_point(&mut self, states: &mut States) -> Result<Vec<f64>, EngineError> {
        const MAX_ITER: usize = 100;
        let n = self.circuit.unknown_count();
        let fail = |f: Failure| match f {
            Failure::Singular => EngineError::SingularMatrix,
            Failure::NoConvergence => EngineError::NoConvergence { time: 0.0 },
        };

        let mut x = vec![0.0; n];
        let initial = states.now.clone();
        // A singular matrix here is not always structural: at a far-off
        // iterate a long chain of high-gain stages (CMOS inverters all biased
        // in saturation) gives a Jacobian too ill-conditioned for f64, which
        // the shunts of gmin stepping cure. A circuit that is singular under
        // every fallback still reports `SingularMatrix`.
        let first = match self.solve(&mut x, states, &Env::dc(), MAX_ITER) {
            Ok(_) => return Ok(x),
            Err(f) => f,
        };

        x.fill(0.0);
        states.now.clone_from(&initial);
        if self.stepping(&mut x, states, &Env::dc(), MAX_ITER).is_ok() {
            return Ok(x);
        }

        // Source stepping: ramp all sources from 0 to 1, halving the step on failure.
        x.fill(0.0);
        states.now.clone_from(&initial);
        let (mut scale, mut step) = (0.0_f64, 0.1_f64);
        while scale < 1.0 {
            let next = (scale + step).min(1.0);
            let (x_save, s_save) = (x.clone(), states.now.clone());
            let env = Env {
                source_scale: next,
                ..Env::dc()
            };
            match self.solve(&mut x, states, &env, MAX_ITER) {
                Ok(_) => {
                    scale = next;
                    step = (step * 2.0).min(0.25);
                }
                Err(f) => {
                    x = x_save;
                    states.now = s_save;
                    step /= 4.0;
                    if step < 1e-6 {
                        return Err(fail(if first == Failure::Singular { first } else { f }));
                    }
                }
            }
        }
        Ok(x)
    }
}
