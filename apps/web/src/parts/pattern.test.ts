/** Pattern generator: text parsing (as the engine) and its outputs in a run (real wasm engine). */
import { describe, expect, it } from "vitest";
import { circuit, netlistOf, R, tran } from "./fixtures";
import { formatPattern, parsePattern } from "./pattern";

describe("pattern generator", () => {
  it("parses hex, binary and comments, and formats back", () => {
    expect(parsePattern("01 0x02, b100 # three\nFF")).toEqual([1, 2, 4, 255]);
    expect(parsePattern("12 zz")).toMatch("'zz'");
    expect(parsePattern("0B B1 b101 0b1 bA")).toEqual([0x0b, 0xb1, 5, 1, 0xba]);
    expect(parsePattern("# none")).toBe("the pattern has no words");
    expect(parsePattern("100")).toMatch("not a byte");
    expect(formatPattern([1, 2, 3, 4, 5, 6, 7, 8, 255])).toBe("01 02 03 04 05 06 07 08\nFF");
  });

  it("plays its words at the step rate, then holds the last one", () => {
    const nets = ["d0", "d1", "d2", "", "", "", "", "", "clk"];
    const s = circuit([
      { kind: "patternGen", id: "PG1", nets, params: { rate: 1000, loop: 0 }, text: "05 02 07" },
      R(10e3, "d0", "0"),
      R(10e3, "d1", "0"),
      R(10e3, "d2", "0"),
      R(10e3, "clk", "0"),
    ]);
    const r = tran(netlistOf(s), 6e-3, 10e-6);
    const at = (net: string, t: number) => r.nodeVoltages[net][r.time.findIndex((x) => x >= t)];
    const word = (t: number) => ["d0", "d1", "d2"].reduce((w, n, b) => w + (at(n, t) > 2.5 ? 1 << b : 0), 0);
    expect([0.5e-3, 1.5e-3, 2.5e-3, 3.5e-3, 5.5e-3].map(word)).toEqual([5, 2, 7, 7, 7]);
    // CLK: high in the first half of each step, low once the pattern has ended.
    expect(at("clk", 0.25e-3)).toBeGreaterThan(4.5);
    expect(at("clk", 0.75e-3)).toBeLessThan(0.5);
    expect(at("clk", 1.25e-3)).toBeGreaterThan(4.5);
    expect(at("clk", 4.25e-3)).toBeLessThan(0.5);
  });

  it("loops", () => {
    const s = circuit([
      { kind: "patternGen", id: "PG1", nets: ["d0"], params: { rate: 1000, loop: 1 }, text: "01 00" },
      R(10e3, "d0", "0"),
    ]);
    const r = tran(netlistOf(s), 5e-3, 10e-6);
    const at = (t: number) => r.nodeVoltages.d0[r.time.findIndex((x) => x >= t)] > 2.5;
    expect([0.5e-3, 1.5e-3, 2.5e-3, 3.5e-3, 4.5e-3].map(at)).toEqual([true, false, true, false, true]);
  });
});
