import { expect } from "vitest";
import { after, at, average, Bench, edit, example, frequency, mean, net, run, simulates, solve } from "./sim";

/** Thermal voltage at 300 K (V). */
const VT = 0.02585;
/** 1N4148 preset: emission coefficient and series resistance. */
const N4148 = { n: 1.752, rs: 0.568 };

const max = (v: number[]) => Math.max(...v);
const min = (v: number[]) => Math.min(...v);

simulates("Diodes", {
  "half-wave-rectifier": () => {
    const r = run(example("half-wave-rectifier"), 0.1, 50e-6);
    const out = after(r, "out", 0.02);
    // 10 V peak less one 1N4007 drop (~0.66 V at 9 mA); nothing passes on the negative half.
    expect(max(out)).toBeGreaterThan(9.2);
    expect(max(out)).toBeLessThan(9.5);
    expect(min(out)).toBeGreaterThan(-0.01);
    // A half-wave average is Vpeak / π (≈ 2.97 V), a little less as the diode starts late.
    expect(average(r, "out", 0.02)).toBeGreaterThan(2.75);
    expect(average(r, "out", 0.02)).toBeLessThan(3.0);
  },

  "diode-forward-drop": () => {
    const s = example("diode-forward-drop");
    const at = (volts: number) => {
      const v = solve(edit(s, { V1: { volts } })).nodeVoltages;
      return { vd: v.vd, i: (volts - v.vd) / 470 };
    };
    const [lo, mid, hi] = [at(2), at(5), at(12)];
    expect(mid.vd).toBeGreaterThan(0.65);
    expect(mid.vd).toBeLessThan(0.72);
    expect(hi.i / lo.i).toBeGreaterThan(8);
    // Shockley: ΔV = n·VT·ln(I2 / I1) + RS·ΔI, about 0.11 V for this eightfold step.
    const dv = N4148.n * VT * Math.log(hi.i / lo.i) + N4148.rs * (hi.i - lo.i);
    expect(hi.vd - lo.vd).toBeCloseTo(dv, 2);
    expect(hi.vd - lo.vd).toBeLessThan(0.15);
  },

  "diode-direction": () => {
    const b = new Bench(example("diode-direction")).until(1e-3);
    expect(b.lit("LED1")).toBe(true);
    expect(b.current("LED1")).toBeGreaterThan(8e-3);
    // Reverse-biased D2 leaks nanoamps at most.
    expect(Math.abs(b.current("LED2"))).toBeLessThan(1e-6);
  },

  "led-colours": () => {
    const s = example("led-colours");
    const v = solve(s).nodeVoltages;
    const vf = [1, 2, 3, 4, 5].map((k) => v[net(s, `LED${k}`, "anode")]);
    // Red, yellow, green rise by about a tenth of a volt each; blue and white near 3 V.
    expect(vf[0]).toBeGreaterThan(1.65);
    expect(vf[0]).toBeLessThan(1.9);
    expect(vf[1] - vf[0]).toBeGreaterThan(0.05);
    expect(vf[2] - vf[1]).toBeGreaterThan(0.05);
    for (const k of [3, 4]) {
      expect(vf[k]).toBeGreaterThan(2.7);
      expect(vf[k]).toBeLessThan(3.2);
    }
  },

  "bridge-rectifier": () => {
    const r = run(example("bridge-rectifier"), 0.2, 20e-6);
    const v = after(r, "out", 0.16);
    expect(mean(v)).toBeGreaterThan(12.5);
    expect(mean(v)).toBeLessThan(14.2);
    const ripple = Math.max(...v) - Math.min(...v);
    expect(ripple).toBeGreaterThan(0.1);
    expect(ripple).toBeLessThan(0.5);
  },

  "two-diode-full-wave": () => {
    const r = run(example("two-diode-full-wave"), 0.2, 50e-6);
    // Two humps per 50 Hz cycle.
    const f = frequency(r, "out", 6, 0.04);
    expect(f).toBeGreaterThan(99);
    expect(f).toBeLessThan(101);
    // Each half of the winding gives 12 V peak, less one 1N4007 drop.
    const out = after(r, "out", 0.04);
    expect(max(out)).toBeGreaterThan(10.9);
    expect(max(out)).toBeLessThan(11.5);
    expect(min(out)).toBeGreaterThan(-0.05);
    // Full-wave average 2·Vpeak / π ≈ 7.2 V, a little less for the diodes' late start.
    expect(average(r, "out", 0.04)).toBeGreaterThan(6.6);
    expect(average(r, "out", 0.04)).toBeLessThan(7.3);
  },

  "zener-regulator": () => {
    const out = (volts: number) =>
      solve(edit(example("zener-regulator"), { V1: { volts } })).nodeVoltages.out;
    expect(out(12)).toBeGreaterThan(4.85);
    expect(out(12)).toBeLessThan(5.25);
    expect(out(15) - out(12)).toBeLessThan(0.15);
  },

  "diode-clipper": () => {
    const r = run(example("diode-clipper"), 4e-3, 5e-6);
    const out = after(r, "out", 1e-3);
    // Clipped at one 1N4148 drop (~0.65 V at 4 mA); the negative peak passes whole.
    expect(max(out)).toBeGreaterThan(0.6);
    expect(max(out)).toBeLessThan(0.75);
    expect(min(out)).toBeLessThan(-4.95);
  },

  "double-clipper": () => {
    const r = run(example("double-clipper"), 4e-3, 5e-6);
    const out = after(r, "out", 1e-3);
    // ±(2 V bias + one 1N4148 drop at ~3 mA).
    expect(max(out)).toBeGreaterThan(2.55);
    expect(max(out)).toBeLessThan(2.75);
    expect(min(out)).toBeLessThan(-2.55);
    expect(min(out)).toBeGreaterThan(-2.75);
  },

  "diode-clamper": () => {
    const r = run(example("diode-clamper"), 6e-3, 5e-6);
    const out = after(r, "out", 2e-3);
    // Shifted up by the 5 V peak less a diode drop: about −0.6 V to +9.4 V.
    expect(min(out)).toBeGreaterThan(-0.75);
    expect(min(out)).toBeLessThan(-0.3);
    expect(max(out)).toBeGreaterThan(9.1);
    expect(max(out)).toBeLessThan(9.7);
    expect(max(out) - min(out)).toBeCloseTo(10, 0);
  },

  "voltage-doubler": () => {
    const r = run(example("voltage-doubler"), 1, 200e-6);
    // Builds up over several cycles to 2·10 V less two 1N4007 drops and the load's droop.
    expect(at(r, "out", 0.03)).toBeLessThan(13);
    const settled = average(r, "out", 0.8);
    expect(settled).toBeGreaterThan(17.8);
    expect(settled).toBeLessThan(19);
  },

  "diode-or-gate": () => {
    const s = example("diode-or-gate");
    for (const [a, b] of [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ]) {
      const bench = new Bench(edit(s, { S1: { closed: a }, S2: { closed: b } })).until(1e-3);
      expect(bench.lit("LED1"), `a=${a} b=${b}`).toBe(Boolean(a || b));
      // Y = 5 V less one diode drop when either input is high.
      if (a || b) expect(Math.abs(bench.v("y") - 4.32)).toBeLessThan(0.1);
      else expect(bench.v("y")).toBeLessThan(0.05);
    }
  },

  "reverse-polarity-guard": () => {
    const s = example("reverse-polarity-guard");
    const load = (on: number) => solve(edit(s, { S1: { on } })).nodeVoltages.load;
    // 9 V less one 1N4007 drop at ~10 mA.
    expect(load(0)).toBeGreaterThan(8.2);
    expect(load(0)).toBeLessThan(8.5);
    // Reversed, only D1's leakage (IS ≈ 7 nA) flows, into the voltmeter's 10 MΩ: about −70 mV.
    expect(load(1)).toBeLessThan(0);
    expect(load(1)).toBeGreaterThan(-7.03e-9 * 10e6 * 1.2);
    expect(new Bench(s).until(1e-3).lit("LED1")).toBe(true);
  },
});
