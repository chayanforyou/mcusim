import { describe, expect, it } from "vitest";
import { measure } from "./measure";

function sampled(f: (t: number) => number, tEnd: number, n: number) {
  const t = Array.from({ length: n + 1 }, (_, i) => (tEnd * i) / n);
  return { t, v: t.map(f) };
}

describe("measure", () => {
  it("sine: amplitude, mean, rms and frequency", () => {
    const { t, v } = sampled((x) => 1 + 2 * Math.sin(2 * Math.PI * 50 * x), 0.1, 20000);
    const m = measure(t, v)!;
    expect(m.min).toBeCloseTo(-1, 4);
    expect(m.max).toBeCloseTo(3, 4);
    expect(m.avg).toBeCloseTo(1, 4);
    expect(m.rms).toBeCloseTo(Math.sqrt(1 + 2), 4); // sqrt(dc² + (A/√2)²)
    expect(m.freq).toBeCloseTo(50, 3);
  });

  it("square wave on uneven samples", () => {
    // 1 Hz, 50 % duty, 1 µs edges, sampled only at the edges and mid-plateau.
    const t: number[] = [];
    const v: number[] = [];
    for (let k = 0; k < 8; k++) {
      const level = k % 2 ? 5 : 0;
      t.push(k * 0.5 + 1e-6, k * 0.5 + 0.2, k * 0.5 + 0.5);
      v.push(level, level, level);
    }
    const m = measure(t, v)!;
    expect(m.min).toBe(0);
    expect(m.max).toBe(5);
    expect(m.freq).toBeCloseTo(1, 2);
  });

  it("a steady level with solver noise on it has no frequency, small real ripple does", () => {
    const wave = (level: number, size: number) =>
      sampled((x) => level + size * Math.sin(2 * Math.PI * 50 * x), 0.1, 20000);
    const freq = (level: number, size: number, floor?: number) => {
      const { t, v } = wave(level, size);
      return measure(t, v, floor)!.freq;
    };
    expect(freq(12, 1e-7)).toBeNull();
    expect(freq(12, 1e-3)).toBeCloseTo(50, 2);
    // Around zero only the caller's floor tells noise from a small signal.
    expect(freq(0, 1e-10, 1e-9)).toBeNull();
    expect(freq(0, 1e-8, 1e-9)).toBeCloseTo(50, 2);
  });

  it("a level that flips at every sample is solver ringing, not a wave", () => {
    const t = Array.from({ length: 1000 }, (_, i) => i * 25e-6);
    expect(
      measure(
        t,
        t.map((_, i) => 0.85 + (i % 2) * 1e-4),
      )!.freq,
    ).toBeNull();
    // Four samples a period is a wave.
    expect(
      measure(
        t,
        t.map((_, i) => (i % 4 < 2 ? 0 : 5)),
      )!.freq,
    ).toBeCloseTo(10e3, 0);
  });

  it("handles flat, single and missing data", () => {
    expect(measure([0, 1], [2, 2])).toEqual({ min: 2, max: 2, avg: 2, rms: 2, freq: null });
    expect(measure([0], [-3])).toEqual({ min: -3, max: -3, avg: -3, rms: 3, freq: null });
    expect(measure([0, 1], [NaN, NaN])).toBeNull();
    expect(measure([0, 1, 2], [NaN, 4, 4])!.avg).toBe(4);
  });
});
