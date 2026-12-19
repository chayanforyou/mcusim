import { describe, expect, it } from "vitest";
import { MAX_PIXELS, MAX_SIDE, padBox, rasterScale, unionBoxes } from "./geometry";

describe("unionBoxes", () => {
  it("covers every box and ignores empty groups at the origin", () => {
    const boxes = [
      { x: 100, y: 40, w: 20, h: 10 },
      { x: 0, y: 0, w: 0, h: 0 },
      { x: 90, y: 60, w: 50, h: 5 },
    ];
    expect(unionBoxes(boxes)).toEqual({ x: 90, y: 40, w: 50, h: 25 });
  });

  it("keeps a straight horizontal wire (zero height)", () => {
    expect(unionBoxes([{ x: -10, y: 5, w: 30, h: 0 }])).toEqual({ x: -10, y: 5, w: 30, h: 0 });
  });

  it("is null when nothing is drawn", () => {
    expect(unionBoxes([])).toBeNull();
    expect(unionBoxes([{ x: 0, y: 0, w: 0, h: 0 }])).toBeNull();
  });
});

describe("padBox", () => {
  it("adds the margin and snaps outwards to whole units", () => {
    expect(padBox({ x: 10.4, y: -3.2, w: 20.2, h: 5 }, 20)).toEqual({ x: -10, y: -24, w: 61, h: 46 });
  });
});

describe("rasterScale", () => {
  it("uses the preferred scale for ordinary drawings", () => {
    expect(rasterScale(800, 600)).toBe(2);
  });

  it("stays inside the side and pixel caps for huge drawings", () => {
    for (const [w, h] of [
      [20_000, 300],
      [6000, 6000],
    ]) {
      const s = rasterScale(w, h);
      expect(Math.max(w, h) * s).toBeLessThanOrEqual(MAX_SIDE + 1e-6);
      expect(w * h * s * s).toBeLessThanOrEqual(MAX_PIXELS + 1e-3);
    }
  });
});
