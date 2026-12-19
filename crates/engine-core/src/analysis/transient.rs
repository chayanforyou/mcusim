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

use super::newton::{Env, Failure, Newton, Workspace};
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
    let mut m = crate::digital::Mixed::new(netlist, params)?;
    let mut out = Recorder::new(m.circuit());
    out.push(0.0, m.transient().solution());
    let mut overflow = false;
    m.advance(params.tstop, usize::MAX, &[], |t, x, _| {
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
pub fn simulate(circuit: &Circuit, p: &TranParams) -> Result<TranResult, EngineError> {
    if !p.tstop.is_finite() {
        return Err(EngineError::InvalidAnalysis("tstop must be finite".into()));
    }
    let mut tran = Transient::new(circuit, p)?;
    let mut out = Recorder::new(circuit);
    out.push(0.0, tran.solution());
    let mut overflow = false;
    tran.advance(circuit, p.tstop, usize::MAX, &[], |t, x, _| {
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
    p: TranParams,
    hmax: f64,
    hmin: f64,
    states: States,
    x: Vec<f64>,
    /// Accepted points for the predictor, newest last.
    hist: Vec<Point>,
    t: f64,
    h: f64,
    h_prev: f64,
    after_break: bool,
    /// Role of each unknown in the truncation-error check.
    kinds: Vec<UnknownKind>,
    /// Terminal currents of every device at the last point of the latest `advance`.
    snapshot: Vec<Vec<f64>>,
    /// Extra breakpoints set from outside (digital events), ascending.
    stops: Vec<f64>,
    /// Newton buffers and LU ordering, kept from one `advance` to the next.
    ws: Workspace,
}

/// What the sink passed to [`Transient::advance`] receives per accepted point:
/// time, solution, and the terminal currents of the probed devices.
pub type Probes<'a> = &'a [Vec<f64>];

impl Transient {
    /// Solve the t = 0 point (see [`Start`]) and get ready to step.
    /// `tstop` may be infinite for an open-ended run (then `max_step` or
    /// `tstep` bounds the step).
    pub fn new(circuit: &Circuit, p: &TranParams) -> Result<Self, EngineError> {
        let tstop = p.tstop;
        if !(tstop > 0.0 && p.tstep.is_finite() && p.tstep > 0.0) {
            return Err(EngineError::InvalidAnalysis(
                "tstop and tstep must be > 0".into(),
            ));
        }
        let hmax = p.max_step.unwrap_or(p.tstep.min(tstop / 50.0)).min(tstop);
        if !(hmax > 0.0 && hmax.is_finite()) {
            return Err(EngineError::InvalidAnalysis("max step must be > 0".into()));
        }
        let hmin = if tstop.is_finite() {
            tstop * 1e-14
        } else {
            hmax * 1e-12
        };

        let mut newton = Newton::new(circuit, p.tolerances);
        let mut states = circuit.new_states();
        let x = initial_point(&mut newton, &mut states, p.start, hmin)?;
        let h = hmax.min(p.tstep) / 10.0;
        let first = Point {
            t: 0.0,
            x: x.clone(),
            q: states.hist[0].clone(),
        };
        Ok(Self {
            p: *p,
            hmax,
            hmin,
            states,
            hist: vec![first],
            kinds: circuit.unknown_kinds(),
            x,
            t: 0.0,
            h,
            h_prev: h,
            after_break: true,
            snapshot: Vec::new(),
            stops: Vec::new(),
            ws: newton.into_workspace(),
        })
    }

    /// Solve the t = 0 point again with the present inputs (after setting
    /// them from that point itself, as a digital part does). Only before
    /// the first step.
    pub fn resettle(&mut self, circuit: &Circuit) -> Result<(), EngineError> {
        assert!(self.t == 0.0, "resettle only before the first step");
        let ws = std::mem::take(&mut self.ws);
        let mut newton = Newton::reuse(circuit, self.p.tolerances, ws);
        let x = initial_point(&mut newton, &mut self.states, self.p.start, self.hmin);
        self.ws = newton.into_workspace();
        self.x = x?;
        self.hist = vec![Point {
            t: 0.0,
            x: self.x.clone(),
            q: self.states.hist[0].clone(),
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
    pub fn set_device_input(&mut self, circuit: &Circuit, slot: usize, value: f64) {
        if circuit.set_input(&mut self.states, slot, value, self.t) {
            self.discontinuity();
        }
    }

    /// Make the time steps land exactly on `t` (when it is in the future).
    pub fn add_breakpoint(&mut self, t: f64) {
        if t > self.t && t.is_finite() {
            let at = self.stops.partition_point(|&s| s < t);
            if self.stops.get(at) != Some(&t) {
                self.stops.insert(at, t);
            }
        }
    }

    /// Restart the step sequence at the present point: what drives the
    /// circuit just changed, so history does not predict what follows.
    fn discontinuity(&mut self) {
        let last = self.hist.pop();
        self.hist.clear();
        self.hist.extend(last);
        self.after_break = true;
        self.h = self.h.min(self.hmax / 10.0).max(self.hmin * 10.0);
    }

    /// Earliest breakpoint after `t`: devices' and external ones.
    fn next_breakpoint(&self, circuit: &Circuit, t: f64) -> f64 {
        let external = self
            .stops
            .iter()
            .copied()
            .find(|&s| s > t * (1.0 + 1e-15) + 1e-30);
        let device = circuit.next_breakpoint(t, &self.states);
        [external, device, Some(self.p.tstop)]
            .into_iter()
            .flatten()
            .fold(f64::INFINITY, f64::min)
    }

    /// Time of the last accepted point.
    pub fn time(&self) -> f64 {
        self.t
    }

    /// Solution at the last accepted point.
    pub fn solution(&self) -> &[f64] {
        &self.x
    }

    /// Terminal currents of every device (netlist order) at the last point
    /// accepted by the latest [`advance`](Self::advance); empty before that.
    pub fn device_currents(&self) -> &[Vec<f64>] {
        &self.snapshot
    }

    /// True once `tstop` has been reached.
    pub fn finished(&self) -> bool {
        self.t >= self.p.tstop * (1.0 - 1e-12)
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
        let ws = std::mem::take(&mut self.ws);
        let mut newton = Newton::reuse(circuit, self.p.tolerances, ws);
        let result = self.step(&mut newton, until, max_points, probes, sink);
        self.ws = newton.into_workspace();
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
        let p = self.p;
        let until = until.min(p.tstop);
        let mut accepted = 0;
        // The last step at this time point that converged and failed the
        // node-voltage check alone, and whether to take it as a jump.
        let mut voltage_only: Option<f64> = None;
        let mut take_jump = false;

        while self.t < until * (1.0 - 1e-12) && accepted < max_points {
            let t = self.t;
            let bp = self.next_breakpoint(circuit, t);
            let mut h = self.h.min(self.hmax);
            // Land exactly on the breakpoint; avoid leaving a sliver before it.
            let hits_break = t + h >= bp - 0.01 * h;
            if hits_break {
                h = bp - t;
            }
            let t_new = if hits_break { bp } else { t + h };

            let integration = match (self.after_break, p.method) {
                (true, _) => Integration::BackwardEuler { h },
                (false, Method::Trapezoidal) => Integration::Trapezoidal { h },
                (false, Method::Gear2) => Integration::Gear2 { h, h1: self.h_prev },
            };
            let env = Env {
                mode: Mode::Transient,
                time: t_new,
                integration: Some(integration),
                source_scale: 1.0,
                node_gmin: 0.0,
            };

            let weights = predictor_weights(&self.hist, t_new);
            let predicted = weights.map(|w| extrapolate(&self.hist, w, |p| &p.x));
            let mut x_new = predicted.clone().unwrap_or_else(|| self.x.clone());
            self.states.restore();
            // A singular step is retried shorter too, like one that does not
            // converge: it may be singular at this step size only (a larger
            // C/h conditions the matrix).
            if let Err(f) = newton.solve(&mut x_new, &mut self.states, &env, MAX_ITER) {
                if h / 8.0 >= self.hmin {
                    self.h = h / 8.0;
                    continue;
                }
                // Last resort at the smallest step: gmin stepping from the
                // last accepted point. Without capacitance (no C/h on the
                // diagonal) an iterate that puts many high-gain stages in
                // their linear region at once, as a predictor across a jump
                // does, gives a Jacobian too ill-conditioned for f64; the
                // shunts cure that as in the operating point.
                x_new.clone_from(&self.x);
                self.states.restore();
                if newton
                    .stepping(&mut x_new, &mut self.states, &env, MAX_ITER)
                    .is_err()
                {
                    // A shorter step converged and failed on voltages alone:
                    // a jump (see below) that Newton cannot follow at these
                    // tiny steps. Take that step instead of giving up.
                    if let Some(hj) = voltage_only.take() {
                        self.h = hj;
                        take_jump = true;
                        continue;
                    }
                    return Err(match f {
                        Failure::Singular => EngineError::SingularMatrix,
                        Failure::NoConvergence => EngineError::NoConvergence { time: t },
                    });
                }
            }

            // Truncation-error check (needs a quadratic predictor and a 2nd-order step).
            let mut factor = 2.0;
            // Set when a node-voltage jump is accepted at the smallest step.
            let mut jump = false;
            if let (Some(xp), false) = (&predicted, self.after_break) {
                let c = match p.method {
                    Method::Trapezoidal => 1.0 / 13.0,
                    Method::Gear2 => 2.0 / 11.0,
                };
                let tol = &p.tolerances;
                // Node voltages. Branch currents are not checked: an
                // inductor's is covered by its flux below, whose tolerance
                // follows the winding's whole flux. Checked on its own
                // against ABSTOL, an idle winding's nanoamp ringing with the
                // diode capacitances (real, but microvolts) held the step
                // at tens of nanoseconds.
                let mut by_voltage = 0.0_f64;
                for ((&xc, &xpi), kind) in x_new.iter().zip(xp).zip(&self.kinds) {
                    if *kind == UnknownKind::Voltage {
                        let allowed = TRTOL * (tol.reltol * xc.abs().max(xpi.abs()) + tol.vntol);
                        by_voltage = by_voltage.max(c * (xc - xpi).abs() / allowed);
                    }
                }
                // Charges and fluxes, with SPICE's tolerance: relative to the
                // charge itself or to the current it carries over the step.
                // Shares of one total (the mutual fluxes coupled into an
                // inductor) are summed first, as SPICE keeps a winding's flux:
                // [charge, previous charge, predicted, current, previous current].
                let weights = weights.unwrap_or_default();
                let qp = extrapolate(&self.hist, weights, |p| &p.q);
                let st = &self.states;
                let mut totals = vec![[0.0; 5]; st.now.len()];
                for (i, total) in st.integrated.iter().enumerate() {
                    if let Some(g) = *total {
                        let share = [
                            st.now[i],
                            st.hist[0][i],
                            qp[i],
                            st.now[i + 1],
                            st.hist[0][i + 1],
                        ];
                        totals[g].iter_mut().zip(share).for_each(|(t, s)| *t += s);
                    }
                }
                let by_state = (0..st.now.len())
                    .filter(|&i| st.integrated[i] == Some(i))
                    .map(|i| {
                        let [q, q1, qp, dq, dq1] = totals[i];
                        let current = dq.abs().max(dq1.abs());
                        let by_current = (tol.reltol * current + tol.abstol) * h;
                        let by_charge = tol.reltol * q.abs().max(q1.abs()).max(CHGTOL);
                        c * (q - qp).abs() / (TRTOL * by_current.max(by_charge))
                    })
                    .fold(0.0, f64::max);
                let ratio = by_voltage.max(by_state);
                factor = if ratio > 0.0 {
                    (0.9 * ratio.powf(-1.0 / 3.0)).clamp(0.25, 2.0)
                } else {
                    2.0
                };
                if ratio > 1.0 {
                    if h * factor >= self.hmin && !(take_jump && by_state <= 1.0) {
                        voltage_only = (by_state <= 1.0).then_some(h);
                        self.h = h * factor;
                        continue;
                    }
                    // Only the node-voltage check (an addition to SPICE's,
                    // which checks charges and fluxes alone) still fails at
                    // the smallest step: the voltages jump with no charge to
                    // slow them, e.g. a chain of inverters without
                    // capacitance, whose cascaded gain makes its output an
                    // algebraic step in time narrower than `hmin`, or a 555's
                    // output stage snapping over. No step resolves that and
                    // the charges carry no error, so take the step and
                    // restart as after a breakpoint. The same holds at the
                    // smallest step at which Newton still converges.
                    if by_state > 1.0 {
                        return Err(EngineError::TimestepTooSmall { time: t });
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
            let go = sink(t_new, &x_new, &currents);
            let last = !go || t_new >= until * (1.0 - 1e-12) || accepted + 1 >= max_points;
            if last {
                self.snapshot = (0..circuit.devices.len())
                    .map(|d| newton.terminal_currents(d, &x_new, &mut self.states, &env))
                    .collect();
            }

            // Accept.
            voltage_only = None;
            take_jump = false;
            self.h_prev = t_new - t;
            self.t = t_new;
            self.x = x_new;
            self.states.accept();
            accepted += 1;
            if hits_break || jump {
                // Derivatives may jump here: restart the predictor and use
                // backward Euler once, with a step of at most a tenth of the
                // gap to the next breakpoint (SPICE's rule), so a fast edge
                // is never crossed in one unchecked step.
                self.hist.clear();
                self.after_break = true;
                let gap = self.next_breakpoint(circuit, self.t) - self.t;
                self.h = self
                    .h_prev
                    .min(self.hmax / 10.0)
                    .min(gap / 10.0)
                    .max(self.hmin * 10.0);
            } else {
                self.after_break = false;
                self.h = self.h_prev * factor;
            }
            self.hist.push(Point {
                t: self.t,
                x: self.x.clone(),
                q: self.states.hist[0].clone(),
            });
            if self.hist.len() > 3 {
                self.hist.remove(0);
            }
            let first_future = self.stops.partition_point(|&s| s <= self.t);
            self.stops.drain(..first_future);
            // Devices that follow the solution (relays) may switch here.
            if circuit.after_step(&self.x, &mut self.states) {
                self.discontinuity();
            }
            if !go {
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
    hmin: f64,
) -> Result<Vec<f64>, EngineError> {
    let x = match start {
        Start::OperatingPoint => {
            super::dc::settled_operating_point(newton.circuit, newton, states)?
        }
        Start::Zero => power_on(newton, states, hmin)?,
    };
    states.accept();
    states.accept();
    Ok(x)
}

/// The consistent t = 0+ point of a circuit switched on from rest: one
/// backward-Euler step of length `h` (the run's smallest step) from an
/// all-zero state. Its companion models make every capacitor a stiff 0 V
/// source (C/h) and every inductor a 0 A source (L/h), while sources,
/// resistors and nonlinear devices are solved exactly at t = 0. This is the
/// usual UIC-style initialisation without a separate device mode; the
/// error, a charge of about h/τ of its final value, is negligible. Device
/// states (junction voltages, charges, the 555 latch) start from 0; device
/// inputs (switches, digital drivers) keep their power-on values.
fn power_on(newton: &mut Newton<'_>, states: &mut States, h: f64) -> Result<Vec<f64>, EngineError> {
    states.now.fill(0.0);
    states.hist.iter_mut().for_each(|v| v.fill(0.0));
    let env = Env {
        mode: Mode::Transient,
        time: 0.0,
        integration: Some(Integration::BackwardEuler { h }),
        source_scale: 1.0,
        node_gmin: 0.0,
    };
    let mut x = vec![0.0; newton.circuit.unknown_count()];
    if let Err(f) = newton.solve(&mut x, states, &env, MAX_ITER) {
        x.fill(0.0);
        states.restore();
        newton
            .stepping(&mut x, states, &env, MAX_ITER)
            .map_err(|_| match f {
                Failure::Singular => EngineError::SingularMatrix,
                Failure::NoConvergence => EngineError::NoConvergence { time: 0.0 },
            })?;
    }
    Ok(x)
}

/// An accepted time point: solution and device states.
#[derive(Debug, Clone)]
struct Point {
    t: f64,
    x: Vec<f64>,
    q: Vec<f64>,
}

/// Lagrange weights for quadratic extrapolation to `t` through the last
/// three accepted points (`None` until there are three).
fn predictor_weights(hist: &[Point], t: f64) -> Option<[f64; 3]> {
    let [t0, t1, t2] = [hist.first()?.t, hist.get(1)?.t, hist.get(2)?.t];
    Some([
        (t - t1) * (t - t2) / ((t0 - t1) * (t0 - t2)),
        (t - t0) * (t - t2) / ((t1 - t0) * (t1 - t2)),
        (t - t0) * (t - t1) / ((t2 - t0) * (t2 - t1)),
    ])
}

/// Apply predictor weights to one field of the history.
fn extrapolate(hist: &[Point], w: [f64; 3], field: impl Fn(&Point) -> &Vec<f64>) -> Vec<f64> {
    let [a, b, c] = [&hist[0], &hist[1], &hist[2]].map(field);
    a.iter()
        .zip(b)
        .zip(c)
        .map(|((a, b), c)| w[0] * a + w[1] * b + w[2] * c)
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
