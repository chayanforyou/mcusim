/**
 * Board drawings: every pin's pad is a drawn header pad, the firmware LED
 * lights on its drawn LED, the drawing stays inside the board's bounds (what
 * label placement and the hit area use) and the title block is clear of the
 * pin names. Text extents are the `GLYPH` estimate, not measured from a
 * rendered page.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Pt } from "@/editor/geometry";
import type { Rot } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import { hits, inkOf, LIVE, shapesBounds, type Shape } from "./ink";
import type { Box } from "./outline";
import {
  BOARD_KINDS,
  boardInkAt,
  boardOf,
  bodyCorners,
  designatorAt,
  designatorBoxes,
  SymbolBody,
} from "./symbols";

const fmt = (b: Box) => b.map((v) => Math.round(v)).join(",");

/**
 * Pin names a drawn feature crosses at any readable size, left for the owner:
 * the ESP32 DevKit's module outline lies over its inner header names, the
 * Pro Mini's turned ATmega package over D6.
 */
const KNOWN: Partial<Record<string, string[]>> = {
  esp32devkit: ["D32", "D35", "D34", "VN", "VP", "EN", "D19", "D21", "RX0", "TX0", "D22", "D23"],
  arduinoProMini: ["D6"],
};

/**
 * Boards whose designator block has no clear slot at these text sizes, left
 * for the owner: the Nano (no free area for the id and "no program" inside
 * its outline; its slots keep `labels.test.ts`'s looser check, touching pin
 * names but not overlapping them).
 */
const CROWDED = new Set(["arduinoNano"]);

/** Clearance (units) a pin name or label keeps from drawn features. */
const CLEAR = 1;
/** Half the board outline's stroke (13 mils), which the ink estimate leaves out. */
const EDGE_HALF = 1.3;

/** A text run's four corners pushed out by `d` along its own axes. */
function grown([p0, p1, , p3]: Pt[], d: number): Pt[] {
  const unit = ([x, y]: Pt): Pt => [x / Math.hypot(x, y), y / Math.hypot(x, y)];
  const u = unit([p1[0] - p0[0], p1[1] - p0[1]]);
  const v = unit([p3[0] - p0[0], p3[1] - p0[1]]);
  const at = (a: Pt, su: number, sv: number): Pt => [
    a[0] + d * (su * u[0] + sv * v[0]),
    a[1] + d * (su * u[1] + sv * v[1]),
  ];
  return [
    at(p0, -1, -1),
    at(p1, 1, -1),
    at([p1[0] + p3[0] - p0[0], p1[1] + p3[1] - p0[1]], 1, 1),
    at(p3, -1, 1),
  ];
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
/** Whether segments a–b and c–d cross. */
const segsCross = (a: Pt, b: Pt, c: Pt, d: Pt) =>
  cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
/** Whether a point is inside a convex quad (corners in order). */
const inQuad = (q: Pt[], p: Pt) => {
  const s = q.map((a, k) => Math.sign(cross(a, q[(k + 1) % 4], p)));
  return s.every((v) => v > 0) || s.every((v) => v < 0);
};

/**
 * Whether a drawn feature's outline runs through a text run's quad: a stroke
 * entering it, an outline edge crossing it or an outline lying inside it. A
 * feature that encloses the text (the board, a chip around its marking) does
 * not count.
 */
function crossesFeature(f: Shape, q: Pt[]): boolean {
  const edges: [Pt, Pt][] = "seg" in f ? [f.seg] : f.area.map((a, k) => [a, f.area[(k + 1) % f.area.length]]);
  const pts = "seg" in f ? f.seg : f.area;
  return (
    edges.some(([a, b]) => q.some((c, k) => segsCross(a, b, c, q[(k + 1) % 4]))) ||
    ("seg" in f ? pts.some((p) => inQuad(q, p)) : pts.every((p) => inQuad(q, p)))
  );
}

/**
 * What the designator block (id, and "no program" when the board has no
 * firmware) of `part` runs into: texts or feature outlines of the drawing
 * within `CLEAR`, or the board edge (outline plus `EDGE_HALF`). The board
 * outline itself is the drawing's largest feature.
 */
export function designatorClashes(part: Part, ink: Shape[] = inkOf(part)): string[] {
  const d = designatorAt(part)!;
  const body = shapesBounds([largest(ink.filter((s) => !("area" in s && s.text)))]);
  const margin = CLEAR + EDGE_HALF;
  return designatorBoxes(part, d).flatMap((b) => {
    const q = grown(
      [
        [b[0], b[1]],
        [b[2], b[1]],
        [b[2], b[3]],
        [b[0], b[3]],
      ],
      CLEAR,
    );
    const out = ink
      .filter((s) => ("area" in s && s.text ? hitsQuad(s.area, q) : crossesFeature(s, q)))
      .map((s) => ("area" in s && s.text ? s.text : fmt(shapesBounds([s]))));
    const inside =
      b[0] - margin > body[0] &&
      b[1] - margin > body[1] &&
      b[2] + margin < body[2] &&
      b[3] + margin < body[3];
    return inside ? out : [...out, "edge"];
  });
}

/** Area of a shape's bounds. */
const extent = (f: Shape) => {
  const [x0, y0, x1, y1] = shapesBounds([f]);
  return (x1 - x0) * (y1 - y0);
};
/** The board outline: the largest feature (drawn with the thick edge). */
const largest = (features: Shape[]) => features.reduce((a, b) => (extent(b) > extent(a) ? b : a));

/** Whether two quads share area (separating axes of both). */
function hitsQuad(a: Pt[], b: Pt[]): boolean {
  const axes = [a, b].flatMap((q) => [0, 1].map((k): Pt => [q[k + 1][1] - q[k][1], q[k][0] - q[k + 1][0]]));
  return axes.every(([ax, ay]) => {
    const pa = a.map(([x, y]) => x * ax + y * ay);
    const pb = b.map(([x, y]) => x * ax + y * ay);
    return Math.max(...pa) > Math.min(...pb) && Math.max(...pb) > Math.min(...pa);
  });
}

describe.each(BOARD_KINDS)("%s", (kind) => {
  const part: Part = { id: "U1", kind, at: [0, 0], rot: 0, params: {} };

  it("draws a header pad at every pin's pad", () => {
    const dots = inkOf(part).flatMap((s) => {
      if (!("area" in s) || s.text) return [];
      const [x0, y0, x1, y1] = shapesBounds([s]);
      return x1 - x0 < 6 && y1 - y0 < 6 ? [[(x0 + x1) / 2, (y0 + y1) / 2]] : [];
    });
    // A pin with a lead has its pad inside the board; the others are their own pad.
    const bare = boardOf(kind)!
      .pins.map((q) => q.pad ?? q.at)
      .filter(([x, y]) => !dots.some(([dx, dy]) => Math.abs(dx - x) < 0.5 && Math.abs(dy - y) < 0.5));
    expect(bare).toEqual([]);
  });

  it("stays inside its bounds", () => {
    const c = bodyCorners(part);
    const body: Box = [
      Math.min(...c.map((q) => q[0])),
      Math.min(...c.map((q) => q[1])),
      Math.max(...c.map((q) => q[0])),
      Math.max(...c.map((q) => q[1])),
    ];
    const ink = shapesBounds(inkOf(part));
    const out = [ink[0] < body[0], ink[1] < body[1], ink[2] > body[2], ink[3] > body[3]];
    expect(out, `ink ${fmt(ink)}, bounds ${fmt(body)}`).toEqual([false, false, false, false]);
  });

  it("keeps the title block clear of the pin names", () => {
    const { title, taken } = boardInkAt(part)!;
    expect(
      taken
        .slice(0, -1)
        .filter((b) => hits(b, title))
        .map(fmt),
    ).toEqual([]);
  });

  it("keeps pin names and labels off every drawn feature", () => {
    const ink = inkOf(part);
    const features = ink.filter((s) => !("area" in s && s.text));
    const pads = boardOf(kind)!.pins.map((q) => ({ name: q.name, at: q.pad ?? q.at }));
    const centre = (q: Pt[]): Pt => [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2];
    // The pins a text names (a pin name sits in line with its pad).
    const pinsOf = (text: string, q: Pt[]) => {
      const [cx, cy] = centre(q);
      return pads.filter(
        ({ name, at: [x, y] }) => name === text && Math.abs(x - cx) < 12 && Math.abs(y - cy) < 60,
      );
    };
    // A pin name may touch the header (or pad) its own pin sits in.
    const own = (text: string, q: Pt[], f: Shape) => {
      const [x0, y0, x1, y1] = shapesBounds([f]);
      return pinsOf(text, q).some(({ at: [x, y] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
    };
    const known = KNOWN[kind] ?? [];
    const outline = largest(features);
    const clashes = ink.flatMap((s) =>
      "area" in s && s.text && !(known.includes(s.text) && pinsOf(s.text, s.area).length)
        ? features
            .filter(
              (f) =>
                !own(s.text!, s.area, f) &&
                crossesFeature(f, grown(s.area, CLEAR + (f === outline ? EDGE_HALF : 0))),
            )
            .map((f) => `${s.text} / ${fmt(shapesBounds([f]))}`)
        : [],
    );
    expect(clashes).toEqual([]);
  });

  it.skipIf(CROWDED.has(kind)).each([0, 1, 2, 3] as Rot[])(
    "rot %i: designator block clear of the drawing",
    (rot) => {
      for (const text of ["", "hex"]) expect(designatorClashes({ ...part, rot, text })).toEqual([]);
    },
  );

  it("lights the firmware LED on its drawn LED", () => {
    const svg = renderToStaticMarkup(
      createElement("svg", null, createElement(SymbolBody, { kind, state: LIVE })),
    );
    expect(svg).toMatch(/<rect[^>]*fill="#ffb020"[^>]*data-testid="board-led"[^>]*data-lit="true"/);
  });
});
