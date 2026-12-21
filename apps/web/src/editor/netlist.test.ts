import { describe, expect, it } from "vitest";
import { DIVIDER } from "./fixtures";
import type { Part, Schematic, Wire } from "./model";
import { defaultParams, PARTS, type PartKind } from "@/parts/registry";
import { connectivity, pinPositions } from "./netlist";

const part = (p: Partial<Part> & Pick<Part, "id" | "kind" | "at">): Part => ({ rot: 0, params: {}, ...p });
const wire = (id: string, a: [number, number], b: [number, number]): Wire => ({ id, a, b });
const doc = (parts: Part[], wires: Wire[] = []): Schematic => ({ version: 1, name: "t", parts, wires });

describe("pinPositions", () => {
  it("rotates pins clockwise on screen", () => {
    const r = part({ id: "R1", kind: "resistor", at: [100, 100], rot: 1 });
    expect(pinPositions(r)).toEqual([
      [100, 60],
      [100, 140],
    ]);
  });
});

describe("connectivity", () => {
  it("extracts the divider", () => {
    const c = connectivity(DIVIDER);
    expect(c.warnings).toEqual([]);
    expect(c.netlist.elements).toEqual([
      { kind: "voltageSource", id: "V1", pos: "N1", neg: "gnd", volts: 12 },
      { kind: "resistor", id: "R1", a: "N1", b: "out", ohms: 10e3 },
      { kind: "resistor", id: "R2", a: "out", b: "gnd", ohms: 5e3 },
    ]);
    // Ground sits on the middle of the bottom wire: a T-junction.
    expect(c.junctions).toContainEqual([220, 280]);
  });

  it("marks pins that touch nothing as loose", () => {
    const c = connectivity(
      doc(
        [
          part({ id: "R1", kind: "resistor", at: [0, 0], params: { ohms: 1 } }),
          part({ id: "R2", kind: "resistor", at: [80, 0], params: { ohms: 1 } }),
          part({ id: "R3", kind: "resistor", at: [0, 100], params: { ohms: 1 } }),
        ],
        [wire("w1", [-40, 100], [-40, 200])],
      ),
    );
    // R1 and R2 share a pin; R3's left pin has a wire, its right pin nothing.
    expect(c.loose).toEqual({ R1: [true, false], R2: [false, true], R3: [false, true] });
  });

  it("does not connect crossing wires", () => {
    const c = connectivity(
      doc(
        [part({ id: "R1", kind: "resistor", at: [0, 0], params: { ohms: 1 } })],
        [wire("w1", [-40, 0], [-40, 100]), wire("w2", [-80, 50], [0, 50])],
      ),
    );
    expect(c.netAt.get("-40,50")).toBeUndefined();
    expect(c.netAt.get("-80,50")).not.toBe(c.netAt.get("-40,0"));
  });

  it("joins a wire end at another wire's corner", () => {
    const c = connectivity(
      doc(
        [],
        [wire("w1", [0, 0], [100, 0]), wire("w2", [100, 0], [100, 100]), wire("w3", [100, -100], [100, 0])],
      ),
    );
    expect(c.netAt.get("100,-100")).toBe(c.netAt.get("0,0"));
    expect(c.netAt.get("100,100")).toBe(c.netAt.get("0,0"));
    expect(c.junctions).toEqual([[100, 0]]);
  });

  it("joins overlapping collinear wires", () => {
    const c = connectivity(doc([], [wire("w1", [0, 0], [100, 0]), wire("w2", [60, 0], [200, 0])]));
    expect(c.netAt.get("200,0")).toBe(c.netAt.get("0,0"));
    // Each inner end lies on the other wire: one connection plus a pass-through.
    expect(c.junctions).toEqual([
      [100, 0],
      [60, 0],
    ]);
  });

  it("joins a pin on a wire's interior, but not a point just past the wire's end", () => {
    const c = connectivity(
      doc(
        [part({ id: "R1", kind: "resistor", at: [0, 0], params: { ohms: 1 } })],
        [wire("w1", [40, -100], [40, 100]), wire("w2", [40, 120], [40, 200])],
      ),
    );
    expect(c.nets.R1[1]).toBe(c.netAt.get("40,-100"));
    expect(c.junctions).toEqual([[40, 0]]);
    expect(c.netAt.get("40,120")).not.toBe(c.netAt.get("40,100"));
  });

  it("joins a point on a diagonal wire (hand-edited file), but not one beside it", () => {
    const c = connectivity(
      doc(
        [],
        [wire("w1", [0, 0], [100, 100]), wire("w2", [50, 50], [50, 200]), wire("w3", [60, 40], [60, -100])],
      ),
    );
    expect(c.netAt.get("50,200")).toBe(c.netAt.get("0,0"));
    expect(c.netAt.get("60,-100")).not.toBe(c.netAt.get("0,0"));
  });

  it("joins nets through same-named labels", () => {
    const c = connectivity(
      doc([
        part({ id: "R1", kind: "resistor", at: [0, 0], params: { ohms: 1 } }),
        part({ id: "R2", kind: "resistor", at: [200, 0], params: { ohms: 1 } }),
        part({ id: "NL1", kind: "label", at: [40, 0], text: "x" }),
        part({ id: "NL2", kind: "label", at: [160, 0], text: "x" }),
      ]),
    );
    expect(c.nets.R1[1]).toBe("x");
    expect(c.nets.R2[0]).toBe("x");
  });

  it("warns about open pins and a missing ground", () => {
    const c = connectivity(doc([part({ id: "R1", kind: "resistor", at: [0, 0], params: { ohms: 1 } })]));
    expect(c.warnings).toEqual(["R1 pins 1, 2 are not connected (left out of the simulation)"]);
    expect(c.netlist.elements).toEqual([]);
  });

  it("takes an unwired chip pin with a serial probe on it for a wired one", () => {
    const uno = doc([
      part({ id: "U1", kind: "arduinoUno", at: [0, 0], params: defaultParams("arduinoUno") }),
    ]);
    const wired = (s: Schematic) => {
      const { netlist, nets } = connectivity(s);
      const pins = JSON.stringify(netlist.elements);
      return nets.U1.filter((net) => pins.includes(`"${net}"`));
    };
    expect(wired(uno)).toEqual([]);
    const probed = { ...uno, serial: [{ at: "U1.D1", baud: 9600, sendTo: "U1.D0" }] };
    const { nets } = connectivity(probed);
    expect(wired(probed).sort()).toEqual([nets.U1[0], nets.U1[1]].sort());
  });

  it("treats a label named like the engine's ground node as ground", () => {
    for (const name of ["GND", "gnd", " Gnd ", "0"]) {
      const c = connectivity(
        doc([
          part({ id: "R1", kind: "resistor", at: [0, 0], params: { ohms: 1 } }),
          part({ id: "NL1", kind: "label", at: [-40, 0], text: "x" }),
          part({ id: "NL2", kind: "label", at: [40, 0], text: name }),
        ]),
      );
      expect(c.warnings).toEqual([]);
      expect(c.nets.R1).toEqual(["x", "gnd"]);
    }
  });

  it("joins a ground label and a ground symbol into one net", () => {
    const c = connectivity(
      doc([
        part({ id: "R1", kind: "resistor", at: [0, 0], params: { ohms: 1 } }),
        part({ id: "GND1", kind: "ground", at: [-40, 0] }),
        part({ id: "NL1", kind: "label", at: [40, 0], text: "GND" }),
      ]),
    );
    expect(c.nets.R1).toEqual(["gnd", "gnd"]);
    expect(c.netAt.get("40,0")).toBe("gnd");
  });

  it("names automatic nets without clashing with labels", () => {
    const c = connectivity(
      doc([
        part({ id: "R1", kind: "resistor", at: [0, 0], params: { ohms: 1 } }),
        part({ id: "NL1", kind: "label", at: [40, 0], text: "N1" }),
      ]),
    );
    expect(c.nets.R1).toEqual(["N2", "N1"]);
  });

  it("handles every part kind with default params, including pin-less ones", () => {
    const kinds = Object.keys(PARTS) as PartKind[];
    const parts = kinds.map((kind, i) =>
      part({ id: `P${i}`, kind, at: [i * 400, 0], params: defaultParams(kind) }),
    );
    // A subcircuit before it has ports, and a chip with an unknown model, have no pins.
    parts.push(
      part({ id: "X1", kind: "subckt", at: [0, 400] }),
      part({ id: "U1", kind: "chip", at: [400, 400], model: "nope" }),
    );
    expect(parts.filter((p) => pinPositions(p).length === 0).length).toBeGreaterThan(0);
    const c = connectivity(doc(parts));
    expect(c.nets.X1).toEqual([]);
  });
});
