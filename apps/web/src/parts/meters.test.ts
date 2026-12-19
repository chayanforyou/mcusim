/**
 * Voltmeter, ammeter and function generator parts in a circuit (real wasm engine).
 */
import { describe, expect, it } from "vitest";
import { TraceBuffer } from "@/engine/trace";
import { counterReading, meterReading, powerReading } from "@/lib/meter";
import { circuit, netlistOf, R, tran, V } from "./fixtures";
import { WAVES } from "@/engine/live";

describe("meters", () => {
  it("the ammeter carries the branch current, + in, − out, with no voltage drop", () => {
    const s = circuit([V(5, "vin"), { kind: "ammeter", nets: ["vin", "x"] }, R(1e3, "x", "0")]);
    const r = tran(netlistOf(s), 1e-4, 1e-5);
    const at = (a: number[]) => a[a.length - 1];
    expect(at(r.branchCurrents.AM2)).toBeCloseTo(5e-3, 9);
    expect(at(r.nodeVoltages.x)).toBeCloseTo(5, 9);
  });

  it("the voltmeter loads the circuit like a 10 MΩ DMM", () => {
    // 10 MΩ / 10 MΩ divider: the meter across the bottom pulls 2.5 V to 1.667 V.
    const s = circuit([
      V(5, "vin"),
      R(10e6, "vin", "m"),
      R(10e6, "m", "0"),
      { kind: "voltmeter", nets: ["m", "0"] },
    ]);
    const r = tran(netlistOf(s), 1e-4, 1e-5);
    expect(r.nodeVoltages.m[r.time.length - 1]).toBeCloseTo(5 / 3, 6);
  });
});

describe("wattmeter", () => {
  it("reads real power, apparent power and power factor of an RL load", () => {
    // 10 V peak, 50 Hz into 10 Ω + 31.83 mH (X = 10 Ω): Irms 0.5 A at 45°.
    const s = circuit([
      { kind: "sineVoltage", nets: ["vin", "0"], params: { amplitude: 10, freq: 50 } },
      { kind: "wattmeter", id: "WM1", nets: ["vin", "x", "x", "0"] },
      R(10, "x", "y"),
      { kind: "inductor", nets: ["y", "0"], params: { henries: 10 / (2 * Math.PI * 50) } },
    ]);
    const r = tran(netlistOf(s), 0.2, 20e-6);
    const buf = new TraceBuffer();
    buf.append(
      ["t", "v:x", "i:WM1"],
      new Float64Array(r.time.flatMap((t, k) => [t, r.nodeVoltages.x[k], r.branchCurrents.WM1[k]])),
    );
    const read = (mode: number) => powerReading(buf, { pos: "v:x" }, "i:WM1", mode, 40e-3)!;
    expect(read(0)).toBeCloseTo(2.5, 2);
    expect(read(1)).toBeCloseTo(10 / Math.SQRT2 / 2, 2);
    expect(read(2)).toBeCloseTo(Math.SQRT1_2, 3);
  });
});

describe("function generator", () => {
  /** Mean and RMS (AC) of `fg`'s output over the last 2 periods of 1 kHz. */
  function measure(params: Record<string, number>) {
    const s = circuit([
      { kind: "funcGen", nets: ["o", "0"], params: { freq: 1e3, amplitude: 2, offset: 1, ...params } },
      R(1e3, "o", "0"),
    ]);
    const r = tran(netlistOf(s), 4e-3, 2e-6);
    const buf = new TraceBuffer();
    buf.append(["t", "v:o"], new Float64Array(r.time.flatMap((t, k) => [t, r.nodeVoltages.o[k]])));
    const v = r.nodeVoltages.o;
    return {
      dc: meterReading(buf, { pos: "v:o" }, "dc", 2e-3)!,
      ac: meterReading(buf, { pos: "v:o" }, "ac", 2e-3)!,
      max: Math.max(...v),
      min: Math.min(...v),
    };
  }

  it("makes each waveform with its offset, peak and RMS", () => {
    // RMS of the AC part, for peak 2 V: sine √2, square 2, triangle and sawtooth 2/√3.
    const expected = [2 / Math.SQRT2, 2, 2 / Math.sqrt(3), 2 / Math.sqrt(3)];
    WAVES.forEach((_, wave) => {
      const m = measure({ wave });
      expect(m.dc).toBeCloseTo(1, 1);
      expect(m.ac).toBeCloseTo(expected[wave], 1);
      expect(m.max).toBeCloseTo(3, 2);
      expect(m.min).toBeCloseTo(-1, 2);
    });
  });

  it("drives a frequency counter: frequency, duty and pulse width", () => {
    const s = circuit([
      {
        kind: "funcGen",
        nets: ["o", "0"],
        params: { wave: 1, freq: 5e3, amplitude: 2.5, offset: 2.5, duty: 30 },
      },
      { kind: "freqCounter", nets: ["o"] },
    ]);
    const r = tran(netlistOf(s), 4e-3, 1e-6);
    const buf = new TraceBuffer();
    buf.append(["t", "v:o"], new Float64Array(r.time.flatMap((t, k) => [t, r.nodeVoltages.o[k]])));
    const read = (mode: number) => counterReading(buf, "v:o", mode, 2e-3, 2.5, 0.2)!;
    expect(read(0)).toBeCloseTo(5e3, -1);
    expect(read(2)).toBeCloseTo(30, 0);
    expect(read(3)).toBeCloseTo(60e-6, 6);
  });

  it("sets the square wave's duty cycle", () => {
    // 25 % high at +3 V, 75 % at −1 V: mean 0.
    expect(measure({ wave: 1, duty: 25 }).dc).toBeCloseTo(0, 1);
  });
});
