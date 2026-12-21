import { describe, expect, it } from "vitest";
import { chromeInsets, fitClear, fitView, NO_INSETS } from "./fitView";

const OPTS = { margin: 28, minK: 0.25, maxK: 1.5 };

describe("chromeInsets", () => {
  it("reserves a top strip down to its bottom and corner buttons up to their top", () => {
    const strip = { left: 400, top: 12, right: 880, bottom: 60 };
    const zoom = { left: 1080, top: 560, right: 1268, bottom: 600 };
    expect(chromeInsets(1280, 612, [strip, zoom])).toEqual({ top: 60, right: 0, bottom: 52, left: 0 });
  });

  it("takes a strip moved to a side as that side's inset", () => {
    const strip = { left: 8, top: 100, right: 56, bottom: 500 };
    expect(chromeInsets(1280, 612, [strip])).toEqual({ ...NO_INSETS, left: 56 });
  });

  it("ignores chrome in the middle and chrome outside the canvas", () => {
    const middle = { left: 400, top: 280, right: 880, bottom: 330 };
    const outside = { left: 0, top: -60, right: 1280, bottom: -10 };
    expect(chromeInsets(1280, 612, [middle, outside])).toEqual(NO_INSETS);
  });
});

describe("fitView", () => {
  it("centres the bounds in the free area", () => {
    // 2000 × 1000 world units in a 1280 × 612 canvas with 60 / 52 px reserved.
    const v = fitView([0, 0, 2000, 1000], 1280, 612, { ...NO_INSETS, top: 60, bottom: 52 }, OPTS);
    expect(v.k).toBeCloseTo(Math.min((1280 - 56) / 2000, (500 - 56) / 1000));
    expect(v.x + 1000 * v.k).toBeCloseTo(640);
    expect(v.y + 500 * v.k).toBeCloseTo(60 + 250);
    // The bounds' top edge stays below the strip.
    expect(v.y).toBeGreaterThan(60);
  });

  it("leaves the margin, in screen pixels, at the limiting side", () => {
    // 1000 × 400 world units: the width limits, 28 px clear at each side.
    const v = fitView([0, 0, 1000, 400], 1280, 612, NO_INSETS, OPTS);
    expect(v.k).toBeCloseTo((1280 - 56) / 1000);
    expect(v.x).toBeCloseTo(28);
    expect(v.x + 1000 * v.k).toBeCloseTo(1280 - 28);
  });

  it("never zooms a small circuit past the fit cap", () => {
    expect(fitView([0, 0, 100, 100], 1280, 612, NO_INSETS, OPTS)).toEqual({ k: 1.5, x: 565, y: 231 });
  });

  it("puts the origin at the free centre of an empty document", () => {
    expect(fitView(null, 1000, 600, { ...NO_INSETS, top: 100 }, OPTS)).toEqual({ k: 1, x: 500, y: 350 });
  });

  it("ignores insets that leave no room", () => {
    const v = fitView([0, 0, 100, 100], 300, 200, { top: 150, right: 0, bottom: 100, left: 0 }, OPTS);
    // Centred in the whole canvas instead.
    expect(v.x + 50 * v.k).toBeCloseTo(150);
    expect(v.y + 50 * v.k).toBeCloseTo(100);
  });

  it("clamps the zoom to its range", () => {
    expect(fitView([0, 0, 1e6, 1e6], 1000, 600, NO_INSETS, OPTS).k).toBe(0.25);
  });
});

describe("fitClear", () => {
  const panel = { left: 900, top: 8, right: 1270, bottom: 78 };
  const seen = (b: readonly number[], v: { x: number; y: number; k: number }) => [
    b[0] * v.k + v.x,
    b[1] * v.k + v.y,
    b[2] * v.k + v.x,
    b[3] * v.k + v.y,
  ];

  it("centres the drawing in the whole canvas when it has nothing under the panel", () => {
    // A title at the top left, the circuit below it: the panel's corner is empty.
    const title = [0, 0, 300, 40] as const;
    const circuit = [0, 100, 1000, 600] as const;
    const v = fitClear([title, circuit], 1280, 612, [panel], OPTS);
    expect(v.k).toBeCloseTo((612 - 56) / 600);
    expect(seen(title, v)[1]).toBeCloseTo(28);
    expect(seen(circuit, v)[3]).toBeCloseTo(612 - 28);
  });

  it("keeps clear of the panel, inside the margin, when the drawing reaches its corner", () => {
    const all = [0, 0, 1200, 500] as const;
    const v = fitClear([all], 1280, 612, [panel], OPTS);
    const [x0, y0, x1, y1] = seen(all, v);
    expect(x1 < panel.left || y0 > panel.bottom).toBe(true);
    expect(x0).toBeGreaterThanOrEqual(28 - 1e-6);
    expect(y1).toBeLessThanOrEqual(612 - 28 + 1e-6);
    expect(v.k).toBeGreaterThanOrEqual(
      fitView([...all], 1280, 612, chromeInsets(1280, 612, [panel]), OPTS).k,
    );
  });

  it("puts the origin at the free centre of an empty document", () => {
    expect(fitClear([], 1000, 600, [], OPTS)).toEqual({ k: 1, x: 500, y: 300 });
  });
});
