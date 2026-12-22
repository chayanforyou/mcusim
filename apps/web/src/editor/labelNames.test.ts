import { describe, expect, it } from "vitest";
import { EXAMPLES } from "@/examples";
import { circuit, dc } from "@/parts/fixtures";
import { isNetName, labelEffect, namedVolts } from "./labelNames";
import { connectivity } from "./netlist";

const load = (net: string, id = "R9") => ({
  kind: "resistor" as const,
  id,
  nets: [net, "0"],
  params: { ohms: 1000 },
});
type Specs = Parameters<typeof circuit>[0];
/** The volts supplied by label name. */
const supplied = (specs: Specs) => {
  const s = circuit(specs);
  const { supplies } = connectivity(s);
  return Object.fromEntries(
    Object.entries(supplies).map(([id, volts]) => [s.parts.find((p) => p.id === id)!.text, volts]),
  );
};

describe("net label names", () => {
  it("read voltages and ordinary names", () => {
    expect(["5V", "+3.3v", "3V3", "-12V", "1v8"].map(namedVolts)).toEqual([5, 3.3, 3.3, -12, 1.8]);
    expect(["V5", "0V", "5", "VCC", "5VA"].map(namedVolts)).toEqual([null, null, null, null, null]);
    expect(["out", "5V", "3.3V", "-12V"].every(isNetName)).toBe(true);
    expect(["5", "3.3", "a b", ""].some(isNetName)).toBe(false);
  });

  it("say what they do", () => {
    expect(labelEffect("GND", undefined)).toBe("Ground");
    expect(labelEffect("vcc", 5)).toBe("Supplies this net: 5 V");
    expect(labelEffect("5V", undefined)).toContain("its own supply");
    expect(labelEffect("out", undefined)).toBeNull();
  });
});

describe("labels that supply their net", () => {
  it("are a source from ground, by volts or VCC", () => {
    const s = circuit([load("3.3V", "R1"), load("VCC", "R2"), load("-12V", "R3"), load("out", "R4")]);
    const { netlist, warnings } = connectivity(s);
    expect(warnings).toEqual([]);
    const { nodeVoltages } = dc(netlist);
    expect(nodeVoltages["3.3V"]).toBeCloseTo(3.3);
    expect(nodeVoltages.VCC).toBeCloseTo(5);
    expect(nodeVoltages["-12V"]).toBeCloseTo(-12);
    expect(nodeVoltages.out).toBeCloseTo(0);
  });

  it("only name a net that has its supply", () => {
    const battery = (net: string) => ({
      kind: "battery" as const,
      id: "B1",
      nets: [net, "0"],
      params: { volts: 9 },
    });
    for (const specs of [
      [battery("5V"), load("5V")],
      [{ ...battery("5V"), params: { volts: 0 } }, load("5V")],
      // Through a switch, an ammeter, a diode, a coil.
      [battery("a"), { kind: "switch", id: "S1", nets: ["a", "VCC"] }, load("VCC")],
      [battery("a"), { kind: "ammeter", id: "AM1", nets: ["a", "VCC"] }, load("VCC")],
      [battery("a"), { kind: "diode", id: "D1", nets: ["a", "5V"] }, load("5V")],
      [battery("a"), { kind: "inductor", id: "L1", nets: ["a", "5V"] }, load("5V")],
    ] as Specs[])
      expect(supplied(specs)).toEqual({});
    // A resistor is a load: it does not make a supply of the other end.
    const pullUp = { kind: "resistor" as const, id: "R1", nets: ["9V", "3.3V"], params: { ohms: 1e4 } };
    expect(supplied([battery("9V"), pullUp])).toEqual({ "3.3V": 3.3 });
  });

  it("change no example: each has its supplies drawn", () => {
    for (const example of EXAMPLES) expect(connectivity(example.build()).supplies, example.id).toEqual({});
  });
});
