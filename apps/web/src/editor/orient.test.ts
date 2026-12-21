import { describe, expect, it } from "vitest";
import { GRID } from "./geometry";
import { DIVIDER } from "./fixtures";
import { emptySchematic, onlyPart, type Part } from "./model";
import { connectivity, pinPositions } from "./netlist";
import { apply, type Edit } from "./ops";
import { flipped, type FlipAxis } from "./orient";
import { parseSchematic, withGeometry } from "./storage";

const npn = (o: Partial<Part> = {}): Part => ({
  id: "Q1",
  kind: "npn",
  at: [100, 60],
  rot: 0,
  params: {},
  ...o,
});
const pins = (p: Part) => pinPositions(p).map(([x, y]) => `${x},${y}`);
const mirror = (axis: FlipAxis, p: Part) =>
  pinPositions(p).map(([x, y]) => (axis === "horizontal" ? `${200 - x},${y}` : `${x},${120 - y}`));

describe("flipping", () => {
  it.each(["horizontal", "vertical"] as const)("mirrors the pins (%s) however the part is turned", (axis) => {
    for (const rot of [0, 1, 2, 3] as const)
      for (const flip of [undefined, true]) {
        const p = npn({ rot, flip });
        expect(pins(flipped(p, axis))).toEqual(mirror(axis, p));
      }
  });

  it("twice the same way gives the part back, and both ways a half turn", () => {
    const p = npn({ rot: 1, nameSide: "left" });
    expect(flipped(p, "horizontal").nameSide).toBe("right");
    expect(flipped(flipped(p, "horizontal"), "horizontal")).toEqual(p);
    expect(flipped(flipped(npn(), "horizontal"), "vertical")).toEqual(npn({ rot: 2 }));
  });

  it("only turns a net label", () => {
    const label = npn({ kind: "label", text: "out" });
    expect(flipped(label, "horizontal")).toEqual({ ...label, rot: 2 });
    expect(flipped(label, "vertical")).toEqual(label);
  });

  it("keeps the circuit connected, one part or all of it", () => {
    const all = { parts: DIVIDER.parts.map((p) => p.id), wires: DIVIDER.wires.map((w) => w.id) };
    for (const selection of [onlyPart("R1"), onlyPart("V1"), all])
      for (const axis of ["horizontal", "vertical"] as const) {
        const edit: Edit = { type: "flip", selection, axis };
        const once = apply(DIVIDER, edit);
        expect(connectivity(once).nets).toEqual(connectivity(DIVIDER).nets);
        expect(connectivity(once).warnings).toEqual([]);
      }
  });

  it("flips a part in place, back again the second time", () => {
    const s = { ...emptySchematic(), parts: [npn(), npn({ id: "LCD1", kind: "lcd", at: [400, 0] })] };
    const box = (x: typeof s, i: number) => {
      const xs = pinPositions(x.parts[i]).map((p) => p[0]);
      return [Math.min(...xs), Math.max(...xs)];
    };
    s.parts.forEach(({ id }, i) => {
      const edit: Edit = { type: "flip", selection: onlyPart(id), axis: "horizontal" };
      const once = apply(s, edit);
      expect(box(once, i)).toEqual(box(s, i));
      expect(once.parts[i].at.every((v) => v % GRID === 0)).toBe(true);
      expect(apply(once, edit)).toEqual(s);
    });
  });

  it("is kept in a file", () => {
    const s = { ...emptySchematic(), parts: [npn({ flip: true })] };
    expect(parseSchematic(JSON.stringify(withGeometry(s))).parts[0].flip).toBe(true);
  });

  it("places a part the way it was flipped in hand", () => {
    const s = apply(emptySchematic(), { type: "addPart", kind: "npn", at: [100, 60], rot: 2, flip: true });
    expect(pins(s.parts[0])).toEqual(mirror("horizontal", npn()));
  });
});
