/**
 * Board ids stay readable: they sit clear of the board's own pin names and
 * title block, and no example runs a wire or a net-label flag across them.
 * Text extents are estimates (`GLYPH`: 0.6 em advance per character, 0.75 em
 * ascent, 0.25 em descent), not measured from a rendered page.
 */
import { describe, expect, it } from "vitest";
import type { Pt, Rot } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import { netFlag } from "@/parts/netFlag";
import type { Box } from "@/parts/outline";
import { BOARD_KINDS, boardInkAt, bodyCorners, designatorAt, designatorBoxes } from "@/parts/symbols";
import { EXAMPLES } from "./index";

const hits = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** Whether segment a–b passes through the inside of `box` (Liang–Barsky clipping). */
function crosses([ax, ay]: Pt, [bx, by]: Pt, [x0, y0, x1, y1]: Box): boolean {
  const [dx, dy] = [bx - ax, by - ay];
  let [t0, t1] = [0, 1];
  for (const [p, q] of [
    [-dx, ax - x0],
    [dx, x1 - ax],
    [-dy, ay - y0],
    [dy, y1 - ay],
  ]) {
    if (p === 0) {
      if (q <= 0) return false;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  return t0 < t1;
}

/** Point-in-polygon (even-odd), for a flag outline covering a whole text box. */
function inside([x, y]: Pt, poly: Pt[]): boolean {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [poly[i], poly[j]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
  }
  return odd;
}

/** Whether a closed outline and a box share any area. */
function polygonHits(poly: Pt[], box: Box): boolean {
  const edges = poly.some((a, k) => crosses(a, poly[(k + 1) % poly.length], box));
  return edges || inside([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], poly);
}

describe("board designators", () => {
  const cases = BOARD_KINDS.flatMap((kind) =>
    ([0, 1, 2, 3] as Rot[]).flatMap((rot) =>
      ["", "hex"].map((text) => [kind, rot, text ? "with program" : "no program", text] as const),
    ),
  );

  it.each(cases)("%s rot %i, %s: clear of pin names, pins and the title block", (kind, rot, _, text) => {
    const part: Part = { id: "U12", kind, at: [400, 400], rot, params: {}, text };
    const d = designatorAt(part)!;
    const ink = boardInkAt(part)!;
    expect(d.value).toBe(text ? null : "no program");
    for (const b of designatorBoxes(part, d)) {
      expect(ink.taken.filter((o) => hits(b, o))).toEqual([]);
    }
  });

  it.each(BOARD_KINDS)("%s: inside the frame, off the wire and flag lane above it", (kind) => {
    for (const rot of [0, 1, 2, 3] as Rot[]) {
      const part: Part = { id: "U12", kind, at: [0, 0], rot, params: {}, text: "" };
      const frame = bodyCorners(part);
      const [x0, y0] = [Math.min(...frame.map((q) => q[0])), Math.min(...frame.map((q) => q[1]))];
      const [x1, y1] = [Math.max(...frame.map((q) => q[0])), Math.max(...frame.map((q) => q[1]))];
      for (const [bx0, by0, bx1, by1] of designatorBoxes(part, designatorAt(part)!)) {
        expect([bx0 > x0, by0 > y0, bx1 < x1, by1 < y1], `rot ${rot}`).toEqual([true, true, true, true]);
      }
    }
  });
});

describe.each(EXAMPLES.map((e) => [e.id, e] as const))("example %s", (_, e) => {
  it("runs no wire or net-label flag across a board's id or value", () => {
    const s = e.build();
    const clashes = s.parts
      .filter((p) => boardInkAt(p))
      .flatMap((board) =>
        designatorBoxes(board, designatorAt(board)!).flatMap((box) => [
          ...s.wires.filter((w) => crosses(w.a, w.b, box)).map((w) => `${board.id} / wire ${w.id}`),
          ...s.parts
            .filter((p) => p.kind === "label" && polygonHits(netFlag(p).outline, box))
            .map((p) => `${board.id} / flag ${p.id}`),
        ]),
      );
    expect(clashes).toEqual([]);
  });
});
