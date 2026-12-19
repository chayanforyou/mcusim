/**
 * Darlington transistors, ULN2003A and optocouplers in circuits (real wasm
 * engine), against their datasheet's headline figures.
 */
import { describe, expect, it } from "vitest";
import { circuit, dc, netlistOf, R, tran, V } from "./fixtures";

describe("Darlington", () => {
  it("TIP122 switches 1 A with a Darlington's saturation voltage", () => {
    const s = circuit([
      V(12, "vcc"),
      V(5, "in"),
      R(12, "vcc", "c"),
      R(1e3, "in", "b"),
      { kind: "darlington", nets: ["c", "b", "0"], model: "TIP122" },
    ]);
    const v = dc(netlistOf(s)).nodeVoltages;
    // Datasheet: VCE(sat) ≤ 2 V at 3 A; VBE(on) ≤ 2.5 V.
    expect(v.c).toBeGreaterThan(0.6);
    expect(v.c).toBeLessThan(1.5);
    expect(v.b).toBeGreaterThan(1.1);
    expect(v.b).toBeLessThan(1.8);
  });

  it("TIP127 does the same as the PNP high-side switch", () => {
    const s = circuit([
      V(12, "vcc"),
      R(12, "c", "0"),
      R(1e3, "b", "0"),
      { kind: "darlington", nets: ["c", "b", "vcc"], model: "TIP127" },
    ]);
    const v = dc(netlistOf(s)).nodeVoltages;
    expect(12 - v.c).toBeGreaterThan(0.6);
    expect(12 - v.c).toBeLessThan(1.5);
  });

  it("BC517: current gain in the tens of thousands", () => {
    const s = circuit([
      V(10, "vcc"),
      R(10e6, "vcc", "b"),
      R(100, "vcc", "c"),
      { kind: "darlington", nets: ["c", "b", "0"], model: "BC517" },
    ]);
    const v = dc(netlistOf(s)).nodeVoltages;
    const gain = (10 - v.c) / 100 / ((10 - v.b) / 10e6);
    expect(gain).toBeGreaterThan(10e3);
  });
});

describe("ULN2003A", () => {
  it("sinks a relay-sized load on a high input and leaves the others off", () => {
    const nets = ["in1", "0", "", "", "", "", "", "0", "o1", "o2", "", "", "", "", "", "vcc"];
    nets[1] = "0"; // IN2 tied low
    const s = circuit([
      V(12, "vcc"),
      V(5, "in1"),
      R(100, "vcc", "o1"),
      R(100, "vcc", "o2"),
      { kind: "uln", nets, model: "ULN2003A" },
    ]);
    const v = dc(netlistOf(s)).nodeVoltages;
    // Datasheet: VCE(sat) ≤ 1.1 V at 100 mA.
    expect(v.o1).toBeGreaterThan(0.6);
    expect(v.o1).toBeLessThan(1.2);
    expect(v.o2).toBeCloseTo(12, 2);
  });
});

describe("optocoupler", () => {
  const opto = (model: string, rl: number) =>
    dc(
      netlistOf(
        circuit([
          V(5, "in"),
          V(5, "vcc"),
          R(380, "in", "a"),
          R(rl, "vcc", "c"),
          { kind: "opto", nets: ["a", "0", "c", "0"], model },
        ]),
      ),
    ).nodeVoltages;

  it("PC817: about 10 mA LED current saturates the output into 10 kΩ", () => {
    const v = opto("PC817", 10e3);
    expect(v.a).toBeGreaterThan(1.1);
    expect(v.a).toBeLessThan(1.3);
    expect(v.c).toBeLessThan(0.4);
  });

  it("collector current follows the CTR when the load allows more", () => {
    // 100 Ω could pass 50 mA; CTR 100 % at IF ≈ 10 mA gives about 10 mA.
    const pc = opto("PC817", 100);
    const iPC = (5 - pc.c) / 100;
    const iF = (5 - pc.a) / 380;
    expect(iPC / iF).toBeGreaterThan(0.8);
    expect(iPC / iF).toBeLessThan(1.2);
    const n25 = opto("4N25", 100);
    expect((5 - n25.c) / 100 / iF).toBeCloseTo(0.5, 1);
  });
});

describe("solid-state relay", () => {
  const ssr = (inputOhms: number) =>
    circuit([
      V(5, "in"),
      R(inputOhms, "in", "a"),
      { kind: "ssr", nets: ["a", "0", "l1", "load"] },
      V(24, "l1", "0"),
      R(100, "load", "0"),
    ]);

  it("switches the load on with the input LED lit and off without it", () => {
    // 5 V into 390 Ω: about 10 mA through the LED.
    expect(dc(netlistOf(ssr(390))).nodeVoltages.load).toBeCloseTo((24 * 100) / 100.1, 2);
    // 4.7 kΩ: under 1 mA, below the turn-on current.
    expect(dc(netlistOf(ssr(4.7e3))).nodeVoltages.load).toBeLessThan(0.01);
  });

  it("passes AC both ways", () => {
    const s = circuit([
      V(5, "in"),
      R(390, "in", "a"),
      { kind: "ssr", nets: ["a", "0", "l1", "load"] },
      { kind: "sineVoltage", nets: ["l1", "0"], params: { amplitude: 10, freq: 50 } },
      R(100, "load", "0"),
    ]);
    const r = tran(netlistOf(s), 20e-3, 50e-6);
    expect(Math.max(...r.nodeVoltages.load)).toBeGreaterThan(9.9);
    expect(Math.min(...r.nodeVoltages.load)).toBeLessThan(-9.9);
  });
});
