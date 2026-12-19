/** Power (supply rail) and battery parts: netlist and the real wasm engine. */
import { describe, expect, it } from "vitest";
import { connectivity } from "@/editor/netlist";
import { circuit, dc, netlistOf, R } from "./fixtures";
import { CATALOG, COMMON_KINDS, defaultParams, PARTS } from "./registry";

describe("Power part", () => {
  it("is an ideal DC source from ground (node 0) to its one pin", () => {
    expect(PARTS.power.prefix).toBe("PWR");
    expect(defaultParams("power")).toEqual({ volts: 5 });
    const s = circuit([{ kind: "power", id: "PWR1", nets: ["vcc"] }, R(1e3, "vcc", "0")]);
    expect(netlistOf(s).elements).toContainEqual({
      kind: "voltageSource",
      id: "PWR1",
      pos: "vcc",
      neg: "0",
      volts: 5,
    });
  });

  it("5 V into a resistor to a ground symbol puts 5 V across it", () => {
    const s = circuit([{ kind: "power", nets: ["vcc"] }, R(1e3, "vcc", "0")]);
    const v = dc(netlistOf(s));
    expect(v.nodeVoltages.vcc).toBeCloseTo(5, 9);
  });

  it("needs no ground symbol: the source is referenced to node 0", () => {
    // 5 V rail through 1 kΩ into a 2 V rail: 3 mA, no ground symbol drawn.
    const s = circuit([
      { kind: "power", id: "PWR1", nets: ["a"] },
      R(1e3, "a", "b"),
      { kind: "power", id: "PWR2", nets: ["b"], params: { volts: 2 } },
    ]);
    expect(s.parts.some((p) => p.kind === "ground")).toBe(false);
    const { warnings, netlist } = connectivity(s);
    expect(warnings).toEqual([]);
    const v = dc(netlist);
    expect(v.nodeVoltages.a - v.nodeVoltages.b).toBeCloseTo(3, 9);
    expect(v.branchCurrents.PWR1).toBeCloseTo(-3e-3, 9);
  });

  it("an unconnected Power part is reported and left out", () => {
    const s = circuit([{ kind: "power", id: "PWR1", nets: [""] }, R(1e3, "x", "0")]);
    expect(connectivity(s).warnings.join()).toMatch(/PWR1 pin 1 is not connected/);
  });
});

describe("Battery part", () => {
  it("is a DC source with + on the top pin", () => {
    const s = circuit([{ kind: "battery", nets: ["p", "0"] }, R(1e3, "p", "0")]);
    expect(dc(netlistOf(s)).nodeVoltages.p).toBeCloseTo(9, 9);
  });
});

describe("palette", () => {
  it("lists Power and Battery under Sources and in the common parts, in the reference order", () => {
    const sources = CATALOG.find((g) => g.category === "Sources")!.items.map((i) => i.kind);
    expect(sources).toEqual(expect.arrayContaining(["power", "battery"]));
    expect(COMMON_KINDS).toEqual([
      "resistor",
      "capacitor",
      "led",
      "diode",
      "npn",
      "potentiometer",
      "pushButton",
      "switch",
      "battery",
      "dcVoltage",
      "power",
      "ground",
      "opamp",
      "timer555",
    ]);
  });
});
