/** Fuse in the real wasm engine. */
import { describe, expect, it } from "vitest";
import { circuit, dc, netlistOf, partCurrentsAt, R, tran, V } from "./fixtures";

/** 10 V through fuse F1 (1 A) into `ohms`. */
const loaded = (ohms: number) =>
  circuit([V(10, "in"), { kind: "fuse", id: "F1", nets: ["in", "out"] }, R(ohms, "out", "0")]);

describe("fuse", () => {
  it("passes a current below its rating with only its cold resistance", () => {
    const v = dc(netlistOf(loaded(20))).nodeVoltages;
    expect(10 - v.out).toBeCloseTo((10 / 20.05) * 0.05, 5);
  });

  it("blows above its rating, already while finding the operating point", () => {
    expect(dc(netlistOf(loaded(5))).nodeVoltages.out).toBeLessThan(1e-6);
  });

  it("stays open after the overload is gone", () => {
    // 20 Ω, plus 4 Ω switched across it from 2 ms to 3 ms: 3 A for a moment.
    const s = circuit([
      V(10, "in"),
      { kind: "fuse", id: "F1", nets: ["in", "out"] },
      R(20, "out", "0"),
      R(4, "out", "x"),
      {
        kind: "pulseVoltage",
        nets: ["g", "0"],
        params: { v1: 0, v2: 5, delay: 2e-3, width: 1e-3, period: 1, rise: 1e-6, fall: 1e-6 },
      },
      { kind: "nmos", model: "IRF540N", nets: ["x", "g", "0"] },
    ]);
    const r = tran(netlistOf(s), 6e-3, 10e-6);
    const at = (t: number) => r.nodeVoltages.out[r.time.findIndex((u) => u >= t)];
    expect(at(1e-3)).toBeGreaterThan(9.9);
    expect(at(2.5e-3)).toBeLessThan(0.01);
    expect(at(5e-3)).toBeLessThan(0.01);
  });

  it("tells the symbol when it has blown, with the fuse current on its pins", () => {
    const shown = (ohms: number) => partCurrentsAt(loaded(ohms), 1e-4).F1;
    const ok = shown(20);
    expect(ok[0]).toBeCloseTo(10 / 20.05, 4);
    expect(ok[1]).toBeCloseTo(-10 / 20.05, 4);
    expect(ok[2]).toBe(0);
    const blown = shown(5);
    expect(Math.abs(blown[0])).toBeLessThan(1e-6);
    expect(blown[2]).toBe(1);
  });
});
