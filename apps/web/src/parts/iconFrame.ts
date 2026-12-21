/**
 * How a schematic symbol is framed in its palette icon (tests and the generator only; the
 * result is the table in `iconFrames.ts`). A lead is a straight stroke ending on a pin. Small
 * bodies keep long leads, so parts show at one scale (a capacitor stays smaller than an
 * op-amp); a body too large for that is drawn as large as it fits, with short stubs.
 */
import type { Pt } from "@/editor/geometry";
import { boundsOf, type Shape } from "./ink";
import type { Box } from "./outline";

/** Share of the icon box the framed drawing spans in its long direction. */
export const FILL = 0.88;
/** A lead stub beyond the body, as a share of the body's long side. */
const STUB = 0.2;
/** Leads of a smaller body run on until the drawing is this long, in symbol units. */
const SPAN = 60;

/** Icon frame: centre and side of the square viewBox, in symbol units, rounded to halves. */
export type Frame = [cx: number, cy: number, side: number];

const half = (v: number) => Math.round(v * 2) / 2;
const onPin = (q: Pt, pins: Pt[]) => pins.some((p) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5);

/** The frame for a symbol drawn as `shapes` (text left out) with pins at `pins`. */
export function frameOf(shapes: Shape[], pins: Pt[]): Frame {
  const all = boundsOf(shapes.flatMap((s) => ("seg" in s ? s.seg : s.area)));
  const leads = (s: Shape) => "seg" in s && (onPin(s.seg[0], pins) || onPin(s.seg[1], pins));
  const bodyPts = shapes.filter((s) => !leads(s)).flatMap((s) => ("seg" in s ? s.seg : s.area));
  const body: Box = bodyPts.length ? boundsOf(bodyPts) : all;
  const [w, h] = [body[2] - body[0], body[3] - body[1]];
  const stub = STUB * Math.max(w, h, 1);
  const [sx, sy] = [Math.max(stub, (SPAN - w) / 2), Math.max(stub, (SPAN - h) / 2)];
  // Grow the body box towards every side the drawing reaches beyond it, at most by the stubs.
  const box: Box = [
    Math.max(all[0], body[0] - sx),
    Math.max(all[1], body[1] - sy),
    Math.min(all[2], body[2] + sx),
    Math.min(all[3], body[3] + sy),
  ];
  const side = half(Math.max(box[2] - box[0], box[3] - box[1]) / FILL);
  // Centre what shows inside the square: leads it now reaches further along widen the drawing.
  let [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const pts = shapes.flatMap((s) => ("seg" in s ? s.seg : s.area));
  for (let k = 0; k < 4; k++) {
    const clamp = (v: number, c: number) => Math.min(c + side / 2, Math.max(c - side / 2, v));
    const [x0, y0, x1, y1] = boundsOf(pts.map(([x, y]): Pt => [clamp(x, cx), clamp(y, cy)]));
    [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  }
  return [half(cx), half(cy), side];
}
