import { describe, expect, it } from "vitest";
import { clampPos, EDGE, panelSize, panelWidth, parsePanel, placePanel, resizePanel } from "./floating";

describe("floating tool panels", () => {
  it("keeps a panel inside the area with a margin", () => {
    expect(clampPos({ x: 50, y: 40 }, [100, 40], [800, 600])).toEqual({ x: 50, y: 40 });
    expect(clampPos({ x: -30, y: 900 }, [100, 40], [800, 600])).toEqual({ x: EDGE, y: 600 - 40 - EDGE });
    expect(clampPos({ x: 100, y: 20 }, [400, 40], [300, 600])).toEqual({ x: EDGE, y: 20 });
  });

  /** The app's two panels: Drawing in the corner, Wiring to its left. */
  const DRAWING = { cols: 1, right: 0 };
  const WIRING = { cols: 6, right: panelWidth(1) + EDGE };

  it("starts side by side in the top right corner", () => {
    const drawing = placePanel({}, 4, DRAWING, [1000, 600]);
    expect(drawing).toEqual({ cols: 1, x: 1000 - EDGE - panelWidth(1), y: EDGE });
    const wiring = placePanel({}, 6, WIRING, [1000, 600]);
    expect(wiring).toEqual({ cols: 6, x: drawing.x - EDGE - panelWidth(6), y: EDGE });
  });

  it("never starts with one panel over the other", () => {
    for (let w = 160; w < 900; w += 10) {
      const wiring = placePanel({}, 6, WIRING, [w, 600]);
      expect(wiring.x).toBeGreaterThanOrEqual(EDGE);
      expect(wiring.x + panelWidth(wiring.cols), `${w}`).toBeLessThan(placePanel({}, 4, DRAWING, [w, 600]).x);
    }
  });

  it("pulls either side to whole columns and keeps the other side still", () => {
    const area = [1000, 600] as const;
    const from = { cols: 7, x: 300, y: 12 };
    expect(resizePanel(from, "right", -100, 7, area)).toEqual({ cols: 4, x: 300, y: 12 });
    const left = resizePanel(from, "left", 100, 7, area);
    expect(left.cols).toBe(4);
    expect(left.x + panelWidth(4)).toBe(300 + panelWidth(7));
    expect(resizePanel(from, "right", -900, 7, area).cols).toBe(1);
    expect(resizePanel(from, "right", 900, 7, area).cols).toBe(7);
  });

  it("stops widening at the area's edge", () => {
    const wide = resizePanel({ cols: 1, x: 200, y: 12 }, "right", 900, 7, [400, 600]);
    expect(wide.x + panelWidth(wide.cols)).toBeLessThanOrEqual(400 - EDGE);
  });

  it("gets taller as it gets narrower, and only a bar when folded", () => {
    const heights = [7, 4, 3, 1].map((cols) => panelSize(7, cols)[1]);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(new Set(heights).size).toBe(4);
    expect(panelSize(7, 1, true)[1]).toBeLessThan(panelSize(7, 7)[1]);
  });

  it("keeps the user's choices unless they do not fit", () => {
    const state = { pos: { x: 600, y: 300 }, cols: 7 };
    expect(placePanel(state, 7, WIRING, [1000, 600])).toEqual({ cols: 7, x: 600, y: 300 });
    expect(placePanel(state, 7, WIRING, [200, 600]).cols).toBe(4);
  });

  it("reads only well-formed saved choices", () => {
    const state = { pos: { x: 12, y: 30 }, cols: 2, folded: true };
    expect(parsePanel(JSON.stringify(state))).toEqual(state);
    for (const bad of [null, "", "nope", "[]", '{"pos":{"x":1}}', '{"cols":0}', '{"cols":"2"}'])
      expect(parsePanel(bad)).toEqual({});
  });
});
