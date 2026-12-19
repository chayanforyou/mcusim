import { expect } from "vitest";
import {
  after,
  amplitude,
  at,
  average,
  Bench,
  duty,
  edit,
  example,
  mean,
  net,
  run,
  simulates,
  solve,
} from "./sim";

simulates("Power", {
  "regulated-5v-supply": () => {
    // Switched on at the sine's zero crossing, the magnetising current starts with an offset
    // that makes the humps unequal; it dies with the primary's L / R (10 H / 63 Ω = 0.16 s).
    const r = run(example("regulated-5v-supply"), 0.5, 1e-4);
    // 16.25 V secondary peak less two bridge diodes; ripple ≈ I / (2 f C) = (50 mA load + 5 mA
    // quiescent) / (100 Hz · 1 mF) = 0.55 V, a little less as the diodes conduct for part of each cycle.
    const raw = after(r, "raw", 0.45);
    const ripple = 2 * amplitude(raw);
    expect(ripple).toBeGreaterThan(0.4);
    expect(ripple).toBeLessThan(0.55);
    expect(raw.reduce((a, b) => Math.min(a, b))).toBeGreaterThan(7); // the 7805 keeps its 2 V headroom
    expect(average(r, "out", 0.45)).toBeCloseTo(5, 2);
    expect(amplitude(after(r, "out", 0.45))).toBeLessThan(0.005);
  },

  "zener-pass-transistor": () => {
    const s = example("zener-pass-transistor");
    const light = solve(s).nodeVoltages;
    const heavy = solve(edit(s, { S1: { closed: 1 } })).nodeVoltages;
    // The emitter sits one VBE (0.6–0.8 V at tens of mA) below the zener.
    for (const v of [light, heavy]) {
      expect(v.ref - v.out).toBeGreaterThan(0.6);
      expect(v.ref - v.out).toBeLessThan(0.8);
    }
    expect(light.ref).toBeCloseTo(5.0, 0);
    // 44 mA more load costs only a few tens of millivolts (the zener alone has 15 mA to give).
    expect(light.out - heavy.out).toBeGreaterThan(0);
    expect(light.out - heavy.out).toBeLessThan(0.1);
  },

  "ldo-3v3": () => {
    const s = example("ldo-3v3");
    expect(solve(s).nodeVoltages.out).toBeCloseTo(3.3, 2);
    // Below VOUT + 1.1 V dropout the output tracks the input.
    expect(solve(edit(s, { V1: { volts: 4 } })).nodeVoltages.out).toBeCloseTo(4 - 1.1, 1);
  },

  "regulator-dropout": () => {
    const r = run(example("regulator-dropout"), 2, 5e-3);
    const vin = (t: number) => at(r, "vin", t);
    // vin = 5 V/s · t. 7805: VIN − 2 V until 7 V; LDO: VIN − 0.5 V until 5.5 V.
    expect(vin(1.2)).toBeCloseTo(6, 1);
    expect(at(r, "o7805", 1.2)).toBeCloseTo(vin(1.2) - 2, 1);
    expect(at(r, "o_ldo", 1.2)).toBeCloseTo(5, 1);
    expect(at(r, "o_ldo", 0.8)).toBeCloseTo(vin(0.8) - 0.5, 1);
    expect(at(r, "o7805", 1.8)).toBeCloseTo(5, 1);
  },

  "tl431-reference": () => {
    const v = solve(example("tl431-reference")).nodeVoltages;
    expect(v.ref1).toBeCloseTo(2.495, 2);
    // VREF · (1 + R3 / R4), plus the 10 MΩ meter's share (negligible).
    expect(v.ref2).toBeCloseTo(2 * 2.495, 2);
  },

  "buck-converter": () => {
    const r = run(example("buck-converter"), 6e-3, 0.1e-6);
    const t0 = 4e-3;
    // Volt-second balance: the inductor's average voltage is zero, so out ≈ the switch node's average,
    // D · 12 V minus the Schottky's ~0.35 V for the other 55 %.
    expect(average(r, "out", t0)).toBeCloseTo(average(r, "sw", t0), 1);
    expect(average(r, "out", t0)).toBeGreaterThan(0.45 * 12 - 0.55 * 0.5);
    expect(average(r, "out", t0)).toBeLessThan(0.45 * 12);
    expect(duty(r, "sw", 6, t0)).toBeCloseTo(0.45, 1);
    // Ripple ΔI / (8 f C) ≈ 0.6 A / (8 · 50 kHz · 47 µF) ≈ 32 mV peak to peak.
    expect(2 * amplitude(after(r, "out", t0))).toBeLessThan(0.06);
  },

  "boost-converter": () => {
    const r = run(example("boost-converter"), 10e-3, 0.1e-6);
    const t0 = 8e-3;
    // Vin / (1 − D) = 10 V, less the Schottky drop and switch losses.
    const out = average(r, "out", t0);
    expect(out).toBeGreaterThan(10 - 0.8);
    expect(out).toBeLessThan(10 - 0.2);
    expect(Math.max(...after(r, "sw", t0))).toBeCloseTo(out + 0.4, 0);
  },

  "charge-pump-doubler": () => {
    const r = run(example("charge-pump-doubler"), 50e-3, 5e-6);
    // Output = V1 + the 555's high level − two diode drops (≈ 0.6 V each at a few mA).
    const high = Math.max(...after(r, "osc", 40e-3));
    const expected = 9 + high - 2 * 0.6;
    expect(mean(after(r, "out", 40e-3))).toBeCloseTo(expected, 0);
    expect(mean(after(r, "out", 40e-3))).toBeGreaterThan(14);
  },

  "optocoupler-isolation": () => {
    const s = example("optocoupler-isolation");
    const led = (v: Record<string, number>) => (v[net(s, "V2", 1)] - v[net(s, "R2", 1)]) / 2.2e3;
    expect(Math.abs(led(solve(s).nodeVoltages))).toBeLessThan(1e-6);
    // IF = (5 − 1.2) / 330 ≈ 11 mA; with CTR 1 the phototransistor saturates and
    // the LED gets (12 V − 1.9 V VF − VCE(sat)) / 2.2 kΩ ≈ 4.5 mA.
    expect(led(solve(edit(s, { S1: { closed: 1 } })).nodeVoltages)).toBeCloseTo(4.5e-3, 3);
  },

  "solid-state-relay": () => {
    const s = example("solid-state-relay");
    const off = run(s, 0.04, 50e-6);
    expect(amplitude(after(off, "lamp", 0.02))).toBeLessThan(0.05);
    const on = run(edit(s, { S1: { closed: 1 } }), 0.04, 50e-6);
    // 34 V peak across 100 Ω, less the 0.1 Ω switch.
    expect(amplitude(after(on, "lamp", 0.02))).toBeCloseTo(34 * (100 / 100.1), 1);
  },

  "solar-charger": () => {
    const s = example("solar-charger");
    const charge = (sun: number) => new Bench(edit(s, { PV1: { sun } })).until(1e-4).current("AM1", 1);
    // At 4.8 V + a Schottky drop the panel works far below its 7.2 V open-circuit voltage,
    // so nearly all of its 0.38 A short-circuit current reaches the battery, in proportion to the light.
    expect(charge(1000)).toBeCloseTo(0.375, 2);
    expect(charge(500)).toBeCloseTo(0.5 * charge(1000), 2);
    expect(Math.abs(charge(0))).toBeLessThan(1e-4);
  },

  "cells-in-series": () => {
    const s = example("cells-in-series");
    const v = solve(s).nodeVoltages;
    expect(v.join1).toBeCloseTo(1.5, 6);
    expect(v.join2).toBeCloseTo(3, 6);
    expect(v[net(s, "VM1", 1)]).toBeCloseTo(4.5, 6);
    expect(new Bench(s).until(1e-4).current("AM1", 1)).toBeCloseTo(4.5 / 47, 4);
  },

  "half-bridge": () => {
    const r = run(example("half-bridge"), 0.3e-3, 50e-9);
    // Last two cycles: the midpoint swings rail to rail, high half the time.
    const v = after(r, "out", 0.2e-3);
    expect(Math.max(...v)).toBeGreaterThan(23);
    expect(Math.min(...v)).toBeLessThan(0.5);
    expect(duty(r, "out", 12, 0.2e-3)).toBeCloseTo(0.5, 1);
  },

  "triac-dimmer": () => {
    const r = run(example("triac-dimmer"), 0.06, 10e-6);
    // Blocking early in each half cycle, conducting at the peak, in both polarities.
    expect(at(r, "triac", 0.0405)).toBeGreaterThan(50);
    expect(Math.abs(at(r, "triac", 0.045))).toBeLessThan(2);
    expect(at(r, "triac", 0.0505)).toBeLessThan(-50);
    expect(Math.abs(at(r, "triac", 0.055))).toBeLessThan(2);
  },
});
