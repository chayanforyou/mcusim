/** Thyristor parts in the real wasm engine. */
import { describe, expect, it } from "vitest";
import { circuit, netlistOf, R, tran } from "./fixtures";

describe("thyristor parts", () => {
  it("a TRIAC fired by a DIAC from an RC network cuts the start of each half cycle", () => {
    // Classic dimmer: 230 V rms 50 Hz, 100 Ω lamp; 10 kΩ + 100 nF RC, DB3, BT136.
    const s = circuit([
      {
        kind: "sineVoltage",
        nets: ["ac", "0"],
        params: { offset: 0, amplitude: 325, freq: 50, delay: 0, damping: 0, phase: 0 },
      },
      R(100, "ac", "mt2"),
      R(10e3, "mt2", "rc"),
      { kind: "capacitor", nets: ["rc", "0"], params: { farads: 100e-9 } },
      { kind: "diac", model: "DB3", nets: ["rc", "g"] },
      { kind: "triac", model: "BT136-600", nets: ["mt2", "0", "g"] },
    ]);
    const r = tran(netlistOf(s), 0.06, 10e-6);
    const t = r.time;
    const v = r.nodeVoltages.mt2;
    const at = (x: number) => v[t.findIndex((u) => u >= x)];
    // Early in the half cycle the TRIAC blocks (full line voltage across it),
    // at the peak it conducts (about 1 V), in both polarities.
    expect(at(0.0405)).toBeGreaterThan(50);
    expect(Math.abs(at(0.045))).toBeLessThan(2);
    expect(at(0.0505)).toBeLessThan(-50);
    expect(Math.abs(at(0.055))).toBeLessThan(2);
  });
});
