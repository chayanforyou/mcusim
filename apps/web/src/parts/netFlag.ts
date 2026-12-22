/**
 * Net-label geometry, shared by the drawing, hit area, view bounds and layout tests.
 * A net label is a small empty flag at its pin with the net's name outside it, beyond the
 * flag's far end (away from the pin and its wire). Horizontal labels read left to right;
 * vertical ones are turned to read bottom to top, so rows of them on neighbouring header
 * pins (one grid step apart) stay one text line thick each whatever the name's length
 * (upright names centred above or below would need under 3.3 characters per grid step).
 * Text extents are estimates (`GLYPH`: 0.6 em advance per character, 0.75 em ascent,
 * 0.25 em descent, as in the designator tests), not measured from a rendered page.
 */
import { addPoints, GRID, rotate, type Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { Box } from "./outline";

/** Length from the pin to the flag's far end: one grid step. */
export const FLAG_LENGTH = GRID;
/** Thickness across the flag: well under a grid step, so neighbours keep a gap. */
export const FLAG_THICK = 12;
/** Length of the pointed tip at the pin. */
const TIP = 6;
/** Name font size (px): the pin-name size. */
export const FLAG_FONT = 11;
/** Gap between the flag's far end and the name. */
export const FLAG_GAP = 3;
const GLYPH = { advance: 0.6, ascent: 0.75, descent: 0.25 };
/** Baseline shift that centres a line on the flag's axis (the `dy` of the drawn text). */
export const FLAG_DY = 0.35;

/** Pentagon outline in rot-0 coordinates: the point at the pin, the body to the right. */
const OUTLINE: Pt[] = [
  [0, 0],
  [TIP, -FLAG_THICK / 2],
  [FLAG_LENGTH, -FLAG_THICK / 2],
  [FLAG_LENGTH, FLAG_THICK / 2],
  [TIP, FLAG_THICK / 2],
];

/** Where a net label's name is drawn: anchor point, text-anchor, whether turned, and its box. */
export interface FlagText {
  at: Pt;
  anchor: "start" | "end";
  vertical: boolean;
  box: Box;
}

/**
 * A net label's flag and name: the flag outline, its far end, whether it runs vertically,
 * and where its name (`part.text`, "?" when empty) goes.
 */
export function netFlag(part: Pick<Part, "at" | "rot" | "text">) {
  const place = (q: Pt) => addPoints(part.at, rotate(q, part.rot));
  const vertical = part.rot % 2 === 1;
  const at = place([FLAG_LENGTH + FLAG_GAP, 0]);
  const width = [...(part.text || "?")].length * GLYPH.advance * FLAG_FONT;
  // Across the line: from the ascent to the descent, around the axis shifted by `FLAG_DY`.
  const [over, under] = [(GLYPH.ascent - FLAG_DY) * FLAG_FONT, (GLYPH.descent + FLAG_DY) * FLAG_FONT];
  const [x, y] = at;
  // Right and up start at `at`; left and down end there (text turned for up and down).
  const box: Box = [
    [x, y - over, x + width, y + under],
    [x - over, y, x + under, y + width],
    [x - width, y - over, x, y + under],
    [x - over, y - width, x + under, y],
  ][part.rot] as Box;
  const anchor: FlagText["anchor"] = part.rot === 0 || part.rot === 3 ? "start" : "end";
  return {
    outline: OUTLINE.map(place),
    end: place([FLAG_LENGTH, 0]),
    vertical,
    text: { at, anchor, vertical, box } satisfies FlagText,
  };
}

/** Corners of everything a net label draws: the flag and its name. */
export function flagExtent(part: Pick<Part, "at" | "rot" | "text">): Pt[] {
  const { outline, text } = netFlag(part);
  const [x0, y0, x1, y1] = text.box;
  return [...outline, [x0, y0], [x1, y1]];
}
