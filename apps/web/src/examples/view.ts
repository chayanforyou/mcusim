/** Pure geometry for the examples dialog: thumbnail framing and arrow-key moves in the card grid. */
import type { Schematic } from "@/editor/model";
import { pinPositions } from "@/editor/netlist";
import { bodyCorners } from "@/parts/symbols";

/** A box in schematic units, as an SVG viewBox wants it. */
export interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The box holding every part (origin, pins and drawn body) and wire, padded by `pad`
 * so symbols drawn past their pins are not cut off. Null for an empty schematic.
 */
export function schematicBox(schematic: Schematic, pad = 30): ViewBox | null {
  const pts = [
    ...schematic.parts.flatMap((part) => [part.at, ...pinPositions(part), ...bodyCorners(part)]),
    ...schematic.wires.flatMap((wire) => [wire.a, wire.b]),
  ];
  if (!pts.length) return null;
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  const [x0, y0] = [Math.min(...xs) - pad, Math.min(...ys) - pad];
  return { x: x0, y: y0, w: Math.max(...xs) + pad - x0, h: Math.max(...ys) + pad - y0 };
}

const STEPS: Record<string, (cols: number) => number> = {
  ArrowLeft: () => -1,
  ArrowRight: () => 1,
  ArrowUp: (cols) => -cols,
  ArrowDown: (cols) => cols,
};

/**
 * Index the focus moves to from `at` in a grid of `count` cards laid out in `cols`
 * columns, for an arrow, Home or End key; null for other keys. Moves stop at the edges.
 */
export function gridStep(key: string, at: number, count: number, cols: number): number | null {
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const step = STEPS[key];
  if (!step) return null;
  const next = at + step(Math.max(1, cols));
  return next >= 0 && next < count ? next : at;
}
