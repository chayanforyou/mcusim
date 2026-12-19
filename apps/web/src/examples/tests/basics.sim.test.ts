import { expect } from "vitest";
import {
  after,
  amplitude,
  average,
  Bench,
  edit,
  example,
  frequency,
  net,
  run,
  simulates,
  solve,
} from "./sim";

/** Parallel resistance. */
const par = (...r: number[]) => 1 / r.reduce((g, x) => g + 1 / x, 0);

simulates("Basics", {
  "voltage-divider": () => {
    expect(solve(example("voltage-divider")).nodeVoltages.out).toBeCloseTo((9 * 3.3) / 5.5, 2);
  },

  "led-potentiometer": () => {
    const current = (position: number) =>
      solve(edit(example("led-potentiometer"), { RV1: { position } })).branchCurrents.AM1;
    // 220 Ω + 300 Ω from 5 V through a red LED (about 1.9 V): about 6 mA.
    const i = current(0.3);
    expect(i).toBeGreaterThan(5e-3);
    expect(i).toBeLessThan(6.5e-3);
    expect(current(0)).toBeGreaterThan(12e-3);
    expect(current(1)).toBeLessThan(i);
  },

  "led-blink": () => {
    // 1 Hz, 50 % duty: lit in the first half of each second, dark in the second.
    const b = new Bench(example("led-blink"), 1e-3);
    expect(b.until(0.25).lit("D1")).toBe(true);
    expect(b.until(0.75).lit("D1")).toBe(false);
    expect(b.until(1.25).lit("D1")).toBe(true);
    expect(b.until(1.75).lit("D1")).toBe(false);
  },

  "ohms-law": () => {
    const s = example("ohms-law");
    const op = solve(s);
    expect(op.branchCurrents.AM1).toBeCloseTo(12e-3, 5);
    // The voltmeter's 10 MΩ input is in parallel: V / I is R within 0.01 %.
    expect(op.nodeVoltages[net(s, "R1", 1)] / op.branchCurrents.AM1).toBeCloseTo(1e3, -1);
  },

  "series-resistors": () => {
    const s = example("series-resistors");
    const op = solve(s);
    // Each voltmeter's 10 MΩ sits across its resistor.
    const r = [1e3, 2.2e3, 4.7e3].map((ohms) => par(ohms, 10e6));
    const i = 9 / (r[0] + r[1] + r[2]);
    expect(op.branchCurrents.AM1).toBeCloseTo(i, 9);
    const v = (id: string, pin: number) => op.nodeVoltages[net(s, id, pin)] ?? 0;
    const drops = [1, 2, 3].map((k) => v(`R${k}`, 1) - v(`R${k}`, 2));
    drops.forEach((d, k) => expect(d).toBeCloseTo(i * r[k], 5));
    expect(drops[0] + drops[1] + drops[2]).toBeCloseTo(9, 6);
  },

  "parallel-resistors": () => {
    const c = solve(example("parallel-resistors")).branchCurrents;
    const r = [1e3, 2.2e3, 4.7e3];
    r.forEach((ohms, k) => expect(c[`AM${k + 1}`]).toBeCloseTo(6 / ohms, 6));
    expect(c.AM4).toBeCloseTo(c.AM1 + c.AM2 + c.AM3, 9);
    expect(6 / c.AM4).toBeCloseTo(par(...r), 0);
  },

  "kirchhoff-current-law": () => {
    const op = solve(example("kirchhoff-current-law"));
    const rp = par(2.2e3, 3.3e3);
    const vx = (12 * rp) / (1e3 + rp);
    expect(op.nodeVoltages.x).toBeCloseTo(vx, 4);
    expect(op.branchCurrents.AM1).toBeCloseTo((12 - vx) / 1e3, 7);
    expect(op.branchCurrents.AM2 + op.branchCurrents.AM3).toBeCloseTo(op.branchCurrents.AM1, 9);
  },

  superposition: () => {
    const s = example("superposition");
    const x = (v1: number, v2: number) =>
      solve(edit(s, { V1: { volts: v1 }, V2: { volts: v2 } })).nodeVoltages.x;
    // Node equation: Vx = (V1/R1 + V2/R2) / (1/R1 + 1/R2 + 1/R3), the meter's 10 MΩ as a fourth branch.
    const g = 1 / 1e3 + 1 / 2.2e3 + 1 / 3.3e3 + 1 / 10e6;
    expect(x(9, 5)).toBeCloseTo((9 / 1e3 + 5 / 2.2e3) / g, 4);
    expect(x(9, 0) + x(0, 5)).toBeCloseTo(x(9, 5), 9);
  },

  "led-resistor": () => {
    const s = example("led-resistor");
    const op = solve(s);
    const vf = op.nodeVoltages[net(s, "D1", "anode")];
    // A green LED drops about 2 V; the rest is across 220 Ω.
    expect(vf).toBeGreaterThan(1.8);
    expect(vf).toBeLessThan(2.3);
    expect(op.branchCurrents.AM1).toBeCloseTo((5 - vf) / 220, 6);
    expect(op.branchCurrents.AM1).toBeGreaterThan(12e-3);
    expect(op.branchCurrents.AM1).toBeLessThan(15e-3);
  },

  "switch-led": () => {
    const s = example("switch-led");
    const current = (closed: number) => -solve(edit(s, { SW1: { closed } })).branchCurrents.BAT1;
    expect(Math.abs(current(0))).toBeLessThan(1e-6);
    // (6 V − about 1.9 V) / 330 Ω.
    expect(current(1)).toBeGreaterThan(11e-3);
    expect(current(1)).toBeLessThan(13.5e-3);
    const b = new Bench(s, 1e-3);
    expect(b.until(0.01).lit("D1")).toBe(false);
    expect(b.set("SW1", 1).for(0.01).lit("D1")).toBe(true);
  },

  "leds-in-series": () => {
    const s = example("leds-in-series");
    const op = solve(s);
    const v = (id: string, pin: string) => op.nodeVoltages[net(s, id, pin)] ?? 0;
    const drops = ["D1", "D2", "D3"].map((d) => v(d, "anode") - v(d, "cathode"));
    // Same current, same model: equal drops.
    for (const d of drops) expect(d).toBeCloseTo(drops[0], 6);
    const i = -op.branchCurrents.V1;
    expect(i).toBeCloseTo((12 - 3 * drops[0]) / 390, 6);
    expect(i).toBeGreaterThan(14e-3);
    expect(i).toBeLessThan(18e-3);
    // At 6 V the three drops take nearly all of it: they dim together.
    expect(-solve(edit(s, { V1: { volts: 6 } })).branchCurrents.V1).toBeLessThan(i / 4);
  },

  "leds-in-parallel": () => {
    const s = example("leds-in-parallel");
    const op = solve(s);
    const i = [1, 2, 3].map((k) => (5 - op.nodeVoltages[net(s, `D${k}`, "anode")]) / 220);
    // Red > green > blue current, as their forward drops rise; all well lit.
    expect(i[0]).toBeGreaterThan(i[1]);
    expect(i[1]).toBeGreaterThan(i[2]);
    expect(i[2]).toBeGreaterThan(5e-3);
    expect(-op.branchCurrents.V1).toBeCloseTo(i[0] + i[1] + i[2], 6);
  },

  "potentiometer-divider": () => {
    const s = example("potentiometer-divider");
    for (const position of [0, 0.25, 0.5, 0.9])
      expect(solve(edit(s, { RV1: { position } })).nodeVoltages.wiper).toBeCloseTo(10 * (1 - position), 2);
  },

  "ac-and-dc": () => {
    const r = run(example("ac-and-dc"), 45e-3, 50e-6);
    const dc = after(r, "dc", 0);
    expect(Math.min(...dc)).toBeCloseTo(5, 6);
    expect(Math.max(...dc)).toBeCloseTo(5, 6);
    expect(amplitude(after(r, "ac", 0))).toBeCloseTo(5, 2);
    expect(average(r, "ac", 5e-3)).toBeCloseTo(0, 2);
    expect(frequency(r, "ac", 0)).toBeCloseTo(50, 1);
  },

  "fuse-protection": () => {
    const b = new Bench(example("fuse-protection"), 1e-4);
    expect(b.until(0.01).lit("D1")).toBe(true);
    // 12 V / 22 Ω = 545 mA is above the 200 mA rating: blown, and it stays blown.
    expect(b.set("SW1", 1).for(0.01).lit("D1")).toBe(false);
    expect(b.set("SW1", 0).for(0.01).lit("D1")).toBe(false);
  },

  "battery-led": () => {
    const s = example("battery-led");
    const op = solve(s);
    const i = -op.branchCurrents.BAT1;
    expect(i).toBeCloseTo((9 - op.nodeVoltages[net(s, "D1", "anode")]) / 470, 6);
    expect(i).toBeGreaterThan(14e-3);
    expect(i).toBeLessThan(16e-3);
  },
});
