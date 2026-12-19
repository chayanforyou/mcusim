import { describe, expect, it } from "vitest";
import { connectivity } from "@/editor/netlist";
import { parseSchematic, withGeometry } from "@/editor/storage";
import { pinNamesOf } from "@/parts/registry";
import { Sketch } from "./build";

describe("Sketch", () => {
  it("joins pins by name or number with straight and L-shaped wires", () => {
    const s = new Sketch("t")
      .add("V1", "dcVoltage", [100, 200])
      .add("R1", "resistor", [220, 120])
      .wire("V1.1", [100, 120], "R1.1")
      .wire("R1.2", [300, 120], [300, 280], "V1.2")
      .ground([200, 280])
      .done();
    const c = connectivity(s);
    expect(c.warnings).toEqual([]);
    expect(c.nets.V1[0]).toBe(c.nets.R1[0]);
    expect(c.nets.V1[1]).toBe(c.nets.R1[1]);
  });

  it("names a row of pins with a bus of labels", () => {
    const s = new Sketch("t")
      .add("U1", "chip", [300, 240], { model: "74HC161" })
      .bus(["U1.Q0", "U1.Q1"], ["a", "b"])
      .done();
    const names = pinNamesOf(s.parts[0])!;
    const nets = connectivity(s).nets.U1;
    expect([nets[names.indexOf("Q0")], nets[names.indexOf("Q1")]]).toEqual(["a", "b"]);
    expect(() => new Sketch("t").bus(["U1.Q0"], [])).toThrow(/1 pins, 0 nets/);
  });

  it("points each label away from the side of the part its pin is on", () => {
    const rots = (s: Sketch) =>
      s
        .done()
        .parts.filter((p) => p.kind === "label")
        .map((p) => p.rot);
    const pg = ["D0", "D7", "CLK"].map((q) => `PG1.${q}`);
    const la = ["D0", "D7"].map((q) => `LA1.${q}`);
    // Far pins of a tall pin column used to point up or down, into the part.
    expect(rots(new Sketch("t").add("PG1", "patternGen", [0, 0]).bus(pg, ["a", "b", "c"]))).toEqual([
      0, 0, 0,
    ]);
    expect(rots(new Sketch("t").add("LA1", "logicAnalyzer", [0, 0]).bus(la, ["a", "b"]))).toEqual([2, 2]);
    // Rotated a quarter turn clockwise, the right-hand pins face down.
    expect(
      rots(new Sketch("t").add("PG1", "patternGen", [0, 0], { rot: 1 }).bus(pg, ["a", "b", "c"])),
    ).toEqual([1, 1, 1]);
    // A transistor: the base faces sideways, collector and emitter up and down.
    const q = new Sketch("t")
      .add("Q1", "npn", [0, 0])
      .bus(["Q1.base", "Q1.collector", "Q1.emitter"], ["b", "c", "e"]);
    expect(rots(q)).toEqual([2, 3, 1]);
  });

  it("adds notes and settings that survive saving and are not part of the circuit", () => {
    const s = new Sketch("t")
      .add("R1", "resistor", [220, 120])
      .label("R1.1", "a")
      .label("R1.2", "b")
      .note([100, 40], "Drag the wiper", { size: 12, color: "grey" })
      .box([180, 80], [260, 160], "copper")
      .settings({ window: 2e-3, start: "zero" })
      .done();
    expect(s.notes).toEqual([
      { id: "n1", kind: "text", at: [100, 40], text: "Drag the wiper", size: 12, color: "grey" },
      { id: "n2", kind: "box", a: [180, 80], b: [260, 160], color: "copper" },
    ]);
    expect(parseSchematic(JSON.stringify(withGeometry(s)))).toEqual(s);
    expect(connectivity(s).netlist.elements).toHaveLength(1);
  });

  it("leaves notes and settings out when there are none", () => {
    const s = new Sketch("t").add("R1", "resistor", [0, 0]).done();
    expect("notes" in s || "sim" in s).toBe(false);
  });
});
