import { describe, expect, it } from "vitest";
import { distToSegment, type Pt, type Rot } from "@/editor/geometry";
import { FLAG_LENGTH, FLAG_THICK, flagExtent, netFlag } from "./netFlag";

const AT: Pt = [100, 100];
/** Where the wire from the pin leaves: the side opposite the flag. */
const WIRE_ENDS: Pt[] = [
  [60, 100],
  [100, 60],
  [140, 100],
  [100, 140],
];
const wireEnd = (rot: Rot) => WIRE_ENDS[rot];

const span = (pts: Pt[], i: 0 | 1) => Math.max(...pts.map((q) => q[i])) - Math.min(...pts.map((q) => q[i]));

describe("net label", () => {
  it("has one small flag in every rotation, from the pin one grid step out", () => {
    for (const rot of [0, 1, 2, 3] as Rot[]) {
      const f = netFlag({ at: AT, rot, text: "vcc" });
      expect([span(f.outline, 0), span(f.outline, 1)].sort((a, b) => a - b)).toEqual([
        FLAG_THICK,
        FLAG_LENGTH,
      ]);
      expect(f.outline[0]).toEqual(AT);
      expect(f.vertical).toBe(rot % 2 === 1);
    }
    expect(FLAG_THICK).toBeLessThan(20);
  });

  it.each([0, 1, 2, 3] as Rot[])("rot %i: the name sits outside the flag, beyond its far end", (rot) => {
    const f = netFlag({ at: AT, rot, text: "lcd_d5" });
    const [x0, y0, x1, y1] = f.text.box;
    const [fx0, fy0] = [Math.min(...f.outline.map((q) => q[0])), Math.min(...f.outline.map((q) => q[1]))];
    const [fx1, fy1] = [Math.max(...f.outline.map((q) => q[0])), Math.max(...f.outline.map((q) => q[1]))];
    // Beyond the flag on its far side.
    const beyond = [x0 >= fx1, y0 >= fy1, x1 <= fx0, y1 <= fy0][rot];
    expect(beyond).toBe(true);
    // Clear of the pin and of the wire leaving it.
    const centre: Pt = [(x0 + x1) / 2, (y0 + y1) / 2];
    expect(Math.hypot(centre[0] - AT[0], centre[1] - AT[1])).toBeGreaterThan(FLAG_LENGTH);
    for (const corner of [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
    ] as Pt[]) {
      expect(distToSegment(corner, AT, wireEnd(rot))).toBeGreaterThan(FLAG_LENGTH);
    }
    // One text line thick across the flag: horizontal names read along it, vertical ones turned.
    expect(rot % 2 === 0 ? y1 - y0 : x1 - x0).toBeLessThan(20);
    expect(f.text.vertical).toBe(rot % 2 === 1);
  });

  it("the name's length grows away from the pin", () => {
    const short = netFlag({ at: AT, rot: 2, text: "a" }).text;
    const long = netFlag({ at: AT, rot: 2, text: "collector" }).text;
    expect(long.box[2]).toBe(short.box[2]);
    expect(long.box[0]).toBeLessThan(short.box[0]);
    const anchors = ([0, 1, 2, 3] as Rot[]).map((rot) => netFlag({ at: AT, rot, text: "a" }).text.anchor);
    expect(anchors).toEqual(["start", "end", "end", "start"]);
  });

  it("its extent covers the flag and the name", () => {
    const e = flagExtent({ at: AT, rot: 0, text: "button" });
    expect(Math.max(...e.map((q) => q[0]))).toBe(netFlag({ at: AT, rot: 0, text: "button" }).text.box[2]);
    expect(e).toContainEqual(AT);
  });
});
