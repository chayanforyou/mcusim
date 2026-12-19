/**
 * Every part kind, at every rotation, keeps its id and value clear of its own
 * ink: the symbol, pin rings and leads, read-outs and sliders (drawn with a
 * representative live state). Text extents are the `GLYPH` estimate of
 * `outline.tsx`, not measured from a rendered page.
 */
import { describe, expect, it } from "vitest";
import type { Pt, Rot } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import { boundsOf, corners, hits, inkOf, shapeHits, shrink } from "./ink";
import { defaultParams, PARTS, type PartKind } from "./registry";
import { BOARD_KINDS, designatorAt, designatorBoxes } from "./symbols";

/** Touching is fine; overlapping by more than this (canvas units) is not. */
const SLACK = 0.5;

const kinds = (Object.keys(PARTS) as PartKind[]).filter((k) => !PARTS[k].netLabel);

/** Clashes between a part's id / value boxes and its own ink, as readable strings. */
export function selfClashes(part: Part): string[] {
  const d = designatorAt(part);
  if (!d) return [];
  const boxes = designatorBoxes(part, d);
  const block = boundsOf(boxes.flatMap(corners));
  // A board's id sits inside its frame by design (see `boardDesignator`).
  const enclosing = (pts: Pt[]) => {
    const b = boundsOf(pts);
    return b[0] <= block[0] && b[1] <= block[1] && b[2] >= block[2] && b[3] >= block[3];
  };
  const ink = inkOf(part).filter(
    (s) => !(BOARD_KINDS.includes(part.kind) && "area" in s && !s.text && enclosing(s.area)),
  );
  const out = boxes.length > 1 && hits(shrink(boxes[0], SLACK), boxes[1]) ? ["id / value"] : [];
  for (const [k, box] of boxes.entries()) {
    const hit = ink.find((s) => shapeHits(s, shrink(box, SLACK)));
    if (hit)
      out.push(
        `${k ? "value" : "id"} / ${"seg" in hit ? "stroke" : hit.text ? `text "${hit.text}"` : "body"}`,
      );
  }
  return out;
}

describe.each(kinds)("%s", (kind) => {
  it.each([0, 1, 2, 3] as Rot[])("rot %i: id and value clear of its own drawing", (rot) => {
    const part: Part = {
      id: `${PARTS[kind].prefix}12`,
      kind,
      at: [400, 400],
      rot,
      params: defaultParams(kind),
      ...(kind === "subckt" ? { ports: ["in", "out", "vcc", "gnd"] } : {}),
    };
    expect(selfClashes(part)).toEqual([]);
  });
});
