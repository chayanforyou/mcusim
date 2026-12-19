import { expect } from "vitest";
import type { Schematic } from "@/editor/model";
import { Bench, LED_ON, edit, example, falls, net, rises, run, simulates, solve } from "./sim";

/** Current (A) into pin 1 of `id` (an LED's anode, a transistor's collector) at the operating point. */
const current = (s: Schematic, id: string) => new Bench(s).current(id, 1);

/** NTC resistance (Ω) of the default 10 kΩ, B 3950 part at `t` °C. */
const ntc = (t: number) => 10e3 * Math.exp(3950 * (1 / (t + 273.15) - 1 / 298.15));
/** LDR resistance (Ω) of the default GL5528-like part at `lux`. */
const ldr = (lux: number) => Math.min(1e6, 10e3 * (lux / 10) ** -0.7);
/** MQ-2 sensing resistance (Ω) at `ppm` (R0 = 10 kΩ at 1000 ppm, slope −0.47). */
const gasResistance = (ppm: number) => 10e3 * (ppm / 1000) ** -0.47;
/** Soil probe resistance (Ω): 500 kΩ dry to 1 kΩ wet, log scale. */
const soilResistance = (moisture: number) => 500e3 * (1e3 / 500e3) ** (moisture / 100);

simulates("Sensors", {
  "ldr-light-divider": () => {
    const s = example("ldr-light-divider");
    for (const lux of [1, 10, 100, 1000]) {
      const v = solve(edit(s, { LDR1: { lux } })).nodeVoltages.out;
      expect(v, `${lux} lx`).toBeCloseTo((5 * 10e3) / (10e3 + ldr(lux)), 2);
    }
  },

  "ldr-night-light": () => {
    const s = example("ldr-night-light");
    // 30 lx: the divider gives 0.45 V, below a base-emitter drop; 5 lx: 1.3 V.
    expect(current(edit(s, { LDR1: { lux: 100 } }), "D1")).toBeLessThan(1e-6);
    expect(current(edit(s, { LDR1: { lux: 30 } }), "D1")).toBeLessThan(LED_ON);
    expect(current(edit(s, { LDR1: { lux: 5 } }), "D1")).toBeGreaterThan(LED_ON);
    // Dark: Q1 saturates, the 330 Ω sets about (5 − 1.9 − 0.1) / 330 = 9 mA.
    const dark = current(edit(s, { LDR1: { lux: 1 } }), "D1");
    expect(dark).toBeGreaterThan(8e-3);
    expect(dark).toBeLessThan(10e-3);
  },

  "ntc-thermometer": () => {
    const s = example("ntc-thermometer");
    for (const temp of [0, 25, 50, 80]) {
      const v = solve(edit(s, { TH1: { temp } })).nodeVoltages.out;
      expect(v, `${temp} °C`).toBeCloseTo((5 * 10e3) / (10e3 + ntc(temp)), 2);
    }
    expect(solve(edit(s, { TH1: { temp: 50 } })).nodeVoltages.out).toBeCloseTo(3.68, 1);
  },

  "over-temperature-alarm": () => {
    const s = example("over-temperature-alarm");
    // Trips where 5 · 10k / (10k + R(T)) = 0.7 · 5 V, i.e. R = 4.29 kΩ: 45.4 °C.
    const tSet = 1 / (1 / 298.15 + Math.log(10e3 / 0.7 / 10e3 - 1) / 3950) - 273.15;
    expect(tSet).toBeCloseTo(45.4, 1);
    for (const [temp, on] of [
      [25, false],
      [tSet - 1.5, false],
      [tSet + 1.5, true],
      [70, true],
    ] as const) {
      const b = new Bench(edit(s, { TH1: { temp } }));
      // Q1 carries the active buzzer's ~30 mA and the LED's ~9 mA, or nothing.
      expect(b.current("Q1") > 30e-3, `buzzer at ${temp} °C`).toBe(on);
      expect(b.lit("D1"), `LED at ${temp} °C`).toBe(on);
    }
  },

  "photodiode-amplifier": () => {
    const s = example("photodiode-amplifier");
    for (const lux of [20, 100, 500]) {
      const v = solve(edit(s, { D1: { lux } })).nodeVoltages;
      // out = 50 nA/lx · lux · 100 kΩ; the inverting input stays at virtual ground.
      expect(v.out, `${lux} lx`).toBeCloseTo(50e-9 * lux * 100e3, 2);
      expect(Math.abs(v[net(s, "D1", "cathode")])).toBeLessThan(1e-3);
    }
  },

  "pir-motion-light": () => {
    const s = example("pir-motion-light");
    expect(current(edit(s, { U1: { closed: 0 } }), "D1")).toBeLessThan(1e-6);
    // Q1 saturated: (5 V − 2.9 V white LED − 0.1 V) / 100 Ω ≈ 20 mA.
    const on = current(edit(s, { U1: { closed: 1 } }), "D1");
    expect(on).toBeGreaterThan(15e-3);
    expect(on).toBeLessThan(22e-3);
  },

  "door-alarm": () => {
    const s = example("door-alarm");
    expect(current(s, "Q1")).toBeLessThan(1e-6);
    // Door open: the active buzzer gets the full 5 V less Q1's saturation, ~30 mA.
    const open = current(edit(s, { S1: { closed: 0 } }), "Q1");
    expect(open).toBeGreaterThan(25e-3);
    expect(open).toBeLessThan(33e-3);
  },

  "gas-alarm": () => {
    const s = example("gas-alarm");
    // AO = 5 · 10k / (10k + Rs(ppm)) crosses the 2.0 V set point at Rs = 15 kΩ: 422 ppm.
    const ppmSet = 1000 * 1.5 ** (-1 / 0.47);
    expect(gasResistance(ppmSet)).toBeCloseTo(15e3, -1);
    for (const [ppm, on] of [
      [100, false],
      [ppmSet * 0.85, false],
      [ppmSet * 1.15, true],
      [5000, true],
    ] as const) {
      const b = new Bench(edit(s, { U2: { ppm } }));
      expect(b.lit("D1"), `${Math.round(ppm)} ppm`).toBe(on);
    }
  },

  "dry-soil-alert": () => {
    const s = example("dry-soil-alert");
    // The BC517 needs about 1.2 V at its base: 5 · Rp / (220k + Rp) = 1.2 V at Rp ≈ 69 kΩ (~32 %).
    expect(soilResistance(32)).toBeGreaterThan(60e3);
    for (const [moisture, on] of [
      [80, false],
      [45, false],
      [20, true],
      [0, true],
    ] as const) {
      expect(new Bench(edit(s, { SP1: { moisture } })).lit("D1"), `${moisture} %`).toBe(on);
    }
  },

  "ultrasonic-distance": () => {
    const s = example("ultrasonic-distance");
    for (const cm of [50, 120]) {
      const r = run(edit(s, { US1: { cm } }), 20e-3, 2e-6);
      const echo = net(s, "US1", "Echo");
      const width = falls(r, echo, 2.5)[0] - rises(r, echo, 2.5)[0];
      // Round trip at 343 m/s: 58.3 µs per cm.
      expect(width / ((2 * cm) / 100 / 343), `${cm} cm`).toBeCloseTo(1, 2);
      // It starts 450 µs after the trigger's falling edge (1.02 ms).
      expect(rises(r, echo, 2.5)[0]).toBeCloseTo(1.02e-3 + 450e-6, 4);
    }
  },
});
