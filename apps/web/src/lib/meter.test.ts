import { describe, expect, it } from "vitest";
import { TraceBuffer } from "@/engine/trace";
import { counterReading, meterReading, newCounter, powerReading } from "./meter";

/** A buffer with `t`, `v:a`, `v:b` sampled from `f` at uneven steps. */
function buffer(f: (t: number) => [number, number], tstop: number) {
  const buf = new TraceBuffer();
  const rows: number[] = [];
  for (let t = 0, k = 0; t <= tstop; t += (k++ % 3 === 0 ? 0.5 : 1.5) * 1e-5) rows.push(t, ...f(t));
  buf.append(["t", "v:a", "v:b"], new Float64Array(rows));
  return buf;
}

describe("meterReading", () => {
  it("reads the mean of a DC signal with ripple, and the difference of two nodes", () => {
    const buf = buffer((t) => [5 + Math.sin(2 * Math.PI * 1e3 * t), 1], 0.05);
    expect(meterReading(buf, { pos: "v:a" }, "dc", 0.02)).toBeCloseTo(5, 3);
    expect(meterReading(buf, { pos: "v:a", neg: "v:b" }, "dc", 0.02)).toBeCloseTo(4, 3);
  });

  it("reads the true RMS of the AC part", () => {
    const buf = buffer((t) => [2 + 10 * Math.sin(2 * Math.PI * 50 * t), 0], 0.1);
    expect(meterReading(buf, { pos: "v:a" }, "ac", 0.04)).toBeCloseTo(10 / Math.SQRT2, 2);
    // A 0/5 V square wave, 50 % duty: 2.5 V RMS AC, 2.5 V DC.
    const sq = buffer((t) => [Math.floor(t * 2e3) % 2 ? 5 : 0, 0], 0.02);
    expect(meterReading(sq, { pos: "v:a" }, "ac", 0.01)!).toBeCloseTo(2.5, 1);
    expect(meterReading(sq, { pos: "v:a" }, "dc", 0.01)!).toBeCloseTo(2.5, 1);
  });

  it("is null without data or with a missing column", () => {
    expect(meterReading(new TraceBuffer(), { pos: "v:a" }, "dc", 1)).toBeNull();
    expect(
      meterReading(
        buffer(() => [1, 1], 1e-3),
        { pos: "v:x" },
        "dc",
        1,
      ),
    ).toBeNull();
  });
});

describe("counterReading", () => {
  // 0/5 V square, 2 kHz, 25 % duty.
  const buf = buffer((t) => [(t * 2e3) % 1 < 0.25 ? 5 : 0, 0], 0.02);
  const read = (mode: number) => counterReading(buf, "v:a", mode, 0.01, 2.5, 0.2)!;

  it("reads frequency, period, duty and pulse width over the gate", () => {
    expect(read(0)).toBeCloseTo(2e3, -1);
    expect(read(1)).toBeCloseTo(0.5e-3, 5);
    expect(read(2)).toBeCloseTo(25, 0);
    expect(read(3)).toBeCloseTo(0.125e-3, 5);
  });

  it("goes on counting when the first edges have left the buffer", () => {
    const small = new TraceBuffer(100);
    const counter = newCounter();
    const count = () => counterReading(small, "v:a", 4, 1, 2.5, 0.2, counter);
    for (let k = 0; k < 1000; k++) {
      small.append(["t", "v:a"], new Float64Array([k, k % 10 < 5 ? 0 : 5]));
      if (k % 37 === 0) count();
    }
    expect(count()).toBe(100);
    // Another threshold, or another run, starts over.
    expect(counterReading(small, "v:a", 4, 1, 6, 0.2, counter)).toBe(0);
    small.clear();
    small.append(["t", "v:a"], new Float64Array([0, 0, 1, 5]));
    expect(count()).toBe(1);
  });

  it("counts every rising edge", () => {
    expect(read(4)).toBeGreaterThanOrEqual(39);
    expect(read(4)).toBeLessThanOrEqual(41);
  });
});

describe("powerReading", () => {
  /** v = 10 sin(ωt), i = 2 sin(ωt − φ) at 50 Hz, sampled every 0.1 ms for 100 ms. */
  function sampled(phi: number) {
    const b = new TraceBuffer();
    const rows: number[] = [];
    for (let k = 0; k <= 1000; k++) {
      const t = k * 1e-4;
      const w = 2 * Math.PI * 50 * t;
      rows.push(t, 10 * Math.sin(w), 2 * Math.sin(w - phi));
    }
    b.append(["t", "v:a", "i:W"], new Float64Array(rows));
    return b;
  }

  it("in phase: P = S = Vrms·Irms, PF 1", () => {
    const b = sampled(0);
    expect(powerReading(b, { pos: "v:a" }, "i:W", 0, 40e-3)).toBeCloseTo(10, 2);
    expect(powerReading(b, { pos: "v:a" }, "i:W", 1, 40e-3)).toBeCloseTo(10, 2);
    expect(powerReading(b, { pos: "v:a" }, "i:W", 2, 40e-3)).toBeCloseTo(1, 4);
  });

  it("60° lag: half the real power, PF 0.5", () => {
    const b = sampled(Math.PI / 3);
    expect(powerReading(b, { pos: "v:a" }, "i:W", 0, 40e-3)).toBeCloseTo(5, 2);
    expect(powerReading(b, { pos: "v:a" }, "i:W", 2, 40e-3)).toBeCloseTo(0.5, 3);
  });

  it("no data, no reading", () => {
    expect(powerReading(new TraceBuffer(), { pos: "v:a" }, "i:W", 0, 1)).toBeNull();
  });
});
