/**
 * Schematic notes: text, boxes, ellipses and lines drawn for the reader.
 * They never reach the netlist or the engine. Pure helpers: creation, hit
 * testing, move / resize maths and file validation.
 */
import { add, distToSegment, snapPt, type Pt } from "./geometry";
import { nextId } from "./ids";
import type { Note, NoteColor, NoteKind } from "./model";

export const NOTE_KINDS: readonly NoteKind[] = ["text", "box", "ellipse", "line"];

/** Note colours: theme variables, so every colour reads on the light and the dark canvas. */
export const NOTE_COLORS: Record<NoteColor, { label: string; css: string }> = {
  ink: { label: "Ink", css: "var(--fg)" },
  grey: { label: "Grey", css: "var(--muted)" },
  copper: { label: "Copper", css: "var(--copper)" },
  teal: { label: "Teal", css: "var(--signal)" },
  red: { label: "Red", css: "var(--volt-pos)" },
  blue: { label: "Blue", css: "var(--volt-neg)" },
};

/** Text sizes offered in the editor (world units, like the grid). */
export const TEXT_SIZES = { Small: 12, Medium: 16, Large: 24 } as const;
export const DEFAULT_TEXT_SIZE = TEXT_SIZES.Medium;
const MIN_SIZE = 6;
const MAX_SIZE = 96;

export const noteColor = (n: Note) => NOTE_COLORS[n.color ?? "ink"].css;

/** Next free note id: n1, n2, ... */
export const nextNoteId = (notes: readonly Note[] = []) =>
  nextId(
    "n",
    notes.map((n) => n.id),
  );

/** A new note of `kind` from `a` to `b` (both grid-snapped); a text note sits at `a`. */
export function createNote(
  notes: readonly Note[] | undefined,
  kind: NoteKind,
  a: Pt,
  b: Pt,
  text = "",
): Note {
  const id = nextNoteId(notes);
  if (kind === "text") return { id, kind, at: snapPt(a), text, size: DEFAULT_TEXT_SIZE };
  return { id, kind, a: snapPt(a), b: snapPt(b) };
}

/** True if a drawn shape has no extent (a tap rather than a drag); it is not added. */
export const isDegenerate = (n: Note) =>
  n.kind === "text"
    ? n.text.trim() === ""
    : n.kind === "line"
      ? n.a[0] === n.b[0] && n.a[1] === n.b[1]
      : n.a[0] === n.b[0] || n.a[1] === n.b[1];

const lines = (text: string) => text.split("\n");
/** Approximate text box: 0.6 em per character (an estimate, the real width depends on the font). */
export function textBox(n: Extract<Note, { kind: "text" }>): [Pt, Pt] {
  const ls = lines(n.text);
  const w = Math.max(1, ...ls.map((l) => l.length)) * n.size * 0.6;
  return [n.at, [n.at[0] + w, n.at[1] + ls.length * n.size * 1.25]];
}

/** Axis-aligned bounds of a note as [top-left, bottom-right]. */
export function noteBounds(n: Note): [Pt, Pt] {
  const [a, b] = n.kind === "text" ? textBox(n) : [n.a, n.b];
  return [
    [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
    [Math.max(a[0], b[0]), Math.max(a[1], b[1])],
  ];
}

/** Whether `p` touches note `n`, within `tol` world units of its outline (or inside text / a filled shape). */
export function hitsNote(n: Note, p: Pt, tol: number): boolean {
  if (n.kind === "line") return distToSegment(p, n.a, n.b) <= tol;
  const [[x0, y0], [x1, y1]] = noteBounds(n);
  if (n.kind === "text" || (n.fill && n.kind === "box")) {
    return p[0] >= x0 - tol && p[0] <= x1 + tol && p[1] >= y0 - tol && p[1] <= y1 + tol;
  }
  if (n.kind === "box") {
    const corners: Pt[] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    return corners.some((c, i) => distToSegment(p, c, corners[(i + 1) % 4]) <= tol);
  }
  // Ellipse: compare the normalised radius against the band the tolerance makes.
  const [rx, ry] = [(x1 - x0) / 2, (y1 - y0) / 2];
  const [dx, dy] = [p[0] - (x0 + rx), p[1] - (y0 + ry)];
  const r = Math.hypot(dx / Math.max(rx, 1e-9), dy / Math.max(ry, 1e-9));
  const band = tol / Math.max(1e-9, Math.min(rx, ry));
  return n.fill ? r <= 1 + band : Math.abs(r - 1) <= band;
}

/** Topmost note under `p` (the last drawn wins), if any. */
export function noteAt(notes: readonly Note[] | undefined, p: Pt, tol: number): Note | undefined {
  return [...(notes ?? [])].reverse().find((n) => hitsNote(n, p, tol));
}

/** Ids of the notes lying fully inside the box `a`-`b`. */
export function notesInBox(notes: readonly Note[] | undefined, a: Pt, b: Pt): string[] {
  const [x0, x1, y0, y1] = [
    Math.min(a[0], b[0]),
    Math.max(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[1], b[1]),
  ];
  const inside = (q: Pt) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
  return (notes ?? []).filter((n) => noteBounds(n).every(inside)).map((n) => n.id);
}

export const moveNote = (n: Note, d: Pt): Note =>
  n.kind === "text" ? { ...n, at: add(n.at, d) } : { ...n, a: add(n.a, d), b: add(n.b, d) };

/**
 * Resize handles: a line's two ends; a box's or ellipse's four corners
 * (a, then clockwise b's x / a's y, b, a's x / b's y). Text has none.
 */
export function handles(n: Note): Pt[] {
  if (n.kind === "text") return [];
  if (n.kind === "line") return [n.a, n.b];
  return [n.a, [n.b[0], n.a[1]], n.b, [n.a[0], n.b[1]]];
}

/** Index of the handle of `n` within `tol` of `p`, or -1. */
export const handleAt = (n: Note, p: Pt, tol: number) =>
  handles(n).findIndex((h) => Math.hypot(h[0] - p[0], h[1] - p[1]) <= tol);

/** `n` with handle `i` dragged to `to` (the opposite corner or end stays put). */
export function resizeNote(n: Note, i: number, to: Pt): Note {
  if (n.kind === "text") return n;
  if (n.kind === "line") return i === 0 ? { ...n, a: to } : { ...n, b: to };
  const [a, b] = [n.a, n.b];
  const corner: Record<number, [Pt, Pt]> = {
    0: [to, b],
    1: [
      [a[0], to[1]],
      [to[0], b[1]],
    ],
    2: [a, to],
    3: [
      [to[0], a[1]],
      [b[0], to[1]],
    ],
  };
  const [na, nb] = corner[i] ?? [a, b];
  return { ...n, a: na, b: nb };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPt = (v: unknown): v is Pt => Array.isArray(v) && v.length === 2 && v.every(isNum);

/** Validate one note read from a file; throws with a message naming `where`. */
export function parseNote(v: unknown, where: string): Note {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${where}: not an object`);
  const n = v as Record<string, unknown>;
  if (typeof n.id !== "string" || n.id === "") throw new Error(`${where}: missing id`);
  if (n.color !== undefined && !(typeof n.color === "string" && Object.hasOwn(NOTE_COLORS, n.color))) {
    throw new Error(`${where}: unknown colour ${String(n.color)}`);
  }
  const color = n.color ? { color: n.color as NoteColor } : {};
  switch (n.kind) {
    case "text":
      if (!isPt(n.at)) throw new Error(`${where}: bad position`);
      if (typeof n.text !== "string") throw new Error(`${where}: text must be a string`);
      if (!isNum(n.size) || n.size < MIN_SIZE || n.size > MAX_SIZE)
        throw new Error(`${where}: bad text size`);
      return { id: n.id, kind: "text", at: n.at, text: n.text, size: n.size, ...color };
    case "box":
    case "ellipse":
    case "line": {
      if (!isPt(n.a) || !isPt(n.b)) throw new Error(`${where}: bad position`);
      if (n.kind === "line") return { id: n.id, kind: "line", a: n.a, b: n.b, ...color };
      if (n.fill !== undefined && typeof n.fill !== "boolean") throw new Error(`${where}: bad fill`);
      return { id: n.id, kind: n.kind, a: n.a, b: n.b, ...(n.fill ? { fill: true } : {}), ...color };
    }
    default:
      throw new Error(`${where}: unknown note kind ${String(n.kind)}`);
  }
}
