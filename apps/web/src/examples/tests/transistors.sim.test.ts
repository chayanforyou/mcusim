import { expect } from "vitest";
import type { Schematic } from "@/editor/model";
import {
  after,
  amplitude,
  Bench,
  duty,
  edit,
  example,
  frequency,
  logic,
  mean,
  net,
  run,
  simulates,
  solve,
} from "./sim";

/** The circuit `id` with `changes`, run for 1 ms so its currents can be read. */
const bench = (id: string, changes: Record<string, Record<string, number>> = {}) =>
  new Bench(edit(example(id), changes)).until(1e-3);

/** Small-signal gain and phase check of an amplifier example with nets "in" and "out". */
function gain(s: Schematic, t0 = 4e-3) {
  const r = run(s, t0 + 4e-3, 5e-6);
  const [vin, vout] = [after(r, "in", t0), after(r, "out", t0)];
  const k = vin.indexOf(Math.max(...vin));
  return { gain: amplitude(vout) / amplitude(vin), atInputPeak: (vout[k] - mean(vout)) / amplitude(vout) };
}

simulates("Transistors", {
  "npn-led-driver": () => {
    const on = bench("npn-led-driver", { S1: { closed: 1 } });
    expect(on.lit("LED1")).toBe(true);
    // Base: (5 − 0.7) V / 10 kΩ less what R2 takes ≈ 0.42 mA; LED: (5 − 1.8 − 0.1) V / 330 Ω ≈ 9.4 mA.
    expect(on.current("Q1", 2)).toBeCloseTo(0.42e-3, 4);
    expect(on.current("LED1")).toBeGreaterThan(9e-3);
    expect(on.current("LED1")).toBeLessThan(10e-3);
    expect(bench("npn-led-driver").current("LED1")).toBeLessThan(1e-6);
  },

  "pnp-high-side-switch": () => {
    expect(bench("pnp-high-side-switch", { S1: { closed: 1 } }).current("LED1")).toBeGreaterThan(8.5e-3);
    expect(bench("pnp-high-side-switch").current("LED1")).toBeLessThan(1e-6);
  },

  "common-emitter": () => {
    const { gain: g, atInputPeak } = gain(example("common-emitter"));
    // RC / RE = 4.7, a little less for re ≈ 26 mV / 1.1 mA.
    expect(g).toBeGreaterThan(4);
    expect(g).toBeLessThan(5);
    // Inverted: the output is at its lowest when the input peaks.
    expect(atInputPeak).toBeLessThan(-0.8);
  },

  "emitter-follower": () => {
    const { gain: g, atInputPeak } = gain(example("emitter-follower"));
    // RE ∥ RL = 500 Ω against re ≈ 26 mV / 5.3 mA ≈ 5 Ω: gain ≈ 0.99.
    expect(g).toBeGreaterThan(0.95);
    expect(g).toBeLessThan(1);
    expect(atInputPeak).toBeGreaterThan(0.9);
  },

  "darlington-touch-switch": () => {
    const on = bench("darlington-touch-switch", { S1: { pressed: 1 } });
    // About 7 µA through the 1 MΩ "skin" controls (9 − 1.8 − 0.8) V / 470 Ω ≈ 14 mA.
    expect(on.current("R1")).toBeLessThan(8e-6);
    expect(on.current("LED1")).toBeGreaterThan(12e-3);
    expect(on.current("LED1") / on.current("R1")).toBeGreaterThan(1000);
    expect(bench("darlington-touch-switch").lit("LED1")).toBe(false);
  },

  "current-mirror": () => {
    const s = example("current-mirror");
    // 2N3904 preset: BF 416.4, VAF 74.03 V.
    const [bf, vaf] = [416.4, 74.03];
    const out = (position: number) => {
      const { nodeVoltages: v, branchCurrents: i } = solve(edit(s, { RV1: { position } }));
      const [vbe, vce] = [v[net(s, "Q1", "collector")], v[net(s, "Q2", "collector")]];
      // Ideal mirror less two base currents, with Q2's Early effect.
      const expected = (i.AM1 * (1 + vce / vaf)) / (1 + vbe / vaf) / (1 + 2 / bf);
      expect(Math.abs(i.AM2 / expected - 1)).toBeLessThan(0.02);
      return i;
    };
    const [light, heavy] = [out(0.2), out(0.8)];
    // R1 sets (12 − 0.65) V / 10 kΩ ≈ 1.13 mA.
    expect(light.AM1).toBeCloseTo(1.13e-3, 4);
    expect(heavy.AM2 / heavy.AM1).toBeCloseTo(1, 1);
    expect(light.AM2 / heavy.AM2).toBeLessThan(1.1);
  },

  "constant-current-led": () => {
    const s = example("constant-current-led");
    const current = (volts: number) => solve(edit(s, { V1: { volts } })).nodeVoltages.sense / 33;
    // One VBE (≈ 0.66 V) across 33 Ω.
    expect(current(12)).toBeGreaterThan(19e-3);
    expect(current(12)).toBeLessThan(21e-3);
    expect(current(24) / current(12)).toBeLessThan(1.05);
  },

  "mosfet-switch": () => {
    const on = bench("mosfet-switch", { S1: { closed: 1 } });
    expect(on.lit("LED1")).toBe(true);
    // The gate draws nothing, so the full 5 V reaches it.
    expect(Math.abs(on.current("Q1", 2))).toBeLessThan(1e-9);
    expect(on.pinV("Q1", "gate")).toBeGreaterThan(4.99);
    expect(bench("mosfet-switch").current("LED1")).toBeLessThan(1e-6);
  },

  "p-mosfet-high-side": () => {
    const on = bench("p-mosfet-high-side", { S1: { closed: 1 } });
    expect(on.v("gate")).toBeLessThan(0.2);
    expect(on.v("out")).toBeGreaterThan(11.9);
    expect(on.lit("LED1")).toBe(true);
    const off = bench("p-mosfet-high-side");
    expect(off.v("gate")).toBeGreaterThan(11.9);
    expect(off.current("LED1")).toBeLessThan(1e-6);
  },

  "jfet-current-limiter": () => {
    const s = example("jfet-current-limiter");
    // 2N5457 preset: BETA, |VTO|, LAMBDA and its 1 Ω internal source resistance.
    const [beta, vp, lambda, rs] = [1.125e-3, 1.372, 2.3e-3, 100 + 1];
    const check = (volts: number) => {
      const { nodeVoltages: v, branchCurrents: i } = solve(edit(s, { V1: { volts } }));
      const vds = v[net(s, "J1", "drain")] - v[net(s, "J1", "source")];
      // Saturation with self bias: I = β (VP − I·RS)² (1 + λ·VDS), solved by iteration.
      let id = 1e-3;
      for (let k = 0; k < 50; k++) id = beta * (vp - id * rs) ** 2 * (1 + lambda * vds);
      expect(i.AM1 / id).toBeCloseTo(1, 2);
      return i.AM1;
    };
    expect(check(9)).toBeCloseTo(1.66e-3, 4);
    expect(check(24) / check(9)).toBeLessThan(1.05);
  },

  "transistor-not-gate": () => {
    for (const a of [0, 1]) {
      const b = bench("transistor-not-gate", { S1: { closed: a } });
      expect(logic(b.v("a"))).toBe(a);
      expect(logic(b.v("y"))).toBe(1 - a);
      expect(b.lit("LED1")).toBe(a === 0);
      // Saturated, Q1 holds the output near VCE(sat).
      if (a) expect(b.v("y")).toBeLessThan(0.2);
    }
  },

  "igbt-power-switch": () => {
    const r = run(example("igbt-power-switch"), 4e-3, 1e-6);
    const c = after(r, "collector", 1e-3);
    // 4.7 A on: VCE(sat) is about 0.9 V here (2 V at the preset's rated 25 A).
    expect(Math.min(...c)).toBeGreaterThan(0.5);
    expect(Math.min(...c)).toBeLessThan(1.5);
    expect(Math.max(...c)).toBeGreaterThan(47.5);
    expect(frequency(r, "collector", 24, 1e-3)).toBeCloseTo(1000, -1);
    expect(duty(r, "collector", 24, 1e-3)).toBeCloseTo(0.5, 1);
  },

  "scr-latch": () => {
    const b = new Bench(example("scr-latch"), 1e-4).until(0.01);
    expect(b.lit("LED1")).toBe(false);
    b.set("S1", 1).for(0.01).set("S1", 0).for(0.05);
    // Latched: (12 − 1.8 − ~1 V) / 470 Ω ≈ 20 mA, well above the 7 mA holding current.
    expect(b.current("LED1")).toBeGreaterThan(15e-3);
    b.set("S2", 1).for(0.01).set("S2", 0).for(0.05);
    expect(b.current("LED1")).toBeLessThan(1e-6);
  },

  "relay-driver": () => {
    const s = example("relay-driver");
    const lit = (closed: number) => {
      const v = solve(edit(s, { S1: { closed } })).nodeVoltages;
      const drop = (d: string) => v[net(s, d, "anode")] - v[net(s, d, "cathode")];
      return [drop("D2") > 1.5, drop("D3") > 1.5];
    };
    expect(lit(1)).toEqual([true, false]);
    expect(lit(0)).toEqual([false, true]);
  },

  "astable-multivibrator": () => {
    const s = example("astable-multivibrator");
    const b = new Bench(s, 1e-3, { start: "zero" });
    const [c1, c2] = [net(s, "Q1", "collector"), net(s, "Q2", "collector")];
    const t: number[] = [];
    const [v1, v2]: number[][] = [[], []];
    for (let k = 0; k < 4000; k++) {
      b.for(1e-3);
      t.push(b.time);
      v1.push(b.v(c1));
      v2.push(b.v(c2));
    }
    const late = (v: number[]) => v.filter((_, k) => t[k] > 1);
    const rises = t.filter((u, k) => u > 1 && v1[k - 1] < 4.5 && v1[k] >= 4.5);
    const period = (rises[rises.length - 1] - rises[0]) / (rises.length - 1);
    // Each half: RB·C·ln((VCC − VBE + ΔV) / (VCC − VBE)), ΔV the other collector's swing.
    const half = (v: number[]) => {
      const swing = Math.max(...late(v)) - Math.min(...late(v));
      return 47e3 * 10e-6 * Math.log((9 - 0.65 + swing) / (9 - 0.65));
    };
    expect(period / (half(v1) + half(v2))).toBeGreaterThan(0.92);
    expect(period / (half(v1) + half(v2))).toBeLessThan(1.08);
    // The LEDs take turns. Both collectors are low together only for the few
    // milliseconds (470 Ω · 10 µF ≈ 5 ms) the switched-off side's capacitor needs
    // to recharge, twice a period of about 0.6 s.
    const both = late(v1).filter((v, k) => v < 1 && late(v2)[k] < 1).length / late(v1).length;
    expect(both).toBeLessThan((2 * 5e-3) / 0.6);
    const low = late(v1).filter((v) => v < 1).length / late(v1).length;
    expect(low).toBeGreaterThan(0.4);
    expect(low).toBeLessThan(0.6);
  },
});
