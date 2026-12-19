import { expect } from "vitest";
import type { TranResult } from "@/engine/protocol";
import {
  after,
  amplitude,
  at,
  average,
  edit,
  example,
  net,
  period,
  rises,
  falls,
  run,
  simulates,
  solve,
} from "./sim";

/** Time of the largest sample of `name` from `t0` on. */
function peakTime(r: TranResult, name: string, t0: number): number {
  const v = after(r, name, t0);
  return r.time.filter((t) => t >= t0)[v.indexOf(Math.max(...v))];
}

/** How far (s) `b`'s peak trails `a`'s, folded into ±T/2 (negative: `b` leads). */
const lag = (r: TranResult, a: string, b: string, t0: number, T: number) =>
  ((((peakTime(r, b, t0) - peakTime(r, a, t0) + T / 2) % T) + T) % T) - T / 2;

/** |H| of a complex ratio given as [re, im] numerator and denominator. */
const mag = ([a, b]: number[], [c, d]: number[]) => Math.hypot(a, b) / Math.hypot(c, d);

simulates("RLC", {
  "rc-time-constant": () => {
    const r = run(example("rc-time-constant"), 7e-3, 10e-6);
    // One time constant after each edge: 63 % of the step.
    expect(at(r, "cap", 1e-3)).toBeCloseTo(5 * (1 - Math.exp(-1)), 1);
    expect(at(r, "cap", 6e-3)).toBeCloseTo(5 * (1 - Math.exp(-5)) * Math.exp(-1), 1);
  },

  "rc-lowpass": () => {
    const r = run(example("rc-lowpass"), 5e-3, 2e-6);
    const fc = 1 / (2 * Math.PI * 1.6e3 * 100e-9);
    const gain = 1 / Math.hypot(1, 1e3 / fc);
    expect(amplitude(after(r, "out", 3e-3))).toBeCloseTo(gain, 2);
    // Phase lag atan(f / fc), about 45°: the output peaks about 1/8 period later.
    expect(lag(r, "in", "out", 3e-3, 1e-3)).toBeCloseTo(Math.atan(1e3 / fc) / (2 * Math.PI * 1e3), 5);
  },

  "capacitor-sizes": () => {
    const r = run(example("capacitor-sizes"), 0.3, 1e-4);
    // After one RC (1 kΩ × C) each capacitor is at 63 % of 5 V.
    const v63 = 5 * (1 - Math.exp(-1));
    expect(at(r, "c10", 10e-3)).toBeCloseTo(v63, 1);
    expect(at(r, "c47", 47e-3)).toBeCloseTo(v63, 1);
    expect(at(r, "c100", 100e-3)).toBeCloseTo(v63, 1);
    // At 10 ms the bigger ones lag behind: 5(1 − e^(−10/47)) and 5(1 − e^(−10/100)).
    expect(at(r, "c47", 10e-3)).toBeCloseTo(5 * (1 - Math.exp(-10 / 47)), 1);
    expect(at(r, "c100", 10e-3)).toBeCloseTo(5 * (1 - Math.exp(-0.1)), 1);
  },

  "rl-circuit": () => {
    const r = run(example("rl-circuit"), 7e-3, 10e-6);
    // L / R = 1 ms: the current (vr / 100 Ω) reaches 63 % after 1 ms, and falls to 37 % 1 ms after the step ends.
    expect(at(r, "vr", 1e-3)).toBeCloseTo(5 * (1 - Math.exp(-1)), 1);
    expect(at(r, "vr", 6e-3)).toBeCloseTo(5 * (1 - Math.exp(-5)) * Math.exp(-1), 1);
  },

  "rc-highpass": () => {
    const s = example("rc-highpass");
    const fc = 1 / (2 * Math.PI * 10e3 * 100e-9);
    const gain = (f: number) => f / fc / Math.hypot(1, f / fc);
    const r = run(s, 40e-3, 10e-6);
    expect(amplitude(after(r, "out", 20e-3))).toBeCloseTo(gain(100), 2);
    // The output leads by atan(fc / f), about 58°: its peak comes that much earlier.
    expect(-lag(r, "in", "out", 20e-3, 10e-3)).toBeCloseTo(Math.atan(fc / 100) / (2 * Math.PI * 100), 4);
    const r1k = run(edit(s, { FG1: { freq: 1e3 } }), 10e-3, 2e-6);
    expect(amplitude(after(r1k, "out", 6e-3))).toBeCloseTo(gain(1e3), 2);
  },

  "rc-integrator": () => {
    const r = run(example("rc-integrator"), 12e-3, 1e-6);
    // ±5 V square, period T = 0.2 ms, RC = 1 ms: in steady state a triangle of
    // peak 5·tanh(T / 4RC) about zero, with slopes of nearly ±5 V / RC.
    expect(amplitude(after(r, "out", 10e-3))).toBeCloseTo(5 * Math.tanh(0.2e-3 / 4e-3), 2);
    expect(average(r, "out", 10e-3)).toBeCloseTo(0, 2);
  },

  "rc-differentiator": () => {
    const r = run(example("rc-differentiator"), 6e-3, 1e-6);
    const tau = 10e3 * 10e-9;
    // Each edge passes whole (±5 V) and decays with RC = 0.1 ms: 5/e one RC later.
    const up = rises(r, "in", 2.5, 2e-3)[0];
    const down = falls(r, "in", 2.5, 2e-3)[0];
    expect(at(r, "out", up + tau)).toBeCloseTo(5 * Math.exp(-1), 1);
    expect(at(r, "out", down + tau)).toBeCloseTo(-5 * Math.exp(-1), 1);
    const out = after(r, "out", 2e-3);
    expect(Math.max(...out)).toBeCloseTo(5, 0);
    expect(Math.min(...out)).toBeCloseTo(-5, 0);
    // Between edges (10 RC) nothing is left.
    expect(Math.abs(at(r, "out", up + 0.95e-3))).toBeLessThan(0.01);
  },

  "two-stage-rc-filter": () => {
    const s = example("two-stage-rc-filter");
    const r = run(s, 3e-3, 1e-6);
    const w = 2 * Math.PI * 5e3;
    const [r1, c1, r2, c2] = [1e3, 100e-9, 10e3, 10e-9];
    // Ladder: out / in = 1 / (1 − ω²R1C1R2C2 + jω(R1C1 + R2C2 + R1C2)); mid = out (1 + jωR2C2).
    const den = [1 - w * w * r1 * c1 * r2 * c2, w * (r1 * c1 + r2 * c2 + r1 * c2)];
    const out = mag([1, 0], den);
    expect(amplitude(after(r, "out", 2e-3))).toBeCloseTo(out, 2);
    expect(amplitude(after(r, "mid", 2e-3))).toBeCloseTo(out * Math.hypot(1, w * r2 * c2), 2);
  },

  "capacitive-divider": () => {
    const s = example("capacitive-divider");
    for (const freq of [1e3, 10e3]) {
      const dt = 1 / freq / 200;
      const r = run(edit(s, { FG1: { freq } }), 3e-3, dt);
      // C1 / (C1 + C2) of 10 V; R1 (1 MΩ) is over 1000 times C2's reactance.
      expect(amplitude(after(r, "out", 1e-3))).toBeCloseTo((10 * 100) / 320, 2);
      // In phase: the peaks agree within one sample (1.8°).
      expect(Math.abs(lag(r, "in", "out", 1e-3, 1 / freq))).toBeLessThanOrEqual(dt * 1.001);
    }
  },

  "rlc-bandpass": () => {
    const s = example("rlc-bandpass");
    const [l, c, rl] = [10e-3, 100e-9, 100];
    const f0 = 1 / (2 * Math.PI * Math.sqrt(l * c));
    const q = Math.sqrt(l / c) / rl;
    const gain = (f: number) => 1 / Math.hypot(1, q * (f / f0 - f0 / f));
    // Envelope settles with 2L / R = 0.2 ms: measure after 15 of those.
    for (const freq of [5e3, 2.5e3]) {
      const r = run(edit(s, { FG1: { freq } }), 4e-3, 1e-6);
      expect(amplitude(after(r, "out", 3e-3))).toBeCloseTo(gain(freq), 2);
    }
    expect(gain(2.5e3)).toBeLessThan(0.25);
  },

  "transformer-step-down": () => {
    const r = run(example("transformer-step-down"), 60e-3, 20e-6);
    // 325 V × 0.05; winding resistance and k = 0.999 lose well under 1 %.
    const sec = amplitude(after(r, "sec", 20e-3));
    expect(Math.abs(sec / (325 * 0.05) - 1)).toBeLessThan(0.01);
    expect(sec / Math.SQRT2).toBeCloseTo(11.5, 0);
  },

  "transformer-step-up": () => {
    const r = run(example("transformer-step-up"), 60e-3, 20e-6);
    const sec = amplitude(after(r, "sec", 20e-3));
    // 100 V less the windings' default resistance (6.3 Ω primary, 628 Ω secondary, Q = 50
    // at 50 Hz) with the 314 Ω magnetising reactance: 88.8 V by the T equivalent circuit.
    expect(Math.abs(sec / 88.8 - 1)).toBeLessThan(0.01);
  },

  "wheatstone-bridge": () => {
    const s = example("wheatstone-bridge");
    const bridge = (position: number) => {
      const v = solve(edit(s, { RV1: { position } })).nodeVoltages;
      return v[net(s, "R1", 2)] - v[net(s, "R2", 2)];
    };
    // Balanced when RV1 (position × 10 kΩ) equals R3 = 4.7 kΩ.
    expect(bridge(0.47)).toBeCloseTo(0, 6);
    // At half way: 10 V × (4.7/14.7 − 5/15), about −0.136 V (the meter's 10 MΩ changes it by under 0.1 %).
    expect(bridge(0.5)).toBeCloseTo(10 * (4.7 / 14.7 - 5 / 15), 3);
  },

  "rlc-ringing": () => {
    const s = example("rlc-ringing");
    const [rs, l, c] = [22, 10e-3, 1e-6];
    const alpha = rs / (2 * l);
    const wd = Math.sqrt(1 / (l * c) - alpha * alpha);
    const r = run(s, 4e-3, 1e-6);
    // Underdamped step response: first peak 5(1 + e^(−απ/ωd)) at t = π/ωd, ringing at ωd / 2π.
    expect(Math.max(...after(r, "cap", 0)) / (5 * (1 + Math.exp((-alpha * Math.PI) / wd)))).toBeCloseTo(1, 2);
    expect(peakTime(r, "cap", 0)).toBeCloseTo(Math.PI / wd, 5);
    expect(1 / period(rises(r, "cap", 5))).toBeCloseTo(wd / (2 * Math.PI), -1);
    // Critically damped (R = 2√(L/C) = 200 Ω): no overshoot.
    const crit = run(edit(s, { R1: { ohms: 200 } }), 4e-3, 1e-6);
    expect(Math.max(...after(crit, "cap", 0))).toBeLessThan(5.001);
  },
});
