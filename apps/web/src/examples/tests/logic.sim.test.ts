import { expect } from "vitest";
import { edit, example, logic, net, simulates, solve } from "./sim";

/** Every combination of `n` bits, as arrays (bit 0 first). */
const rows = (n: number) =>
  Array.from({ length: 1 << n }, (_, r) => Array.from({ length: n }, (_, k) => (r >> k) & 1));

/** Logic levels of `nets` in example `id` with switch `S<k+1>` set to `bits[k]`. */
function levels(id: string, bits: number[], nets: string[]): number[] {
  const s = example(id);
  const closed = Object.fromEntries(bits.map((b, k) => [`S${k + 1}`, { closed: b }]));
  const v = solve(edit(s, closed)).nodeVoltages;
  return nets.map((n) => logic(v[n]));
}

/** Checks a truth table: for every input row, `nets` read `expected(row)`. */
function truthTable(id: string, inputs: number, nets: string[], expected: (b: number[]) => number[]) {
  for (const b of rows(inputs)) expect(levels(id, b, nets), `${id} inputs ${b}`).toEqual(expected(b));
}

const GATES: Record<string, (b: number[]) => number> = {
  not: ([a]) => 1 - a,
  and: ([a, b]) => a & b,
  or: ([a, b]) => a | b,
  nand: ([a, b]) => 1 - (a & b),
  nor: ([a, b]) => 1 - (a | b),
  xor: ([a, b]) => a ^ b,
  xnor: ([a, b]) => 1 - (a ^ b),
};

/** Segments `a`..`g` the CD4511 lights for 0–9 (6 and 9 without tails), blank above. */
const DIGITS = ["abcdef", "bc", "abdeg", "abcdg", "bcfg", "acdfg", "cdefg", "abc", "abcdefg", "abcfg"];

simulates("Logic", {
  ...Object.fromEntries(
    Object.entries(GATES).map(([type, f]) => [
      `${type}-gate`,
      () => truthTable(`${type}-gate`, type === "not" ? 1 : 2, ["Y"], (b) => [f(b)]),
    ]),
  ),

  "logic-gates": () => {
    for (const [a, b] of [
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ]) {
      const v = solve(edit(example("logic-gates"), { S1: { closed: a }, S2: { closed: b } })).nodeVoltages;
      expect([v.and > 2.5, v.or > 2.5, v.xor > 2.5], `${a} ${b}`).toEqual([!!(a & b), !!(a | b), !!(a ^ b)]);
    }
  },

  // SEL high passes A, low passes B; the bus is always driven, so it is never in between.
  "tri-state-bus": () => truthTable("tri-state-bus", 3, ["BUS"], ([a, b, sel]) => [sel ? a : b]),

  "half-adder": () => truthTable("half-adder", 2, ["SUM", "CARRY"], ([a, b]) => [(a + b) & 1, (a + b) >> 1]),

  "full-adder": () =>
    truthTable("full-adder", 3, ["SUM", "COUT"], ([a, b, c]) => [(a + b + c) & 1, (a + b + c) >> 1]),

  "nand-universal": () =>
    truthTable("nand-universal", 2, ["NA", "AND", "OR"], ([a, b]) => [1 - a, a & b, a | b]),

  "xor-from-nand-chip": () => {
    const s = example("xor-from-nand-chip");
    truthTable("xor-from-nand-chip", 2, ["N", net(s, "U1", "4Y")], ([a, b]) => [1 - (a & b), a ^ b]);
  },

  // Inputs in switch order: A0, A1, B0, B1.
  "two-bit-comparator": () =>
    truthTable("two-bit-comparator", 4, ["EQ"], ([a0, a1, b0, b1]) => [+(a0 === b0 && a1 === b1)]),

  "decoder-2-to-4": () =>
    truthTable("decoder-2-to-4", 2, ["Y0", "Y1", "Y2", "Y3"], ([a0, a1]) =>
      [0, 1, 2, 3].map((k) => +(k === a0 + 2 * a1)),
    ),

  // Outputs are active low; S4 (OFF) high disables the chip.
  "decoder-74hc138": () => {
    const s = example("decoder-74hc138");
    const outs = Array.from({ length: 8 }, (_, k) => net(s, "U1", `~Y${k}`));
    truthTable("decoder-74hc138", 4, outs, ([a0, a1, a2, off]) =>
      outs.map((_, k) => +(off === 1 || k !== a0 + 2 * a1 + 4 * a2)),
    );
  },

  // Inputs in switch order: D0–D3, S0, S1 (64 rows).
  "multiplexer-4-to-1": () => truthTable("multiplexer-4-to-1", 6, ["Y"], (b) => [b[b[4] + 2 * b[5]]]),

  // One input at a time (and none): Y1 Y0 is its number, V says one is on.
  "encoder-4-to-2": () => {
    for (const k of [-1, 0, 1, 2, 3]) {
      const bits = [0, 1, 2, 3].map((j) => +(j === k));
      const want = k < 0 ? [0, 0, 0] : [k & 1, k >> 1, 1];
      expect(levels("encoder-4-to-2", bits, ["Y0", "Y1", "V"]), `D${k}`).toEqual(want);
    }
  },

  "bcd-seven-segment": () => {
    const s = example("bcd-seven-segment");
    const segs = [..."abcdefg"];
    const anodes = segs.map((seg) => net(s, "DS1", seg));
    for (let code = 0; code < 16; code++) {
      const bits = [0, 1, 2, 3].map((k) => (code >> k) & 1);
      const closed = Object.fromEntries(bits.map((b, k) => [`S${k + 1}`, { closed: b }]));
      const v = solve(edit(s, closed)).nodeVoltages;
      // A lit red segment sits near 1.8 V on its anode, a dark one at 0 V.
      const lit = segs.filter((_, k) => v[anodes[k]] > 1.2).join("");
      expect(lit, `code ${code}`).toBe(DIGITS[code] ?? "");
    }
  },
});
