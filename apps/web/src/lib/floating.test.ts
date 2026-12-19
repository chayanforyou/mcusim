import { describe, expect, it } from "vitest";
import { clampPos, EDGE, parsePos, placePanel, roomFor } from "./floating";

describe("floating panel position", () => {
  it("keeps the panel inside the area with a margin", () => {
    expect(clampPos({ x: 50, y: 40 }, [100, 40], [800, 600])).toEqual({ x: 50, y: 40 });
    expect(clampPos({ x: -30, y: 900 }, [100, 40], [800, 600])).toEqual({ x: EDGE, y: 600 - 40 - EDGE });
    expect(clampPos({ x: 790, y: -5 }, [100, 40], [800, 600])).toEqual({ x: 800 - 100 - EDGE, y: EDGE });
  });

  it("pins a panel wider than the area to its left edge", () => {
    expect(clampPos({ x: 100, y: 20 }, [400, 40], [300, 600])).toEqual({ x: EDGE, y: 20 });
  });

  it("centres a panel without a saved place at the top of the visible area", () => {
    expect(placePanel(null, [300, 40], [1000, 600])).toEqual({ x: 350, y: 12 });
    // Side panels opened: the area shrinks and the panel stays centred inside it.
    expect(placePanel(null, [300, 40], [340, 600])).toEqual({ x: 20, y: 12 });
  });

  it("keeps a dragged place unless it would leave the area", () => {
    expect(placePanel({ x: 40, y: 300 }, [300, 40], [1000, 600])).toEqual({ x: 40, y: 300 });
    expect(placePanel({ x: 600, y: 300 }, [300, 40], [700, 320])).toEqual({
      x: 700 - 300 - EDGE,
      y: 320 - 40 - EDGE,
    });
  });

  it("gives a panel at most the area's width less the margins, so it wraps instead of spilling over", () => {
    expect(roomFor([340, 600])).toBe(340 - 2 * EDGE);
    expect(roomFor([10, 600])).toBe(0);
  });

  it("reads only well-formed saved positions", () => {
    expect(parsePos('{"x":12,"y":30}')).toEqual({ x: 12, y: 30 });
    for (const bad of [null, "", "nope", "[]", '{"x":1}', '{"x":"1","y":2}', '{"x":1e999,"y":2}'])
      expect(parsePos(bad)).toBeNull();
  });
});
