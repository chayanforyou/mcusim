/**
 * Every example opens with its title written on the canvas, and with its hint
 * (what to press, drag or watch) on a smaller line under it when it has one.
 * Both are ordinary text notes, set above the top-left of the circuit so they
 * clear every part, wire, flag and label. The examples dialog's thumbnails do
 * not draw notes, so the title does not shrink them.
 */
import type { Pt } from "@/editor/geometry";
import type { Note, Schematic } from "@/editor/model";
import { pinPositions } from "@/editor/netlist";
import { noteBounds } from "@/editor/notes";
import { netFlag } from "@/parts/netFlag";
import { bodyCorners, designatorAt, designatorBoxes } from "@/parts/symbols";
import type { Example } from "./types";

/** Font sizes of the title and hint lines (world units), and the clearance above the circuit. */
export const TITLE = { size: 18, hint: 14, gap: 20 } as const;
/** Longest hint, in characters. */
export const HINT_MAX = 60;
/** Line height of a text note, in em (as `notes.ts` measures it). */
const LINE = 1.25;

/** Everything drawn for `s`: parts with their bodies, ids and flags, wires and notes; null when empty. */
function drawnBounds(s: Schematic): [number, number] | null {
  const pts: Pt[] = [
    ...s.parts.flatMap((p) => {
      const d = designatorAt(p);
      const text = d
        ? designatorBoxes(p, d).flatMap(([x0, y0, x1, y1]): Pt[] => [
            [x0, y0],
            [x1, y1],
          ])
        : [];
      return [
        p.at,
        ...pinPositions(p),
        ...bodyCorners(p),
        ...text,
        ...(p.kind === "label" ? netFlag(p).outline : []),
      ];
    }),
    ...s.wires.flatMap((w) => [w.a, w.b]),
    ...(s.notes ?? []).flatMap(noteBounds),
  ];
  return pts.length ? [Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1]))] : null;
}

/** `s` with a title note (and a hint note under it) above the top-left of everything drawn. */
export function withTitle(s: Schematic, title: string, hint?: string): Schematic {
  const top = drawnBounds(s);
  if (!top) return s;
  const height = TITLE.size * LINE + (hint ? TITLE.hint * LINE : 0);
  const at: Pt = [Math.floor(top[0]), Math.floor(top[1] - TITLE.gap - height)];
  const notes: Note[] = [{ id: "title", kind: "text", at, text: title, size: TITLE.size, color: "grey" }];
  if (hint) {
    notes.push({
      id: "hint",
      kind: "text",
      at: [at[0], at[1] + TITLE.size * LINE],
      text: hint,
      size: TITLE.hint,
      color: "grey",
    });
  }
  return { ...s, notes: [...notes, ...(s.notes ?? [])] };
}

/** `e`, building its schematic with the title (and hint) on the canvas. */
export const titled = (e: Example): Example => ({ ...e, build: () => withTitle(e.build(), e.title, e.hint) });
