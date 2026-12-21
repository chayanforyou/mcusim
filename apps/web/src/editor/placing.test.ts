import { describe, expect, it } from "vitest";
import { pinPositions } from "./netlist";
import { apply } from "./ops";
import { emptySchematic, onlyPart } from "./model";
import { flipped, turned } from "./orient";
import { samePick, withLastTurn } from "./placing";

describe("placing turns", () => {
  it("turns a quarter at a time and wraps", () => {
    let p = turned({ kind: "resistor" });
    expect(p.rot).toBe(1);
    p = turned(turned(turned(p)));
    expect(p.rot).toBe(0);
  });

  it("tells picks apart by kind and model", () => {
    expect(samePick({ kind: "resistor" }, { kind: "resistor", rot: 2 })).toBe(true);
    expect(samePick({ kind: "resistor" }, { kind: "capacitor" })).toBe(false);
  });

  it("keeps the last turn only for the same pick", () => {
    expect(withLastTurn({ kind: "resistor" }, { kind: "resistor", rot: 3 })).toEqual({
      kind: "resistor",
      rot: 3,
    });
    expect(withLastTurn({ kind: "capacitor" }, { kind: "resistor", rot: 3 })).toEqual({ kind: "capacitor" });
    expect(withLastTurn({ kind: "npn" }, flipped({ kind: "npn" }, "vertical"))).toMatchObject({ flip: true });
    expect(withLastTurn({ kind: "resistor" }, null)).toEqual({ kind: "resistor" });
  });
});

describe("addPart with a turn", () => {
  it("defaults to no turn", () => {
    const s = apply(emptySchematic(), { type: "addPart", kind: "resistor", at: [100, 100] });
    expect(s.parts[0].rot).toBe(0);
  });

  it("places a part where placing it upright and then rotating it would put it", () => {
    for (const rot of [1, 2, 3] as const) {
      const turnedPlace = apply(emptySchematic(), { type: "addPart", kind: "resistor", at: [100, 60], rot });
      let rotated = apply(emptySchematic(), { type: "addPart", kind: "resistor", at: [100, 60] });
      for (let i = 0; i < rot; i++) rotated = apply(rotated, { type: "rotate", selection: onlyPart("R1") });
      expect(turnedPlace.parts[0].at).toEqual(rotated.parts[0].at);
      expect(turnedPlace.parts[0].rot).toBe(rotated.parts[0].rot);
      expect(pinPositions(turnedPlace.parts[0])).toEqual(pinPositions(rotated.parts[0]));
    }
  });
});
