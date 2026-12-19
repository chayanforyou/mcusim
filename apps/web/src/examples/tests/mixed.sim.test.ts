import { expect } from "vitest";
import { at, Bench, duty, edit, example, falls, LED_ON, logic, net, run, simulates, solve } from "./sim";

simulates("Mixed signal", {
  "dac-staircase": () => {
    const r = run(example("dac-staircase"), 0.4, 1e-3);
    // One sample in the middle of each 10 ms clock period: each is one step (5 V / 16) above
    // the last, except the wrap from 15 back to 0.
    const v = Array.from({ length: 32 }, (_, k) => at(r, "dac", 0.035 + 0.01 * k));
    const codes = v.map((x) => Math.round((x / 5) * 16));
    v.forEach((x, k) => expect(x, v.join()).toBeCloseTo((codes[k] * 5) / 16, 3));
    codes.forEach((c, k) => k > 0 && expect(c, codes.join()).toBe((codes[k - 1] + 1) % 16));
  },

  "rgb-led-colours": () => {
    const s = example("rgb-led-colours");
    const colours = (closed: number[]) => {
      const b = new Bench(
        edit(s, { S1: { closed: closed[0] }, S2: { closed: closed[1] }, S3: { closed: closed[2] } }),
      );
      b.until(1e-4);
      return [1, 2, 3].map((pin) => b.current("LED1", pin));
    };
    // Red: (5 − 1.7…2.1 V) / 150 Ω; green and blue: (5 − 2.6…3.3 V) / 100 Ω: all near 20 mA.
    const [r, g, b] = colours([1, 0, 1]);
    expect(r).toBeGreaterThan((5 - 2.1) / 150);
    expect(r).toBeLessThan((5 - 1.7) / 150);
    expect(b).toBeGreaterThan((5 - 3.3) / 100);
    expect(b).toBeLessThan((5 - 2.6) / 100);
    expect(g).toBeLessThan(1e-6);
    const all = colours([1, 1, 1]);
    all.forEach((i) => expect(i).toBeGreaterThan(15e-3));
  },

  "adc-4bit": () => {
    const s = example("adc-4bit");
    for (const position of [0.4, 0.9, 0.02]) {
      const b = new Bench(edit(s, { RV1: { position } }), 1e-5).until(5e-3);
      const vin = b.v("vin");
      expect(vin).toBeCloseTo(5 * (1 - position), 2);
      // code = floor(vin / 5 V · 16), shown in binary on the LEDs.
      const code = Math.min(15, Math.floor((vin / 5) * 16));
      const bits = [0, 1, 2, 3].map((k) => logic(b.pinV("ADC1", `D${k}`)));
      expect(bits.reduce((n: number, bit, k) => n + (bit << k), 0)).toBe(code);
      bits.forEach((bit, k) => expect(b.lit(`LED${k}`), `LED${k}`).toBe(bit === 1));
    }
  },

  "r2r-dac": () => {
    const s = example("r2r-dac");
    for (const code of [0, 1, 5, 8, 11, 15]) {
      const sw = Object.fromEntries([0, 1, 2, 3].map((k) => [`S${k}`, { on: (code >> k) & 1 }]));
      // The ladder's 10 kΩ output resistance into the 10 MΩ meter costs at most 0.1 %.
      expect(solve(edit(s, sw)).nodeVoltages.out, `code ${code}`).toBeCloseTo((5 * code) / 16, 2);
    }
  },

  "comparator-pwm": () => {
    const s = example("comparator-pwm");
    for (const position of [0.3, 0.8]) {
      const r = run(edit(s, { RV1: { position } }), 6e-3, 1e-6);
      const level = at(r, "level", 3e-3);
      expect(level).toBeCloseTo(5 * (1 - position), 2);
      // The output is high (LED off) while the 0–5 V triangle is above the level.
      expect(Math.abs(duty(r, "pwm", 2.5, 2e-3) - (1 - level / 5))).toBeLessThan(0.02);
    }
  },

  "sample-and-hold": () => {
    const r = run(example("sample-and-hold"), 0.04, 5e-6);
    const holds = falls(r, "track", 2.5, 5e-3).slice(0, -1);
    expect(holds.length).toBeGreaterThan(10);
    for (const t of holds) {
      // Held at the input's value when tracking ended, within the tracking lag (slope · 580 Ω · C1
      // ≤ 2 V · 2π · 50 Hz · 5.8 µs = 3.6 mV), and flat for the rest of the 1.8 ms hold.
      expect(Math.abs(at(r, "out", t + 1.5e-3) - at(r, "in", t)), `t = ${t}`).toBeLessThan(4.5e-3);
      expect(Math.abs(at(r, "out", t + 1.7e-3) - at(r, "out", t + 0.1e-3))).toBeLessThan(2e-3);
    }
    // ...while the input itself moves by up to 2 V · 2π · 50 Hz · 1.6 ms ≈ 1 V meanwhile.
    expect(Math.max(...holds.map((t) => Math.abs(at(r, "in", t + 1.7e-3) - at(r, "in", t))))).toBeGreaterThan(
      0.5,
    );
  },

  "led-bar-graph": () => {
    const s = example("led-bar-graph");
    for (const position of [0.5, 0.1, 0.95]) {
      const b = new Bench(edit(s, { RV1: { position } })).until(1e-4);
      const vin = 5 * (1 - position);
      const lit = Array.from({ length: 10 }, (_, j) => (b.currents().BAR1[j] >= LED_ON ? 1 : 0));
      // Segment j (from the top) has threshold 5 V · (10 − j) / 11; the lit ones fill from the bottom.
      const expected = Array.from({ length: 10 }, (_, j) => (vin > (5 * (10 - j)) / 11 ? 1 : 0));
      expect(lit, `vin ${vin}`).toEqual(expected);
    }
  },

  "analog-switch-selector": () => {
    const s = example("analog-switch-selector");
    for (let k = 1; k <= 4; k++) {
      const closed = Object.fromEntries([1, 2, 3, 4].map((j) => [`S${j}`, { closed: j === k ? 1 : 0 }]));
      const b = new Bench(edit(s, closed)).until(1e-4);
      // Tap k of five equal resistors from 5 V is k volts; the meter draws almost nothing through RON.
      expect(b.v("out"), `S${k}`).toBeCloseTo(k, 2);
    }
  },

  "adc-dac": () => {
    const s = example("adc-dac");
    const r = run(s, 50e-6, 0.5e-6);
    const vin = at(r, "vin", 50e-6);
    const vout = at(r, net(s, "DAC1", "OUT"), 50e-6);
    // The voltmeter (10 MΩ) loads the wiper by under a millivolt.
    expect(vin).toBeCloseTo(5 * (1 - 0.37), 2);
    expect(vout).toBeCloseTo((Math.floor((vin / 5) * 256) / 256) * 5, 3);
  },
});
