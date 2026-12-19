import { describe, expect, it } from "vitest";
import { TraceBuffer } from "@/engine/trace";
import { busValue, CMOS_5V, cmosThresholds, digitize, edgeStats, levelAt, logicSupply } from "./analyzer";

/** A buffer with `v:a` sampled every 1 ms from `f(t)`. */
function sampled(f: (t: number) => number, n = 101) {
  const b = new TraceBuffer();
  const rows = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) [rows[2 * i], rows[2 * i + 1]] = [i * 1e-3, f(i * 1e-3)];
  b.append(["t", "v:a"], rows);
  return b;
}

describe("logic analyzer", () => {
  // 0 → 5 V ramp over 10 ms, high until 40 ms, then a ramp back down.
  const trapezoid = (t: number) => (t < 0.01 ? 500 * t : t < 0.04 ? 5 : Math.max(0, 5 - 500 * (t - 0.04)));

  it("finds edges at the threshold crossings", () => {
    const d = digitize(sampled(trapezoid), "v:a", 0, 0.1, CMOS_5V);
    expect(d.start).toBe(false);
    expect(d.edges.map((e) => e.high)).toEqual([true, false]);
    expect(d.edges[0].t).toBeCloseTo(0.007, 9); // 3.5 V rising
    expect(d.edges[1].t).toBeCloseTo(0.047, 9); // 1.5 V falling
  });

  it("a window starting before the data takes the first decided level as its start", () => {
    const d = digitize(sampled(trapezoid), "v:a", -1, 0.1, CMOS_5V);
    expect(d.start).toBe(false);
    expect(d.edges.map((e) => e.high)).toEqual([true, false]);
    // Data that starts high: no edge invented at the start.
    const high = digitize(
      sampled(() => 5),
      "v:a",
      -1,
      0.1,
      CMOS_5V,
    );
    expect(high).toEqual({ start: true, edges: [] });
  });

  it("holds its level between the thresholds (hysteresis)", () => {
    // Noise around 2.5 V after a clean high never reads as an edge.
    const b = sampled((t) => (t < 0.02 ? 5 : 2.5 + 0.8 * Math.sin(t * 2000)));
    const d = digitize(b, "v:a", 0, 0.1, CMOS_5V);
    expect(d.start).toBe(true);
    expect(d.edges).toEqual([]);
  });

  it("takes the level at the window start from earlier samples", () => {
    const d = digitize(sampled(trapezoid), "v:a", 0.02, 0.1, CMOS_5V);
    expect(d.start).toBe(true);
    expect(d.edges).toHaveLength(1);
    expect(levelAt(d, 0.03)).toBe(true);
    expect(levelAt(d, 0.06)).toBe(false);
  });

  it("measures frequency and duty cycle of a square wave", () => {
    // 100 Hz, 30 % duty, fast edges.
    const sq = (t: number) => (((t * 100) % 1) + 1e-9 < 0.3 ? 5 : 0);
    const b = sampled(sq, 1001);
    const d = digitize(b, "v:a", 0, 1, CMOS_5V);
    const s = edgeStats(d, 0, 1);
    expect(s.rising).toBe(100); // 0.01 s … 1 s
    expect(s.freq).toBeCloseTo(100, 6);
    expect(s.duty).toBeCloseTo(0.3, 2);
  });

  it("reads channels as a bus word", () => {
    expect(busValue([true, false, true, true])).toBe(0b1101);
    expect(busValue([true, null])).toBeNull();
    expect(busValue([])).toBeNull();
  });
});

describe("default thresholds", () => {
  it("follow the supply", () => {
    expect(CMOS_5V).toEqual({ low: 1.5, high: 3.5 });
    expect(cmosThresholds(3.3)).toEqual({ low: 0.99, high: 2.31 });
  });

  it("take the lowest logic supply in the circuit, 5 V without one", () => {
    const part = (params: Record<string, number>) => ({ params });
    expect(logicSupply([part({ ohms: 1000 })])).toBe(5);
    expect(logicSupply([part({ vcc: 5 }), part({ vcc: 3.3 }), part({ farads: 1e-6 })])).toBe(3.3);
  });
});
