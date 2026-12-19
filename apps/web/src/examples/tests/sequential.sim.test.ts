import { expect } from "vitest";
import { SHIFT_OUT_BYTES, SHIFT_OUT_WORDS } from "../sequential";
import { at, Bench, example, frequency, logic, net, rises, run, simulates } from "./sim";

/** A running example whose switches and buttons are driven by name. */
class Board extends Bench {
  constructor(id: string) {
    super(example(id), 1e-4);
    this.for(0.01);
  }
  /** Set switch or button `id` (1 closed / pressed) and let it settle. */
  put(id: string, value: number): this {
    return this.set(id, value).for(0.01);
  }
  /** A press and release of button `id`. */
  tap(id: string): this {
    return this.put(id, 1).put(id, 0);
  }
  /** Logic levels of `nets` now. */
  read(...nets: string[]): number[] {
    return nets.map((n) => logic(this.v(n)));
  }
}

simulates("Sequential", {
  "sr-latch": () => {
    const b = new Board("sr-latch");
    expect(b.put("S1", 1).read("Q", "QN"), "set").toEqual([1, 0]);
    expect(b.put("S1", 0).read("Q", "QN"), "set remembered").toEqual([1, 0]);
    expect(b.lit("D1") && !b.lit("D2")).toBe(true);
    expect(b.put("S2", 1).read("Q", "QN"), "reset").toEqual([0, 1]);
    expect(b.put("S2", 0).read("Q", "QN"), "reset remembered").toEqual([0, 1]);
  },

  "gated-d-latch": () => {
    const b = new Board("gated-d-latch");
    expect(b.put("S1", 1).tap("S2").read("Q", "QN"), "stores 1").toEqual([1, 0]);
    expect(b.put("S1", 0).read("Q"), "holds while EN is low").toEqual([1]);
    expect(b.put("S2", 1).read("Q"), "transparent: follows D = 0").toEqual([0]);
    expect(b.put("S1", 1).read("Q"), "transparent: follows D = 1").toEqual([1]);
    expect(b.put("S2", 0).put("S1", 0).read("Q", "QN"), "latched 1").toEqual([1, 0]);
  },

  "d-flip-flop": () => {
    const b = new Board("d-flip-flop");
    expect(b.put("S1", 1).read("Q"), "D alone does nothing").toEqual([0]);
    expect(b.put("S2", 1).read("Q", "QN"), "rising edge takes D").toEqual([1, 0]);
    expect(b.put("S1", 0).read("Q"), "clock held high: D ignored").toEqual([1]);
    expect(b.put("S2", 0).read("Q"), "falling edge: no change").toEqual([1]);
    expect(b.tap("S2").read("Q", "QN"), "next edge takes D = 0").toEqual([0, 1]);
  },

  "divide-by-two": () => {
    const r = run(example("divide-by-two"), 6, 1e-3);
    expect(frequency(r, "CLK", 2.5)).toBeCloseTo(2, 3);
    expect(frequency(r, "Q", 2.5)).toBeCloseTo(1, 3);
    // Q only moves on a rising clock edge (sampled every 1 ms).
    const clk = rises(r, "CLK", 2.5);
    for (const t of rises(r, "Q", 2.5))
      expect(Math.min(...clk.map((c) => Math.abs(c - t)))).toBeLessThan(2e-3);
  },

  "jk-flip-flop": () => {
    const b = new Board("jk-flip-flop");
    const jk = (j: number, k: number) => b.put("S1", j).put("S2", k).tap("S3").read("Q", "QN");
    expect(jk(1, 0), "J sets").toEqual([1, 0]);
    expect(jk(0, 0), "hold").toEqual([1, 0]);
    expect(jk(0, 1), "K resets").toEqual([0, 1]);
    expect(jk(0, 0), "hold").toEqual([0, 1]);
    expect([jk(1, 1)[0], jk(1, 1)[0], jk(1, 1)[0]], "J and K toggle").toEqual([1, 0, 1]);
  },

  "ripple-counter": () => {
    const r = run(example("ripple-counter"), 8.6, 5e-3);
    const count = (t: number) => [0, 1, 2, 3].reduce((n, k) => n + (logic(at(r, `Q${k}`, t)) << k), 0);
    // Mid-way through each 0.5 s clock period the count has gone up by one (mod 16).
    const counts = Array.from({ length: 17 }, (_, k) => count(0.25 + 0.5 * k));
    counts.forEach((c, k) => k > 0 && expect(c, counts.join()).toBe((counts[k - 1] + 1) % 16));
  },

  "shift-register-4-bit": () => {
    const b = new Board("shift-register-4-bit");
    const q = ["Q0", "Q1", "Q2", "Q3"];
    // Clear whatever the flip-flops start with, then shift one 1 through.
    for (let k = 0; k < 4; k++) b.tap("S2");
    expect(b.read(...q)).toEqual([0, 0, 0, 0]);
    b.put("S1", 1).tap("S2").put("S1", 0);
    for (const want of [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ]) {
      expect(b.read(...q)).toEqual(want);
      b.tap("S2");
    }
    expect(b.read(...q), "shifted out").toEqual([0, 0, 0, 0]);
  },

  "cd4013-divide-by-four": () => {
    const s = example("cd4013-divide-by-four");
    const r = run(s, 4.2, 2e-3);
    expect(frequency(r, "Q1", 2.5)).toBeCloseTo(2, 3);
    expect(frequency(r, "Q2", 2.5)).toBeCloseTo(1, 3);
    // Q2 Q1 counts up once per 0.25 s clock period.
    const counts = Array.from(
      { length: 13 },
      (_, k) => logic(at(r, "Q1", 0.125 + 0.25 * k)) + 2 * logic(at(r, "Q2", 0.125 + 0.25 * k)),
    );
    counts.forEach((c, k) => k > 0 && expect(c, counts.join()).toBe((counts[k - 1] + 1) % 4));
    // Holding RST clears both at once, whatever the clock does.
    const b = new Bench(s, 1e-4).until(0.6);
    b.set("S1", 1).for(0.4);
    expect([b.v("Q1"), b.v("Q2")].map((v) => logic(v))).toEqual([0, 0]);
  },

  "toggle-74hc74": () => {
    const b = new Board("toggle-74hc74");
    b.tap("S2");
    expect(b.read("Q1", "Q2"), "cleared").toEqual([0, 0]);
    const presses = [1, 2, 3, 4].map(() => b.tap("S1").read("Q1", "Q2"));
    expect(presses, "counts presses in binary").toEqual([
      [1, 0],
      [0, 1],
      [1, 1],
      [0, 0],
    ]);
    expect(b.tap("S1").tap("S2").read("Q1", "Q2"), "CLR").toEqual([0, 0]);
  },

  "led-chaser-4017": () => {
    const s = example("led-chaser-4017");
    const r = run(s, 2.5, 5e-3);
    const q = Array.from({ length: 10 }, (_, k) => net(s, "U1", `Q${k}`));
    // Mid-way through each 0.2 s clock period exactly one output is high, one place on from before.
    const lit = Array.from({ length: 12 }, (_, k) => {
      const on = q.filter((n) => logic(at(r, n, 0.1 + 0.2 * k)) === 1);
      expect(on.length, `t = ${0.1 + 0.2 * k}`).toBe(1);
      return q.indexOf(on[0]);
    });
    lit.forEach((n, k) => k > 0 && expect(n, lit.join()).toBe((lit[k - 1] + 1) % 10));
  },

  "shift-out-74hc595": () => {
    const s = example("shift-out-74hc595");
    const rate = 40;
    const n = SHIFT_OUT_BYTES.length;
    const r = run(s, ((n + 1) * SHIFT_OUT_WORDS) / rate, 1e-3);
    const outs = ["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH"].map((k) => net(s, "U1", k));
    const word = (t: number) => outs.reduce((w, o, k) => w | (logic(at(r, o, t)) << k), 0);
    SHIFT_OUT_BYTES.forEach((byte, j) => {
      // Just after the latch pulse (word 16 of the byte) the outputs show the byte, QA its bit 0 ...
      const latched = (j * SHIFT_OUT_WORDS + 17.5) / rate;
      expect(word(latched), `byte ${j}`).toBe(byte);
      // ... and keep showing it half-way through shifting the next one.
      expect(word(latched + 9 / rate), `byte ${j} held`).toBe(byte);
    });
  },

  "decade-counter-7seg": () => {
    const s = example("decade-counter-7seg");
    const r = run(s, 5.6, 5e-3);
    const q = ["Q0", "Q1", "Q2", "Q3"].map((k) => net(s, "U1", k));
    const count = (t: number) => q.reduce((n, name, bit) => n + (at(r, name, t) > 2.5 ? 1 << bit : 0), 0);
    // One sample per clock period: the count runs 0 … 9 and wraps.
    const counts = Array.from({ length: 11 }, (_, k) => count(0.4 + 0.5 * k));
    counts.forEach((c, k) => k > 0 && expect(c, counts.join()).toBe((counts[k - 1] + 1) % 10));
    // The display shows the count: "7" lights a, b and c only.
    const t7 = 0.4 + 0.5 * counts.indexOf(7);
    const lit = "abcdefg".split("").filter((seg) => at(r, net(s, "DS1", seg), t7) > 1.5);
    expect(lit.join("")).toBe("abc");
  },

  "johnson-shift-register": () => {
    const s = example("johnson-shift-register");
    const r = run(s, 4.6, 5e-3);
    const q = ["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH"].map((k) => net(s, "U1", k));
    const word = (t: number) => q.reduce((n, name, bit) => n + (at(r, name, t) > 2.5 ? 1 << bit : 0), 0);
    const words = Array.from({ length: 17 }, (_, k) => word(0.45 + 0.25 * k));
    // Each step shifts towards QH and feeds QH inverted into QA.
    words.forEach(
      (w, k) =>
        k > 0 && expect(w, words.join()).toBe(((words[k - 1] << 1) | (words[k - 1] >> 7 ? 0 : 1)) & 0xff),
    );
    expect(new Set(words).size).toBe(16);
  },

  "logic-analyser-counter": () => {
    const r = run(example("logic-analyser-counter"), 40e-3, 10e-6);
    expect(frequency(r, "q0", 2.5)).toBeCloseTo(500, 0);
    expect(frequency(r, "q3", 2.5)).toBeCloseTo(62.5, 0);
  },
});
