/** In-amp, sample-and-hold, VCO and TL431 in the real wasm engine. */
import { describe, expect, it } from "vitest";
import { circuit, dc, netlistOf, R, tran, V } from "./fixtures";
import { IN_AMPS, TL431 } from "./linear";

describe("linear and timing parts", () => {
  it.each(IN_AMPS)("$name: gain 1 + 2·RF/RG on the difference, referred to REF", (t) => {
    // 5 mV difference on 2.5 V common mode; RG for gain 101; REF at 1 V; ±15 V (±5 V for the INA333).
    const rail = t.name === "INA333" ? 2.5 : 15;
    const rg = (2 * t.rf) / 100;
    const s = circuit([
      V(rail, "vcc"),
      V(-rail, "vee"),
      V(t.name === "INA333" ? 0.5 : 2.5, "cm"),
      V(5e-3, "ip", "cm"),
      V(1, "ref"),
      R(rg, "rg1", "rg2"),
      { kind: "inAmp", model: t.name, nets: ["cm", "ip", "rg1", "rg2", "out", "ref", "vcc", "vee"] },
    ]);
    expect(dc(netlistOf(s)).nodeVoltages.out).toBeCloseTo(1 + 101 * 5e-3, 2);
  });

  it("an LF398 tracks while LOGIC is high and holds when it falls", () => {
    // 1 kHz sine of 2 V; hold from 0.25 ms (the peak) on; 1 nF hold capacitor.
    const s = circuit([
      V(15, "vcc"),
      V(-15, "vee"),
      {
        kind: "sineVoltage",
        nets: ["in", "0"],
        params: { amplitude: 2, freq: 1e3, offset: 0, phase: 0, delay: 0, damping: 0 },
      },
      {
        kind: "pulseVoltage",
        nets: ["logic", "0"],
        params: { v1: 5, v2: 0, period: 0, width: 1, rise: 1e-7, fall: 1e-7, delay: 0.25e-3 },
      },
      { kind: "capacitor", nets: ["ch", "0"], params: { farads: 1e-9 } },
      { kind: "sampleHold", nets: ["in", "out", "ch", "logic", "0", "vcc", "vee"] },
    ]);
    const r = tran(netlistOf(s), 1e-3, 1e-6);
    const at = (x: number) => r.nodeVoltages.out[r.time.findIndex((u) => u >= x)];
    expect(at(0.1e-3)).toBeCloseTo(2 * Math.sin(2 * Math.PI * 0.1), 1);
    expect(at(0.9e-3)).toBeCloseTo(2, 1);
  });

  it("a VCO's frequency follows its control voltage", () => {
    const period = (vin: number) => {
      const s = circuit([
        V(vin, "vin"),
        { kind: "vco", nets: ["vin", "0", "out"], params: { fmin: 1e3, fmax: 11e3, vcc: 5 } },
        R(10e3, "out", "0"),
      ]);
      const r = tran(netlistOf(s), 5e-3, 2e-6);
      const out = r.nodeVoltages.out;
      const rises = r.time.filter((_, k) => k > 0 && out[k - 1] < 2.5 && out[k] >= 2.5);
      return (rises[rises.length - 1] - rises[0]) / (rises.length - 1);
    };
    expect(1 / period(0)).toBeCloseTo(1e3, -1);
    expect(1 / period(2.5)).toBeCloseTo(6e3, -1);
    expect(1 / period(5)).toBeCloseTo(11e3, -2);
  });

  it("a TL431 holds 2.495 V from REF to the anode, over its cathode current range", () => {
    // REF on the cathode: a 2.5 V reference fed through a resistor from 5 V and 12 V.
    const vk = (supply: number, ohms: number) =>
      dc(netlistOf(circuit([V(supply, "s"), R(ohms, "s", "k"), { kind: "tl431", nets: ["k", "0", "k"] }])))
        .nodeVoltages.k;
    expect(vk(5, 2.2e3)).toBeCloseTo(TL431.vref, 2);
    expect(vk(12, 220)).toBeCloseTo(TL431.vref, 2);
    expect(Math.abs(vk(12, 220) - vk(5, 2.2e3))).toBeLessThan(0.01);
    // With a divider R1 = 10k, R2 = 10k from the cathode: 2 · 2.495 V.
    const v = dc(
      netlistOf(
        circuit([
          V(12, "s"),
          R(1e3, "s", "k"),
          R(10e3, "k", "r"),
          R(10e3, "r", "0"),
          { kind: "tl431", nets: ["k", "0", "r"] },
        ]),
      ),
    ).nodeVoltages.k;
    expect(v).toBeCloseTo(2 * TL431.vref, 2);
  });
});
