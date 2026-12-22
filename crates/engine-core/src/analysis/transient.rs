//! Transient analysis with variable time step.
//!
//! - Start: DC operating point at t = 0 (sources at their t = 0 value), or
//!   power-on from zero (see [`Start::Zero`]).
//! - Integration: trapezoidal (default) or variable-step Gear-2. The first step,
//!   and the first step after every source breakpoint, use backward Euler so a
//!   derivative jump does not cause trapezoidal ringing.
//! - Step control: a polynomial predictor through the last three accepted
//!   points is compared with the Newton solution (Milne's device). The
//!   difference, scaled by the method's error constant, estimates the local
//!   truncation error of every unknown. Steps whose error exceeds the
//!   tolerance are rejected; the next step size follows `h * (tol / err)^(1/3)`.
//! - Time points always land exactly on source breakpoints and on `tstop`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::newton::{Env, Newton, Workspace};
use super::Tolerances;
use crate::circuit::{Circuit, UnknownKind};
use crate::device::{Integration, Mode, States};
use crate::error::EngineError;
use crate::netlist::Netlist;

/// Integration method.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Method {
    /// Trapezoidal rule (second order, no numerical damping).
    #[default]
    Trapezoidal,
    /// Second-order Gear / BDF2 (slightly damped, robust for stiff circuits).
    Gear2,
}

/// How a transient run starts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Start {
    /// The DC operating point at t = 0: the circuit has been powered for ever.
    #[default]
    #[serde(rename = "op")]
    OperatingPoint,
    /// Power on from zero (SPICE's UIC without initial conditions): every
    /// capacitor is uncharged, every inductor carries no current, and the
    /// sources switch on at t = 0. The t = 0 point is the consistent t = 0+
    /// solution, not all zeros: an ideal voltage source holds its node at
    /// its value at once, and only nodes it does not fix start from 0 V.
    Zero,
}

/// Transient analysis settings.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranParams {
    /// End time in seconds.
    pub tstop: f64,
    /// Suggested output interval; also caps the step unless `max_step` is set.
    pub tstep: f64,
    /// Largest allowed step (default: `min(tstep, tstop / 50)`).
    #[serde(default)]
    pub max_step: Option<f64>,
    /// Integration method.
    #[serde(default)]
    pub method: Method,
    /// Convergence tolerances.
    #[serde(default)]
    pub tolerances: Tolerances,
    /// Initial state at t = 0.
    #[serde(default)]
    pub start: Start,
}

/// Waveforms at every accepted time point.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranResult {
    /// Time points in seconds, starting at 0 and ending at `tstop`.
    pub time: Vec<f64>,
    /// Node voltages, one sample per time point.
    pub node_voltages: BTreeMap<String, Vec<f64>>,
    /// Branch currents (sources, inductors), one sample per time point.
    pub branch_currents: BTreeMap<String, Vec<f64>>,
}

impl TranResult {
    /// Linear interpolation of a node voltage at time `t`.
    pub fn voltage_at(&self, node: &str, t: f64) -> Option<f64> {
        let v = self.node_voltages.get(node)?;
        let i = self.time.partition_point(|&tt| tt < t);
        Some(match i {
            0 => v[0],
            i if i >= self.time.len() => v[v.len() - 1],
            i => {
                let (t0, t1) = (self.time[i - 1], self.time[i]);
                v[i - 1] + (v[i] - v[i - 1]) * (t - t0) / (t1 - t0)
            }
        })
    }
}

/// Newton iteration limit per time point.
const MAX_ITER: usize = 50;
/// SPICE's TRTOL: how much the truncation error may exceed the Newton tolerance.
const TRTOL: f64 = 7.0;
/// SPICE's CHGTOL: charge (C) below which the relative charge tolerance stops shrinking.
const CHGTOL: f64 = 1e-14;
/// Hard cap on recorded points in a one-shot run (protects the browser).
const MAX_POINTS: usize = 2_000_000;

/// Run a transient analysis (mixed-signal if the netlist has digital parts).
pub fn run(netlist: &Netlist, params: &TranParams) -> Result<TranResult, EngineError> {
    if !netlist.has_logic() {
        return simulate(&Circuit::compile(netlist)?, params);
    }
    if !params.tstop.is_finite() {
        return Err(EngineError::InvalidAnalysis("tstop must be finite".into()));
    }
    let mut mixed = crate::digital::Mixed::new(netlist, params)?;
    let mut out = Recorder::new(mixed.circuit());
    out.push(0.0, mixed.transient().solution());
    let mut overflow = false;
    mixed.advance(params.tstop, usize::MAX, &[], |t, x, _| {
        out.push(t, x);
        overflow |= out.len() > MAX_POINTS;
        !overflow
    })?;
    if overflow {
        return Err(too_many_points());
    }
    Ok(out.finish())
}

fn too_many_points() -> EngineError {
    EngineError::InvalidAnalysis("too many time points; increase tstep or max step".into())
}

/// Run a transient analysis on a compiled circuit.
pub fn simulate(circuit: &Circuit, params: &TranParams) -> Result<TranResult, EngineError> {
    if !params.tstop.is_finite() {
        return Err(EngineError::InvalidAnalysis("tstop must be finite".into()));
    }
    let mut tran = Transient::new(circuit, params)?;
    let mut out = Recorder::new(circuit);
    out.push(0.0, tran.solution());
    let mut overflow = false;
    tran.advance(circuit, params.tstop, usize::MAX, &[], |t, x, _| {
        out.push(t, x);
        overflow |= out.len() > MAX_POINTS;
        !overflow
    })?;
    if overflow {
        return Err(too_many_points());
    }
    Ok(out.finish())
}

/// A transient run that can be advanced piece by piece (for live, streamed
/// simulation). It does not own the circuit, so the caller can keep both side
/// by side; every call must pass the circuit it was created with.
#[derive(Debug, Clone)]
pub struct Transient {
    params: TranParams,
    max_step: f64,
    min_step: f64,
    states: States,
    solution: Vec<f64>,
    /// Accepted points for the predictor, newest last.
    history: Vec<Point>,
    time: f64,
    step_size: f64,
    prev_step: f64,
    after_break: bool,
    /// Role of each unknown in the truncation-error check.
    kinds: Vec<UnknownKind>,
    /// Terminal currents of every device at the last point of the latest `advance`.
    snapshot: Vec<Vec<f64>>,
    /// Take `snapshot` at the end of the next `advance` calls (see
    /// [`Self::keep_currents`]).
    keep_currents: bool,
    /// The circuit holds no integrated state (charge or flux).
    algebraic: bool,
    /// Extra breakpoints set from outside (digital events), ascending.
    stops: Vec<f64>,
    /// Newton buffers and LU ordering, kept from one `advance` to the next.
    workspace: Workspace,
}

/// What the sink passed to [`Transient::advance`] receives per accepted point:
/// time, solution, and the terminal currents of the probed devices.
pub type Probes<'a> = &'a [Vec<f64>];

impl Transient {
    /// Solve the t = 0 point (see [`Start`]) and get ready to step.
    /// `tstop` may be infinite for an open-ended run (then `max_step` or
    /// `tstep` bounds the step).
    pub fn new(circuit: &Circuit, params: &TranParams) -> Result<Self, EngineError> {
        let tstop = params.tstop;
        if !(tstop > 0.0 && params.tstep.is_finite() && params.tstep > 0.0) {
            return Err(EngineError::InvalidAnalysis(
                "tstop and tstep must be > 0".into(),
            ));
        }
        let max_step = params
            .max_step
            .unwrap_or(params.tstep.min(tstop / 50.0))
            .min(tstop);
        if !(max_step > 0.0 && max_step.is_finite()) {
            return Err(EngineError::InvalidAnalysis("max step must be > 0".into()));
        }
        let min_step = if tstop.is_finite() {
            tstop * 1e-14
        } else {
            max_step * 1e-12
        };

        let mut newton = Newton::new(circuit, params.tolerances);
        let mut states = circuit.new_states();
        let solution = initial_point(&mut newton, &mut states, params.start, min_step)?;
        let step_size = max_step.min(params.tstep) / 10.0;
        let algebraic = states.integrated.iter().all(Option::is_none);
        let first = Point {
            time: 0.0,
            solution: solution.clone(),
            states: states.history[0].clone(),
        };
        Ok(Self {
            params: *params,
            max_step,
            min_step,
            states,
            history: vec![first],
            kinds: circuit.unknown_kinds(),
            solution,
            time: 0.0,
            step_size,
            prev_step: step_size,
            after_break: true,
            snapshot: Vec::new(),
            keep_currents: true,
            algebraic,
            stops: Vec::new(),
            workspace: newton.into_workspace(),
        })
    }

    /// Solve the t = 0 point again with the present inputs (after setting
    /// them from that point itself, as a digital part does). Only before
    /// the first step.
    pub fn resettle(&mut self, circuit: &Circuit) -> Result<(), EngineError> {
        assert!(self.time == 0.0, "resettle only before the first step");
        let ws = std::mem::take(&mut self.workspace);
        let mut newton = Newton::reuse(circuit, self.params.tolerances, ws);
        let x = initial_point(
            &mut newton,
            &mut self.states,
            self.params.start,
            self.min_step,
        );
        self.workspace = newton.into_workspace();
        self.solution = x?;
        self.history = vec![Point {
            time: 0.0,
            solution: self.solution.clone(),
            states: self.states.history[0].clone(),
        }];
        self.after_break = true;
        Ok(())
    }

    /// Device inputs (see [`crate::device::Device::input_count`]).
    pub fn inputs(&self) -> &[f64] {
        &self.states.inputs
    }

    /// Set input `slot` to `value` from now on. A change is a discontinuity:
    /// the next step starts afresh, as after a breakpoint.
    pub fn set_input(&mut self, slot: usize, value: f64) {
        if self.states.inputs[slot] != value {
            self.states.inputs[slot] = value;
            self.discontinuity();
        }
    }

    /// Like [`Self::set_input`], through the device owning `slot` (see
    /// [`Circuit::set_input`]), for inputs set from the user interface.
    /// The first step after it is very short: a logic input the change
    /// flips then crosses its threshold at once, not (by interpolation)
    /// somewhere inside a long step, where a chip reacting from the
    /// crossing would set its outputs in the past.
    pub fn set_device_input(&mut self, circuit: &Circuit, slot: usize, value: f64) {
        if circuit.set_input(&mut self.states, slot, value, self.time) {
            self.discontinuity();
            self.step_size = self
                .step_size
                .min(self.max_step * 1e-6)
                .max(self.min_step * 10.0);
            // The voltages jump here: a prediction from before the jump
            // would fail at every step however short.
            self.history.clear();
        }
    }

    /// Make the time steps land exactly on `t` (when it is in the future).
    pub fn add_breakpoint(&mut self, t: f64) {
        if t > self.time && t.is_finite() {
            let at = self.stops.partition_point(|&s| s < t);
            if self.stops.get(at) != Some(&t) {
                self.stops.insert(at, t);
            }
        }
    }

    /// Largest allowed step (s).
    pub(crate) fn max_step(&self) -> f64 {
        self.max_step
    }

    /// Device states at the last accepted point.
    pub(crate) fn states(&self) -> &[f64] {
        &self.states.history[0]
    }

    /// Go to a point at `t` that is known without solving: `solution` with
    /// the device states `states`. Only when every charge and flux keeps its
    /// value (see [`Self::at_rest`]); the next step starts as after a breakpoint.
    pub(crate) fn jump_to(&mut self, t: f64, solution: &[f64], states: &[f64]) {
        self.prev_step = t - self.time;
        self.time = t;
        self.solution.clone_from_slice(solution);
        self.states.now.clone_from_slice(states);
        self.states.accept();
        self.history.truncate(1);
        let point = &mut self.history[0];
        point.time = t;
        point.solution.clone_from_slice(solution);
        point.states.clone_from_slice(states);
        self.after_break = true;
        self.step_size = if self.algebraic {
            self.max_step
        } else {
            self.prev_step.min(self.max_step / 10.0)
        };
        self.forget_stops();
    }

    /// Whether no charge or flux changes at the last accepted point: every
    /// capacitor's current (A) and inductor's voltage (V) is next to nothing.
    pub(crate) fn at_rest(&self) -> bool {
        /// Over 1 MΩ this leaves a capacitor within 0.1 mV of its final voltage.
        const REST: f64 = 1e-10;
        let rates = self.states.history[0].iter().skip(1);
        (self.states.integrated.iter().zip(rates))
            .all(|(charge, rate)| charge.is_none() || rate.abs() <= REST)
    }

    /// Drop the external breakpoints that have been reached.
    fn forget_stops(&mut self) {
        let first_future = self.stops.partition_point(|&s| s <= self.time);
        self.stops.drain(..first_future);
    }

    /// Restart the step sequence at the present point: what drives the
    /// circuit just changed, so history does not predict what follows.
    fn discontinuity(&mut self) {
        let last = self.history.pop();
        self.history.clear();
        self.history.extend(last);
        self.after_break = true;
        self.step_size = self
            .step_size
            .min(self.max_step / 10.0)
            .max(self.min_step * 10.0);
    }

    /// Earliest breakpoint after `t`: devices' and external ones.
    fn next_breakpoint(&self, circuit: &Circuit, after: f64) -> f64 {
        let external = self
            .stops
            .iter()
            .copied()
            .find(|&s| s > after * (1.0 + 1e-15) + 1e-30);
        let device = circuit.next_breakpoint(after, &self.states);
        [external, device, Some(self.params.tstop)]
            .into_iter()
            .flatten()
            .fold(f64::INFINITY, f64::min)
    }

    /// Time of the last accepted point.
    pub fn time(&self) -> f64 {
        self.time
    }

    /// Solution at the last accepted point.
    pub fn solution(&self) -> &[f64] {
        &self.solution
    }

    /// Terminal currents of every device (netlist order) at the last point
    /// accepted by the latest [`advance`](Self::advance); empty before that.
    pub fn device_currents(&self) -> &[Vec<f64>] {
        &self.snapshot
    }

    /// Whether `advance` takes the device currents at its last point (the
    /// default). A caller that advances in many short pieces, as the mixed
    /// simulation does between digital events, turns it off for all but the
    /// piece it reports: taking every device's currents costs more than a
    /// time step. It is taken anyway when `max_points` ends a call.
    pub fn keep_currents(&mut self, keep: bool) {
        self.keep_currents = keep;
    }

    /// True once `tstop` has been reached.
    pub fn finished(&self) -> bool {
        self.time >= self.params.tstop * (1.0 - 1e-12)
    }

    /// Step until `until` (clamped to `tstop`) or until `max_points` points
    /// were accepted, whichever comes first. Chunk ends never change the step
    /// sequence (results equal a one-shot run), so the last step may end up to
    /// one step past `until`; `tstop` and source breakpoints are hit exactly. Each accepted point goes to
    /// `sink(t, x, currents)`, where `currents[k]` holds the terminal currents
    /// of device `probes[k]`; the sink returns false to stop early. Returns the
    /// number of points accepted.
    pub fn advance(
        &mut self,
        circuit: &Circuit,
        until: f64,
        max_points: usize,
        probes: &[usize],
        sink: impl FnMut(f64, &[f64], Probes<'_>) -> bool,
    ) -> Result<usize, EngineError> {
        let ws = std::mem::take(&mut self.workspace);
        let mut newton = Newton::reuse(circuit, self.params.tolerances, ws);
        let result = self.step(&mut newton, until, max_points, probes, sink);
        self.workspace = newton.into_workspace();
        result
    }

    /// The stepping loop of [`Self::advance`].
    fn step(
        &mut self,
        newton: &mut Newton<'_>,
        until: f64,
        max_points: usize,
        probes: &[usize],
        mut sink: impl FnMut(f64, &[f64], Probes<'_>) -> bool,
    ) -> Result<usize, EngineError> {
        let circuit = newton.circuit;
        let params = self.params;
        let until = until.min(params.tstop);
        let mut accepted = 0;
        // The last step at this time point that converged and failed the
        // node-voltage check alone, and whether to take it as a jump.
        let mut voltage_only: Option<f64> = None;
        let mut take_jump = false;

        while self.time < until * (1.0 - 1e-12) && accepted < max_points {
            let now = self.time;
            // Late in a long run the smallest step must still move the time.
            let min_step = self.min_step.max(4.0 * f64::EPSILON * now);
            let breakpoint = self.next_breakpoint(circuit, now);
            let mut step_size = self.step_size.min(self.max_step);
            // Land exactly on the breakpoint; avoid leaving a sliver before it.
            let hits_break = now + step_size >= breakpoint - 0.01 * step_size;
            if hits_break {
                step_size = breakpoint - now;
            }
            let t_new = if hits_break {
                breakpoint
            } else {
                now + step_size
            };

            let integration = match (self.after_break, params.method) {
                (true, _) => Integration::BackwardEuler { step_size },
                (false, Method::Trapezoidal) => Integration::Trapezoidal { step_size },
                (false, Method::Gear2) => Integration::Gear2 {
                    step_size,
                    prev_step: self.prev_step,
                },
            };
            let env = Env {
                mode: Mode::Transient,
                time: t_new,
                integration: Some(integration),
                source_scale: 1.0,
                node_gmin: 0.0,
            };

            let weights = predictor_weights(&self.history, t_new);
            let predicted = weights.map(|w| extrapolate(&self.history, w, |point| &point.solution));
            let mut x_new = predicted.clone().unwrap_or_else(|| self.solution.clone());
            self.states.restore();
            // A singular step is retried shorter too, like one that does not
            // converge: it may be singular at this step size only (a larger
            // C/h conditions the matrix).
            if let Err(f) = newton.solve(&mut x_new, &mut self.states, &env, MAX_ITER) {
                if step_size / 8.0 >= min_step {
                    self.step_size = step_size / 8.0;
                    continue;
                }
                // Last resort at the smallest step: gmin stepping from the
                // last accepted point. Without capacitance (no C/h on the
                // diagonal) an iterate that puts many high-gain stages in
                // their linear region at once, as a predictor across a jump
                // does, gives a Jacobian too ill-conditioned for f64; the
                // shunts cure that as in the operating point.
                x_new.clone_from(&self.solution);
                self.states.restore();
                if newton
                    .stepping(&mut x_new, &mut self.states, &env, MAX_ITER)
                    .is_err()
                {
                    // A shorter step converged and failed on voltages alone:
                    // a jump (see below) that Newton cannot follow at these
                    // tiny steps. Take that step instead of giving up.
                    if let Some(jump_step) = voltage_only.take() {
                        self.step_size = jump_step;
                        take_jump = true;
                        continue;
                    }
                    return Err(newton.error(f, &x_new, &mut self.states, &env));
                }
            }

            // Truncation-error check (needs a quadratic predictor and a 2nd-order step).
            let mut factor = 2.0;
            // Set when a node-voltage jump is accepted at the smallest step.
            let mut jump = false;
            if let (Some(xp), false) = (&predicted, self.after_break) {
                let error_constant = match params.method {
                    Method::Trapezoidal => 1.0 / 13.0,
                    Method::Gear2 => 2.0 / 11.0,
                };
                let tolerances = &params.tolerances;
                // Node voltages. Branch currents are not checked: an
                // inductor's is covered by its flux below, whose tolerance
                // follows the winding's whole flux. Checked on its own
                // against ABSTOL, an idle winding's nanoamp ringing with the
                // diode capacitances (real, but microvolts) held the step
                // at tens of nanoseconds.
                let mut by_voltage = 0.0_f64;
                for ((&xc, &xpi), kind) in x_new.iter().zip(xp).zip(&self.kinds) {
                    if *kind == UnknownKind::Voltage {
                        let allowed = TRTOL
                            * (tolerances.reltol * xc.abs().max(xpi.abs()) + tolerances.vntol);
                        by_voltage = by_voltage.max(error_constant * (xc - xpi).abs() / allowed);
                    }
                }
                // Charges and fluxes, with SPICE's tolerance: relative to the
                // charge itself or to the current it carries over the step.
                // Shares of one total (the mutual fluxes coupled into an
                // inductor) are summed first, as SPICE keeps a winding's flux:
                // [charge, previous charge, predicted, current, previous current].
                let weights = weights.unwrap_or_default();
                let predicted_states = extrapolate(&self.history, weights, |point| &point.states);
                let states = &self.states;
                let mut totals = vec![[0.0; 5]; states.now.len()];
                for (i, total) in states.integrated.iter().enumerate() {
                    if let Some(g) = *total {
                        let share = [
                            states.now[i],
                            states.history[0][i],
                            predicted_states[i],
                            states.now[i + 1],
                            states.history[0][i + 1],
                        ];
                        totals[g]
                            .iter_mut()
                            .zip(share)
                            .for_each(|(total, part)| *total += part);
                    }
                }
                let by_state = (0..states.now.len())
                    .filter(|&i| states.integrated[i] == Some(i))
                    .map(|i| {
                        let [q, q1, predicted, dq, dq1] = totals[i];
                        let current = dq.abs().max(dq1.abs());
                        let by_current =
                            (tolerances.reltol * current + tolerances.abstol) * step_size;
                        let by_charge = tolerances.reltol * q.abs().max(q1.abs()).max(CHGTOL);
                        error_constant * (q - predicted).abs() / (TRTOL * by_current.max(by_charge))
                    })
                    .fold(0.0, f64::max);
                let ratio = by_voltage.max(by_state);
                factor = if ratio > 0.0 {
                    (0.9 * ratio.powf(-1.0 / 3.0)).clamp(0.25, 2.0)
                } else {
                    2.0
                };
                if ratio > 1.0 {
                    if step_size * factor >= min_step && !(take_jump && by_state <= 1.0) {
                        voltage_only = (by_state <= 1.0).then_some(step_size);
                        self.step_size = step_size * factor;
                        continue;
                    }
                    // Only the node-voltage check (an addition to SPICE's,
                    // which checks charges and fluxes alone) still fails at
                    // the smallest step: the voltages jump with no charge to
                    // slow them, e.g. a chain of inverters without
                    // capacitance, whose cascaded gain makes its output an
                    // algebraic step in time narrower than `min_step`, or a 555's
                    // output stage snapping over. No step resolves that and
                    // the charges carry no error, so take the step and
                    // restart as after a breakpoint. The same holds at the
                    // smallest step at which Newton still converges.
                    if by_state > 1.0 {
                        return Err(EngineError::TimestepTooSmall { time: now });
                    }
                    jump = true;
                }
            }

            // Currents use this step's companion models, so take them (and
            // let the sink look) before accepting.
            let currents: Vec<Vec<f64>> = probes
                .iter()
                .map(|&d| newton.terminal_currents(d, &x_new, &mut self.states, &env))
                .collect();
            let keep_going = sink(t_new, &x_new, &currents);
            let reached = t_new >= until * (1.0 - 1e-12);
            if accepted + 1 >= max_points || ((reached || !keep_going) && self.keep_currents) {
                self.snapshot = (0..circuit.devices.len())
                    .map(|d| newton.terminal_currents(d, &x_new, &mut self.states, &env))
                    .collect();
            }

            // Accept.
            voltage_only = None;
            take_jump = false;
            self.prev_step = t_new - now;
            self.time = t_new;
            self.solution = x_new;
            self.states.accept();
            accepted += 1;
            if hits_break || jump {
                // Derivatives may jump here: restart the predictor and use
                // backward Euler once, with a step of at most a tenth of the
                // gap to the next breakpoint (SPICE's rule), so a fast edge
                // is never crossed in one unchecked step. Without charge or
                // flux (no capacitor, inductor or other integrated state)
                // the solution follows the sources at once and nothing
                // changes between breakpoints but the sources themselves, so
                // the step goes straight to the next one (or `max_step`): a
                // logic bus between resistors and pin drivers then takes two
                // or three points per edge, not a dozen. A jump of the
                // circuit itself (a switch) needs a breakpoint right after
                // it, or it would be seen spread over that long step.
                self.history.clear();
                self.after_break = true;
                let gap = self.next_breakpoint(circuit, self.time) - self.time;
                self.step_size = if self.algebraic {
                    gap.min(self.max_step).max(self.min_step * 10.0)
                } else {
                    self.prev_step
                        .min(self.max_step / 10.0)
                        .min(gap / 10.0)
                        .max(self.min_step * 10.0)
                };
            } else {
                self.after_break = false;
                self.step_size = self.prev_step * factor;
            }
            // Keep the last three points, refilling the oldest one's buffers.
            let mut point = if self.history.len() >= 3 {
                self.history.remove(0)
            } else {
                Point {
                    time: 0.0,
                    solution: Vec::new(),
                    states: Vec::new(),
                }
            };
            point.time = self.time;
            point.solution.clone_from(&self.solution);
            point.states.clone_from(&self.states.history[0]);
            self.history.push(point);
            self.forget_stops();
            // Devices that follow the solution (relays) may switch here.
            if circuit.after_step(&self.solution, &mut self.states) {
                self.discontinuity();
            }
            if !keep_going {
                break;
            }
        }
        Ok(accepted)
    }
}

/// Solve the t = 0 point into `states` (as both accepted history points).
fn initial_point(
    newton: &mut Newton<'_>,
    states: &mut States,
    start: Start,
    min_step: f64,
) -> Result<Vec<f64>, EngineError> {
    let solution = match start {
        Start::OperatingPoint => {
            super::dc::settled_operating_point(newton.circuit, newton, states)?
        }
        Start::Zero => power_on(newton, states, min_step)?,
    };
    states.accept();
    states.accept();
    Ok(solution)
}

/// The consistent t = 0+ point of a circuit switched on from rest: one
/// backward-Euler step of length `step_size` (the run's smallest step) from an
/// all-zero state. Its companion models make every capacitor a stiff 0 V
/// source (C/h) and every inductor a 0 A source (L/h), while sources,
/// resistors and nonlinear devices are solved exactly at t = 0. This is the
/// usual UIC-style initialisation without a separate device mode; the
/// error, a charge of about h/τ of its final value, is negligible. Device
/// states (junction voltages, charges, the 555 latch) start from 0; device
/// inputs (switches, digital drivers) keep their power-on values.
fn power_on(
    newton: &mut Newton<'_>,
    states: &mut States,
    step_size: f64,
) -> Result<Vec<f64>, EngineError> {
    states.now.fill(0.0);
    states.history.iter_mut().for_each(|v| v.fill(0.0));
    let env = Env {
        mode: Mode::Transient,
        time: 0.0,
        integration: Some(Integration::BackwardEuler { step_size }),
        source_scale: 1.0,
        node_gmin: 0.0,
    };
    let mut solution = vec![0.0; newton.circuit.unknown_count()];
    if let Err(failure) = newton.solve(&mut solution, states, &env, MAX_ITER) {
        solution.fill(0.0);
        states.restore();
        newton
            .stepping(&mut solution, states, &env, MAX_ITER)
            .map_err(|_| newton.error(failure, &solution, states, &env))?;
    }
    Ok(solution)
}

/// An accepted time point: solution and device states.
#[derive(Debug, Clone)]
struct Point {
    time: f64,
    solution: Vec<f64>,
    states: Vec<f64>,
}

/// Lagrange weights for quadratic extrapolation to `t` through the last
/// three accepted points (`None` until there are three).
fn predictor_weights(history: &[Point], t: f64) -> Option<[f64; 3]> {
    let [t0, t1, t2] = [
        history.first()?.time,
        history.get(1)?.time,
        history.get(2)?.time,
    ];
    Some([
        (t - t1) * (t - t2) / ((t0 - t1) * (t0 - t2)),
        (t - t0) * (t - t2) / ((t1 - t0) * (t1 - t2)),
        (t - t0) * (t - t1) / ((t2 - t0) * (t2 - t1)),
    ])
}

/// Apply predictor weights to one field of the history.
fn extrapolate(
    history: &[Point],
    weights: [f64; 3],
    field: impl Fn(&Point) -> &Vec<f64>,
) -> Vec<f64> {
    let [a, b, c] = [&history[0], &history[1], &history[2]].map(field);
    a.iter()
        .zip(b)
        .zip(c)
        .map(|((a, b), c)| weights[0] * a + weights[1] * b + weights[2] * c)
        .collect()
}

/// Collects samples column by column.
struct Recorder {
    /// Column of each node, by name; then of each branch current, by element id.
    nodes: Vec<String>,
    branches: Vec<(String, usize)>,
    time: Vec<f64>,
    columns: Vec<Vec<f64>>,
}

impl Recorder {
    fn new(circuit: &Circuit) -> Self {
        Self {
            nodes: circuit.node_names.clone(),
            branches: circuit
                .branch_unknowns()
                .map(|(id, k)| (id.to_owned(), k))
                .collect(),
            time: Vec::new(),
            columns: vec![Vec::new(); circuit.unknown_count()],
        }
    }

    fn len(&self) -> usize {
        self.time.len()
    }

    fn push(&mut self, t: f64, x: &[f64]) {
        self.time.push(t);
        self.columns.iter_mut().zip(x).for_each(|(c, &v)| c.push(v));
    }

    fn finish(mut self) -> TranResult {
        let mut take = |k: usize| std::mem::take(&mut self.columns[k]);
        let node_voltages = std::mem::take(&mut self.nodes)
            .into_iter()
            .enumerate()
            .map(|(i, n)| (n, take(i)))
            .collect();
        let branch_currents = std::mem::take(&mut self.branches)
            .into_iter()
            .map(|(id, k)| (id, take(k)))
            .collect();
        TranResult {
            time: self.time,
            node_voltages,
            branch_currents,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::netlist::ElementSpec;
    use crate::waveform::{Source, Waveform};

    fn rc(source: Source) -> Netlist {
        Netlist {
            elements: vec![
                ElementSpec::VoltageSource {
                    id: "V1".into(),
                    pos: "in".into(),
                    neg: "0".into(),
                    volts: source,
                },
                ElementSpec::Resistor {
                    id: "R1".into(),
                    a: "in".into(),
                    b: "out".into(),
                    ohms: 1_000.0,
                },
                ElementSpec::Capacitor {
                    id: "C1".into(),
                    a: "out".into(),
                    b: "0".into(),
                    farads: 1e-6,
                },
            ],
        }
    }

    fn step() -> Source {
        Source::Wave(Waveform::Pulse {
            v1: 0.0,
            v2: 1.0,
            delay: 0.0,
            rise: 1e-9,
            fall: 1e-9,
            width: 1.0,
            period: 0.0,
        })
    }

    #[test]
    fn rc_step_matches_exponential() {
        for method in [Method::Trapezoidal, Method::Gear2] {
            let p = TranParams {
                tstop: 5e-3,
                tstep: 1e-5,
                max_step: None,
                method,
                tolerances: Tolerances::default(),
                start: Default::default(),
            };
            let r = run(&rc(step()), &p).unwrap();
            assert_eq!(*r.time.last().unwrap(), 5e-3);
            for &t in &[0.5e-3, 1e-3, 2e-3, 4e-3] {
                let exact = 1.0 - f64::exp(-(t - 1e-9) / 1e-3);
                let got = r.voltage_at("out", t).unwrap();
                assert!(
                    (got - exact).abs() < 2e-3,
                    "{method:?} t={t}: {got} vs {exact}"
                );
            }
        }
    }

    #[test]
    fn lands_on_breakpoints() {
        let p = TranParams {
            tstop: 1e-3,
            tstep: 1e-4,
            max_step: None,
            method: Method::Trapezoidal,
            tolerances: Tolerances::default(),
            start: Default::default(),
        };
        let pwl = Source::Wave(Waveform::Pwl {
            points: vec![(0.0, 0.0), (2.5e-4, 1.0), (6e-4, 1.0), (6.1e-4, 0.0)],
        });
        let r = run(&rc(pwl), &p).unwrap();
        for bp in [2.5e-4, 6e-4, 6.1e-4] {
            assert!(r.time.contains(&bp), "missing {bp}");
        }
        assert!(r.time.windows(2).all(|w| w[1] > w[0]));
    }

    #[test]
    fn without_charge_steps_go_from_breakpoint_to_breakpoint() {
        let p = TranParams {
            tstop: 1e-3,
            tstep: 1e-3,
            max_step: Some(1e-3),
            method: Method::Trapezoidal,
            tolerances: Tolerances::default(),
            start: Default::default(),
        };
        let pwl = Source::Wave(Waveform::Pwl {
            points: vec![
                (0.0, 0.0),
                (1e-4, 0.0),
                (1.1e-4, 1.0),
                (5e-4, 1.0),
                (5.1e-4, 0.0),
            ],
        });
        // A divider: no capacitor, so nothing happens between the corners.
        let mut net = rc(pwl);
        net.elements[2] = ElementSpec::Resistor {
            id: "R2".into(),
            a: "out".into(),
            b: "0".into(),
            ohms: 1_000.0,
        };
        let r = run(&net, &p).unwrap();
        let after = |t: f64| r.time.iter().filter(|&&x| x > t).count();
        // The corners at 0.1, 0.11, 0.5 and 0.51 ms and the end at 1 ms.
        assert_eq!(after(1e-4 - 1e-12), 5, "{:?}", r.time);
        assert!((r.voltage_at("out", 3e-4).unwrap() - 0.5).abs() < 1e-12);
    }

    fn sine() -> Source {
        Source::Wave(Waveform::Sine {
            offset: 0.0,
            amplitude: 1.0,
            freq: 1e3,
            delay: 0.0,
            damping: 0.0,
            phase: 0.0,
        })
    }

    #[test]
    fn chunked_run_equals_one_shot() {
        let net = rc(sine());
        let p = TranParams {
            tstop: 3e-3,
            tstep: 1e-5,
            max_step: None,
            method: Method::Trapezoidal,
            tolerances: Tolerances::default(),
            start: Default::default(),
        };
        let whole = run(&net, &p).unwrap();
        let circuit = Circuit::compile(&net).unwrap();
        let mut tran = Transient::new(&circuit, &p).unwrap();
        let mut times = vec![0.0];
        let mut until = 0.0;
        while !tran.finished() {
            until += 1.7e-4;
            // Small point budgets too, so chunks also end mid-interval.
            tran.advance(&circuit, until, 7, &[], |t, _, _| {
                times.push(t);
                true
            })
            .unwrap();
        }
        assert_eq!(times, whole.time);
        let out = circuit.node_names.iter().position(|n| n == "out").unwrap();
        assert_eq!(
            tran.solution()[out],
            *whole.node_voltages["out"].last().unwrap()
        );
    }

    #[test]
    fn runs_open_ended() {
        let p = TranParams {
            tstop: f64::INFINITY,
            tstep: 1e-5,
            max_step: Some(1e-5),
            method: Method::Trapezoidal,
            tolerances: Tolerances::default(),
            start: Default::default(),
        };
        let circuit = Circuit::compile(&rc(sine())).unwrap();
        let mut tran = Transient::new(&circuit, &p).unwrap();
        tran.advance(&circuit, 2e-3, usize::MAX, &[], |_, _, _| true)
            .unwrap();
        // Chunk ends do not alter the step sequence, so the last step may pass `until`.
        assert!(tran.time() >= 2e-3 && tran.time() <= 2e-3 + 1e-5);
        assert!(!tran.finished());
        assert!(matches!(
            simulate(&circuit, &p),
            Err(EngineError::InvalidAnalysis(_))
        ));
    }

    #[test]
    fn reports_terminal_currents() {
        let p = TranParams {
            tstop: 1e-3,
            tstep: 1e-5,
            max_step: None,
            method: Method::Trapezoidal,
            tolerances: Tolerances::default(),
            start: Default::default(),
        };
        let circuit = Circuit::compile(&rc(sine())).unwrap();
        let mut tran = Transient::new(&circuit, &p).unwrap();
        let node = |n: &str| circuit.node_names.iter().position(|m| m == n).unwrap();
        let (vin, vout) = (node("in"), node("out"));
        let mut checked = 0;
        // Devices in netlist order: V1, R1, C1.
        tran.advance(&circuit, 1e-3, usize::MAX, &[0, 1, 2], |_, x, i| {
            let ir = (x[vin] - x[vout]) / 1_000.0;
            assert!((i[1][0] - ir).abs() < 1e-12 && (i[1][1] + ir).abs() < 1e-12);
            // KCL at `out`: what leaves R1 enters C1.
            assert!((i[1][1] + i[2][0]).abs() < 1e-9);
            // The source delivers the resistor current: it flows into its + terminal as -ir.
            assert!((i[0][0] + ir).abs() < 1e-9 && (i[0][0] + i[0][1]).abs() < 1e-15);
            checked += 1;
            true
        })
        .unwrap();
        assert!(checked > 50);
    }

    fn params(tstop: f64, tstep: f64, start: Start) -> TranParams {
        TranParams {
            tstop,
            tstep,
            max_step: None,
            method: Method::Trapezoidal,
            tolerances: Tolerances::default(),
            start,
        }
    }

    #[test]
    fn rc_powers_on_from_zero() {
        let net = rc(Source::Dc(1.0));
        // Operating point: the capacitor is charged already and stays so.
        let op = run(&net, &params(5e-3, 1e-5, Start::OperatingPoint)).unwrap();
        assert!(op.node_voltages["out"]
            .iter()
            .all(|v| (v - 1.0).abs() < 1e-9));
        // From zero: the source holds `in` at once, `out` charges from 0 V.
        let r = run(&net, &params(5e-3, 1e-5, Start::Zero)).unwrap();
        assert_eq!(r.time[0], 0.0);
        assert!((r.node_voltages["in"][0] - 1.0).abs() < 1e-12);
        assert!(r.node_voltages["out"][0].abs() < 1e-9);
        for &t in &[0.1e-3, 0.5e-3, 1e-3, 2e-3, 4e-3] {
            let exact = 1.0 - f64::exp(-t / 1e-3);
            let got = r.voltage_at("out", t).unwrap();
            assert!((got - exact).abs() < 2e-3, "t={t}: {got} vs {exact}");
        }
    }

    #[test]
    fn lc_tank_rings_from_zero() {
        // 1 V step into series L-C: `out` rings between 0 and 2 V at f0.
        let (l, c) = (1e-3, 1e-6);
        let net = Netlist {
            elements: vec![
                ElementSpec::VoltageSource {
                    id: "V1".into(),
                    pos: "in".into(),
                    neg: "0".into(),
                    volts: Source::Dc(1.0),
                },
                ElementSpec::Inductor {
                    id: "L1".into(),
                    a: "in".into(),
                    b: "out".into(),
                    henries: l,
                },
                ElementSpec::Capacitor {
                    id: "C1".into(),
                    a: "out".into(),
                    b: "0".into(),
                    farads: c,
                },
            ],
        };
        let op = run(&net, &params(1e-3, 1e-6, Start::OperatingPoint)).unwrap();
        assert!(op.node_voltages["out"]
            .iter()
            .all(|v| (v - 1.0).abs() < 1e-6));

        let r = run(&net, &params(1e-3, 1e-6, Start::Zero)).unwrap();
        let out = &r.node_voltages["out"];
        assert!(out[0].abs() < 1e-9 && r.branch_currents["L1"][0].abs() < 1e-9);
        let max = out.iter().copied().fold(f64::MIN, f64::max);
        assert!((max - 2.0).abs() < 0.02, "peak {max}");
        // Period from the upward crossings of 1 V (the first is at t = T/4).
        let ups: Vec<f64> = (1..r.time.len())
            .filter(|&k| out[k - 1] < 1.0 && out[k] >= 1.0)
            .map(|k| {
                let (t0, t1) = (r.time[k - 1], r.time[k]);
                t0 + (1.0 - out[k - 1]) / (out[k] - out[k - 1]) * (t1 - t0)
            })
            .collect();
        let period = (ups[ups.len() - 1] - ups[0]) / (ups.len() - 1) as f64;
        let exact = 2.0 * std::f64::consts::PI * (l * c).sqrt();
        assert!(
            ups.len() >= 4 && (period / exact - 1.0).abs() < 2e-3,
            "{period} vs {exact}"
        );
        assert!(
            (ups[0] - exact / 4.0).abs() < 0.01 * exact,
            "first {}",
            ups[0]
        );
    }

    #[test]
    fn rejects_bad_params() {
        let p = TranParams {
            tstop: -1.0,
            tstep: 1e-6,
            max_step: None,
            method: Method::Trapezoidal,
            tolerances: Tolerances::default(),
            start: Default::default(),
        };
        assert!(matches!(
            run(&rc(step()), &p),
            Err(EngineError::InvalidAnalysis(_))
        ));
    }
}
