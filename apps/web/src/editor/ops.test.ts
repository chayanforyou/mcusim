import { describe, expect, it } from "vitest";
import { DIVIDER } from "./fixtures";
import { historyReducer, initHistory } from "./history";
import { PARTS } from "@/parts/registry";
import { emptySchematic, onlyPart, type Schematic } from "./model";
import { connectivity, pinPositions } from "./netlist";
import { samePoint, onSegmentInterior } from "./geometry";
import { apply, canRename, copy, nextId, paste, type Edit } from "./ops";
import { parseSchematic } from "./storage";

describe("ops", () => {
  it("numbers new parts per prefix", () => {
    let s = apply(emptySchematic(), { type: "addPart", kind: "resistor", at: [0, 0] });
    s = apply(s, { type: "addPart", kind: "resistor", at: [100, 0] });
    s = apply(s, { type: "addPart", kind: "capacitor", at: [200, 0] });
    expect(s.parts.map((p) => p.id)).toEqual(["R1", "R2", "C1"]);
    expect(s.parts[0].params).toEqual({ ohms: 1000 });
    expect(nextId("R", ["R1", "R7", "RX"])).toBe("R8");
  });

  it("turns a voltage source into another waveform and back, wired as before, its settings kept", () => {
    const v = (s: Schematic) => s.parts.find((p) => p.id === "V1")!;
    const sine = apply(DIVIDER, { type: "setKind", id: "V1", kind: "sineVoltage" });
    expect(v(sine)).toMatchObject({ kind: "sineVoltage", params: { amplitude: 5, freq: 50 } });
    expect(connectivity(sine).nets).toEqual(connectivity(DIVIDER).nets);
    const tuned = apply(sine, { type: "setParam", id: "V1", key: "freq", value: 440 });
    const dc = apply(tuned, { type: "setKind", id: "V1", kind: "dcVoltage" });
    expect(connectivity(dc).netlist).toEqual(connectivity(DIVIDER).netlist);
    expect(v(apply(dc, { type: "setKind", id: "V1", kind: "sineVoltage" })).params.freq).toBe(440);
    // Points come with their default, so the new source works at once; a file with it opens again.
    const pwl = apply(dc, { type: "setKind", id: "V1", kind: "pwlVoltage" });
    expect(v(pwl).text).toBe(PARTS.pwlVoltage.text!.default);
    expect(parseSchematic(JSON.stringify(pwl)).parts).toEqual(pwl.parts);
  });

  it("keeps connectivity when a part moves, re-routing wires orthogonally", () => {
    const s = apply(DIVIDER, { type: "move", selection: onlyPart("R1"), delta: [0, -20] });
    expect(s.parts.find((p) => p.id === "R1")!.at).toEqual([240, 100]);
    expect(s.wires.every((w) => w.a[0] === w.b[0] || w.a[1] === w.b[1])).toBe(true);
    expect(connectivity(s).netlist).toEqual(connectivity(DIVIDER).netlist);
  });

  it("never shorts a part while rotating it", () => {
    let s = DIVIDER;
    for (let i = 0; i < 4; i++) {
      s = apply(s, { type: "rotate", selection: onlyPart("R2") });
      const [a, b] = connectivity(s).nets.R2;
      expect(a).not.toBe(b);
      expect(s.wires.every((w) => w.a[0] === w.b[0] || w.a[1] === w.b[1])).toBe(true);
    }
    expect(s.parts).toEqual(DIVIDER.parts);
  });

  it("keeps a part wired to the same nets through two quarter turns", () => {
    let s = apply(DIVIDER, { type: "rotate", selection: onlyPart("R2") });
    s = apply(s, { type: "rotate", selection: onlyPart("R2") });
    const c = connectivity(s);
    expect([...c.nets.R2].sort()).toEqual(["gnd", "out"]);
    expect(c.warnings).toEqual([]);
  });

  it.each([7, 11, 23, 101, 999])("never shorts a part over random moves and turns (seed %i)", (start) => {
    let seed = start;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    let s = DIVIDER;
    for (let i = 0; i < 40; i++) {
      const id = ["V1", "R1", "R2"][rand(3)];
      const edit: Edit =
        rand(2) === 0
          ? { type: "rotate", selection: onlyPart(id) }
          : { type: "move", selection: onlyPart(id), delta: [(rand(5) - 2) * 20, (rand(5) - 2) * 20] };
      const next = apply(s, edit);
      // Dropping a pin onto an unrelated wire or pin joins nets on purpose; skip those.
      const before = pinPositions(s.parts.find((p) => p.id === id)!);
      const own = s.wires.filter((w) => before.some((q) => samePoint(q, w.a) || samePoint(q, w.b)));
      const others = s.parts.filter((p) => p.id !== id).flatMap(pinPositions);
      const drops = pinPositions(next.parts.find((p) => p.id === id)!).some(
        (q) =>
          others.some((o) => samePoint(o, q)) ||
          s.wires.some(
            (w) =>
              !own.includes(w) && (samePoint(w.a, q) || samePoint(w.b, q) || onSegmentInterior(q, w.a, w.b)),
          ),
      );
      if (drops) continue;
      s = next;
      const c = connectivity(s);
      for (const p of ["V1", "R1", "R2"]) expect(new Set(c.nets[p]).size, `step ${i}: ${p}`).toBe(2);
      expect(s.wires.every((w) => w.a[0] === w.b[0] || w.a[1] === w.b[1])).toBe(true);
    }
  });

  it("brings labels and grounds on a moved pin along", () => {
    let s = apply(emptySchematic(), { type: "addPart", kind: "resistor", at: [0, 0] });
    s = apply(s, { type: "addPart", kind: "label", at: [40, 0] });
    s = apply(s, { type: "addPart", kind: "ground", at: [200, 0] });
    s = apply(s, { type: "move", selection: onlyPart("R1"), delta: [0, 40] });
    expect(s.parts.map((p) => p.at)).toEqual([
      [0, 40],
      [40, 40],
      [200, 0],
    ]);
  });

  it("moves and rotates a multi-selection together", () => {
    const sel = { parts: ["R2"], wires: ["w4"] };
    const moved = apply(DIVIDER, { type: "move", selection: sel, delta: [40, 0] });
    expect(moved.parts.find((p) => p.id === "R2")!.at).toEqual([360, 200]);
    expect(moved.wires.find((w) => w.id === "w4")).toEqual({ id: "w4", a: [360, 120], b: [360, 160] });
    expect(connectivity(moved).netlist).toEqual(connectivity(DIVIDER).netlist);
    const turned = apply(DIVIDER, { type: "rotate", selection: sel });
    expect(turned.parts.find((p) => p.id === "R2")!.rot).toBe(2);
  });

  it("copies and pastes with fresh ids", () => {
    const clip = copy(DIVIDER, { parts: ["R1"], wires: ["w2"] });
    const { schematic, selection } = paste(DIVIDER, clip, [0, 200]);
    expect(selection.parts).toEqual(["R3"]);
    expect(selection.wires).toHaveLength(1);
    expect(schematic.parts.find((p) => p.id === "R3")!.at).toEqual([240, 320]);
    expect(apply(DIVIDER, { type: "paste", clip, delta: [0, 200] })).toEqual(schematic);
  });

  it("merges overlapping wires", () => {
    const s = apply(emptySchematic(), {
      type: "addWires",
      segments: [
        [
          [0, 0],
          [0, 0],
        ],
        [
          [0, 0],
          [40, 0],
        ],
        [
          [60, 0],
          [20, 0],
        ],
      ],
    });
    expect(s.wires).toEqual([{ id: "w1", a: [0, 0], b: [60, 0] }]);
  });

  it("validates renames", () => {
    expect(canRename(DIVIDER, "R1", "R2")).toBe(false);
    expect(canRename(DIVIDER, "R1", "1R")).toBe(false);
    expect(canRename(DIVIDER, "R1", "Rload")).toBe(true);
  });
});

describe("history", () => {
  it("undoes and redoes edits", () => {
    let h = initHistory(emptySchematic());
    h = historyReducer(h, { type: "edit", edit: { type: "addPart", kind: "ground", at: [0, 0] } });
    h = historyReducer(h, { type: "edit", edit: { type: "setName", name: "x" } });
    expect(h.present.name).toBe("x");
    h = historyReducer(h, { type: "undo" });
    h = historyReducer(h, { type: "undo" });
    expect(h.present.parts).toHaveLength(0);
    h = historyReducer(h, { type: "redo" });
    expect(h.present.parts).toHaveLength(1);
    // A new edit clears the redo stack.
    h = historyReducer(h, { type: "edit", edit: { type: "setName", name: "y" } });
    expect(h.future).toHaveLength(0);
  });

  it("ignores edits that change nothing", () => {
    const h = initHistory(DIVIDER);
    expect(
      historyReducer(h, {
        type: "edit",
        edit: { type: "move", selection: onlyPart("nope"), delta: [20, 0] },
      }),
    ).toBe(h);
  });
});

describe("storage", () => {
  it("round-trips the divider through JSON", () => {
    expect(parseSchematic(JSON.stringify(DIVIDER))).toEqual(DIVIDER);
  });

  it("rejects malformed files", () => {
    expect(() => parseSchematic("{}")).toThrow("not an mcusim file");
    const bad = { ...DIVIDER, parts: [{ ...DIVIDER.parts[0], kind: "flux" }] };
    expect(() => parseSchematic(bad)).toThrow("unknown kind");
    const badParam = { ...DIVIDER, parts: [{ ...DIVIDER.parts[0], params: { volts: "5" } }] };
    expect(() => parseSchematic(badParam)).toThrow("parameter volts");
  });

  it("gives a parameter added since a file was saved its default", () => {
    const old = {
      ...DIVIDER,
      parts: [{ ...DIVIDER.parts[0], params: {} }, ...DIVIDER.parts.slice(1)],
    };
    expect(parseSchematic(old).parts[0].params).toEqual({ volts: 5 });
  });
});
