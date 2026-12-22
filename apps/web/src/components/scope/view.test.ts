import { describe, expect, it } from "vitest";
import { TraceBuffer } from "@/engine/trace";
import { columnPath, decimate, extent, findTrigger, niceRange, niceStep } from "./view";

describe("scope view", () => {
  it("rounds steps up to 1-2-5", () => {
    expect([0.13, 0.2, 0.3, 0.7, 1.2].map(niceStep)).toEqual([0.2, 0.2, 0.5, 1, 2]);
  });

  it("fits data in eight whole divisions", () => {
    expect(niceRange(-5, 5)).toEqual({ min: -8, max: 8, div: 2 });
    expect(niceRange(0, 12)).toEqual({ min: -2, max: 14, div: 2 });
    const flat = niceRange(4, 4);
    expect(flat.min).toBeLessThan(4);
    expect(flat.max).toBeGreaterThan(4);
    const tiny = niceRange(0.001, 0.0012);
    expect(tiny.div).toBeCloseTo(0.00005, 12);
  });

  it("keeps each pixel column's extremes", () => {
    const b = new TraceBuffer();
    const rows: number[] = [];
    for (let i = 0; i <= 1000; i++) rows.push(i / 1000, Math.sin(i / 10));
    b.append(["t", "v:a"], new Float64Array(rows));
    const { lo, hi } = decimate(b, "v:a", 0, 1, 50);
    const [min, max] = extent(lo, hi);
    expect(min).toBeCloseTo(-1, 3);
    expect(max).toBeCloseTo(1, 3);
    expect(decimate(b, "v:missing", 0, 1, 10).lo.every(Number.isNaN)).toBe(true);
  });

  it("draws an edge inside a column without a spike", () => {
    // 5 V falling to 0 V inside column 1 of 4 (samples every 0.1 s).
    const b = new TraceBuffer();
    const rows: number[] = [];
    for (let i = 0; i < 40; i++) rows.push(i / 10, i < 15 ? 5 : 0);
    b.append(["t", "v:a"], new Float64Array(rows));
    const d = decimate(b, "v:a", 0, 4, 4);
    expect([d.first[1], d.last[1]]).toEqual([5, 0]);
    const path = [0, 1, 2].flatMap((x) => columnPath(d.lo[x], d.hi[x], d.first[x], d.last[x]));
    // Never back up once down.
    expect(path).toEqual([5, 5, 5, 5, 5, 5, 0, 0, 0, 0, 0, 0]);
    // A pulse within one column still shows both extremes.
    expect(columnPath(0, 5, 0, 0)).toEqual([0, 0, 5, 0]);
  });
});

describe("trigger and differential channels", () => {
  // 1 kHz sine of 2 V peak on `a`, 1 V DC on `b`, sampled every 10 µs.
  const buf = new TraceBuffer();
  const rows: number[] = [];
  for (let k = 0; k <= 500; k++) {
    const t = k * 1e-5;
    rows.push(t, 2 * Math.sin(2 * Math.PI * 1e3 * t), 1);
  }
  buf.append(["t", "v:a", "v:b"], new Float64Array(rows));

  it("finds the latest crossing in the asked direction, interpolated", () => {
    // Rising zero crossings at whole milliseconds.
    expect(findTrigger(buf, "v:a", undefined, 0, true, 0, 3.7e-3)).toBeCloseTo(3e-3, 9);
    // Falling crossings at 0.5 ms past.
    expect(findTrigger(buf, "v:a", undefined, 0, false, 0, 3.7e-3)).toBeCloseTo(3.5e-3, 9);
    // 1 V rising: sin = 0.5 at 1/12 of the period.
    expect(findTrigger(buf, "v:a", undefined, 1, true, 0, 3.7e-3)).toBeCloseTo(3e-3 + 1e-3 / 12, 7);
    expect(findTrigger(buf, "v:a", undefined, 3, true, 0, 5e-3)).toBeNull();
  });

  it("triggers and draws a channel against its reference", () => {
    // a − b crosses 0 rising where sin = 0.5.
    expect(findTrigger(buf, "v:a", "v:b", 0, true, 0, 3.7e-3)).toBeCloseTo(3e-3 + 1e-3 / 12, 7);
    const { lo, hi } = decimate(buf, "v:a", 0, 5e-3, 10, "v:b");
    expect(Math.min(...lo)).toBeCloseTo(-3, 2);
    expect(Math.max(...hi)).toBeCloseTo(1, 2);
  });

  it("ignores wiggles smaller than the hysteresis", () => {
    const n = new TraceBuffer();
    // Rises cleanly at 1 ms, then wiggles ±0.05 V around the level at 3 ms.
    const r: number[] = [];
    for (let k = 0; k <= 400; k++) {
      const t = k * 1e-5;
      r.push(t, t < 1e-3 ? -1 : t < 2e-3 ? 1 : k % 2 ? 0.05 : -0.05);
    }
    n.append(["t", "v:x"], new Float64Array(r));
    expect(findTrigger(n, "v:x", undefined, 0, true, 0, 4e-3, 0.5)!).toBeLessThan(1.01e-3);
    expect(findTrigger(n, "v:x", undefined, 0, true, 0, 4e-3)!).toBeGreaterThan(3e-3);
  });
});
