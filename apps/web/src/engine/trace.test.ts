import { describe, expect, it } from "vitest";
import { liveSettings, snapSpeed, SPEEDS, timeScale } from "./live";
import { TraceBuffer } from "./trace";

const rows = (...r: number[][]) => new Float64Array(r.flat());

describe("TraceBuffer", () => {
  it("reads columns through a reader as through value and time, also once the ring has turned", () => {
    const buffer = new TraceBuffer(7);
    for (let k = 0; k < 20; k++) {
      buffer.append(["t", "v:a"], new Float64Array([k, k * k]));
      const [value, time, none] = [buffer.reader("v:a"), buffer.reader(), buffer.reader("v:x")];
      for (let i = 0; i < buffer.length; i++) {
        expect([time(i), value(i)]).toEqual([buffer.time(i), buffer.value("v:a", i)]);
        expect(none(i)).toBeNaN();
      }
      expect(buffer.indexAfter(k)).toBe(buffer.length);
      expect(buffer.indexAfter(k - 1)).toBe(buffer.length - 1);
    }
  });

  it("keeps the newest samples when full", () => {
    const b = new TraceBuffer(3);
    b.append(["t", "v:a"], rows([0, 10], [1, 11], [2, 12], [3, 13]));
    expect(b.length).toBe(3);
    expect([b.start, b.end]).toEqual([1, 3]);
    expect([0, 1, 2].map((i) => b.value("v:a", i))).toEqual([11, 12, 13]);
  });

  it("fills a column that appears mid-run with NaN before it existed", () => {
    const b = new TraceBuffer();
    b.append(["t", "v:a"], rows([0, 1]));
    b.append(["t", "v:a", "i:R1"], rows([1, 2, 5e-3]));
    b.append(["t", "v:a"], rows([2, 3]));
    expect(b.value("i:R1", 0)).toBeNaN();
    expect(b.value("i:R1", 1)).toBe(5e-3);
    expect(b.value("i:R1", 2)).toBeNaN();
    expect(b.columns()).toEqual(["v:a", "i:R1"]);
  });

  it("keeps every sample while its storage grows, and the newest once full", () => {
    const b = new TraceBuffer(60_000);
    const chunk = (from: number, n: number, probe: boolean) =>
      new Float64Array(
        Array.from({ length: n }, (_, k) => [
          from + k,
          -(from + k),
          ...(probe ? [2 * (from + k)] : []),
        ]).flat(),
      );
    let t = 0;
    for (; t < 20_000; t += 3000) b.append(["t", "v:a"], chunk(t, 3000, false));
    // A probe added after the storage grew: NaN before, values after.
    for (; t < 70_000; t += 3000) b.append(["t", "v:a", "i:R1"], chunk(t, 3000, true));
    expect(b.length).toBe(60_000);
    expect([b.start, b.end]).toEqual([t - 60_000, t - 1]);
    for (const i of [0, 1, 4095, 4096, 16_383, 16_384, 59_999]) {
      const at = t - 60_000 + i;
      expect([b.time(i), b.value("v:a", i), b.value("i:R1", i)]).toEqual([
        at,
        -at,
        at < 21_000 ? NaN : 2 * at,
      ]);
    }
    b.clear();
    b.append(["t", "v:b"], chunk(0, 5000, false));
    expect([b.length, b.value("v:b", 4999), b.value("v:a", 0)]).toEqual([5000, -4999, NaN]);
  });

  it("keeps more samples of a circuit with few nets, within its memory", () => {
    const capacity = (columns: number) => {
      const b = new TraceBuffer();
      b.append(["t", ...Array.from({ length: columns - 1 }, (_, k) => `v:n${k}`)], new Float64Array(columns));
      return b.capacity;
    };
    expect([2, 16, 60].map(capacity)).toEqual([1_000_000, 2 ** 19, 200_000]);
  });

  it("finds and interpolates by time", () => {
    const b = new TraceBuffer();
    b.append(["t", "v:a"], rows([0, 0], [1, 10], [3, 30]));
    expect(b.indexAt(2)).toBe(2);
    expect(b.indexAt(9)).toBe(3);
    expect(b.sample("v:a", 2)).toBe(20);
    expect(b.sample("v:a", 1)).toBe(10);
    expect(b.sample("v:a", 4)).toBeNaN();
  });

  it("notifies subscribers", () => {
    const b = new TraceBuffer();
    let calls = 0;
    const off = b.subscribe(() => calls++);
    b.append(["t"], rows([0]));
    off();
    b.clear();
    expect(calls).toBe(1);
    expect(b.version).toBe(2);
  });
});

describe("live settings", () => {
  const src = (volts: object | number) =>
    ({ elements: [{ kind: "voltageSource", id: "V1", pos: "a", neg: "0", volts }] }) as never;

  it("shows the fastest source at about two periods per second", () => {
    const s = liveSettings(src({ shape: "sine", offset: 0, amplitude: 1, freq: 50 }));
    expect(s.speed).toBe(0.05); // 2 × 20 ms = 40 ms/s, snapped to 50 ms/s
    expect(s.params.maxStep).toBeCloseTo(20e-3 / 200, 12);
    expect(timeScale(src({ shape: "pulse", v1: 0, v2: 1, period: 1e-3 }))).toBe(1e-3);
    expect(timeScale(src(5))).toBe(5e-3);
    // Any microcontroller runs in real time, whatever else is in the circuit.
    for (const chip of ["ATmega328P", "STM32F103C8", "ESP8266", "ESP32", "PIC16F84A", "dsPIC30F2010"]) {
      const n: { elements: unknown[] } = src(5);
      n.elements.push({ kind: "logic", id: "U1", chip, pins: [] });
      expect(timeScale(n as never)).toBe(0.5);
    }
  });

  it("offers 1-2-5 speeds", () => {
    expect(SPEEDS.slice(0, 4)).toEqual([1e-6, 2e-6, 5e-6, 1e-5]);
    expect(snapSpeed(0.03)).toBe(0.02);
    expect(snapSpeed(0.04)).toBe(0.05);
  });
});
