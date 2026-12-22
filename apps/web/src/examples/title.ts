/**
 * Every example opens with its title written on the canvas, and with its hint
 * (what to press, drag or watch) on a smaller line under it when it has one.
 * Both are ordinary text notes, set above the top-left of the circuit so they
 * clear every part, wire, flag and label. A caption (what the circuit does,
 * what to try) goes under the circuit in blue, left-aligned with it. The examples
 * dialog's thumbnails do not draw notes, so these do not shrink them.
 */
import type { Pt } from "@/editor/geometry";
import type { Note, NoteColor, Schematic } from "@/editor/model";
import { noteBounds } from "@/editor/notes";
import { drawnCorners, SYMBOL_REACH } from "@/parts/symbols";
import type { Example } from "./types";

/**
 * Font sizes of the title, hint and caption lines (world units), and the clearance between
 * them and the circuit.
 */
export const TITLE = { size: 24, hint: 16, caption: 16, gap: 20 } as const;
/** Longest hint, in characters. */
export const HINT_MAX = 60;
/** Longest caption line, in characters. */
export const CAPTION_MAX = 90;
/** Line height of a text note, in em (as `notes.ts` measures it). */
const LINE = 1.25;

/** The box [x0, y0, x1, y1] of everything drawn for `s` (parts with ids and flags, wires, notes). */
function drawnBounds(schematic: Schematic): [number, number, number, number] | null {
  const pts: Pt[] = [
    ...schematic.parts.flatMap(drawnCorners),
    ...schematic.wires.flatMap((wire) => [wire.a, wire.b]),
    ...(schematic.notes ?? []).flatMap(noteBounds),
  ];
  const [xs, ys] = [pts.map((q) => q[0]), pts.map((q) => q[1])];
  return pts.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : null;
}

/**
 * `s` with a title note (and a hint note under it) above the top-left of everything drawn, and
 * the caption lines under it, left-aligned with it.
 */
export function withTitle(
  schematic: Schematic,
  title: string,
  hint?: string,
  caption: string[] = [],
): Schematic {
  const box = drawnBounds(schematic);
  if (!box) return schematic;
  const text = (id: string, at: Pt, line: string, size: number, color: NoteColor): Note => ({
    id,
    kind: "text",
    at,
    text: line,
    size,
    color,
  });
  const height = TITLE.size * LINE + (hint ? TITLE.hint * LINE : 0);
  const at: Pt = [Math.floor(box[0]), Math.floor(box[1] - TITLE.gap - height)];
  const notes: Note[] = [text("title", at, title, TITLE.size, "ink")];
  if (hint) notes.push(text("hint", [at[0], at[1] + TITLE.size * LINE], hint, TITLE.hint, "grey"));
  // Clear of the symbols' strokes too (a ground's bars hang below its pin).
  const below = Math.ceil(box[3] + SYMBOL_REACH + TITLE.gap);
  caption.forEach((line, k) =>
    notes.push(
      text(`caption${k + 1}`, [at[0], below + k * TITLE.caption * LINE], line, TITLE.caption, "blue"),
    ),
  );
  return { ...schematic, notes: [...notes, ...(schematic.notes ?? [])] };
}

/** `e`, building its schematic with the title (and hint, and caption) on the canvas. */
export const titled = (example: Example): Example => ({
  ...example,
  build: () => withTitle(example.build(), example.title, example.hint, example.caption),
});
