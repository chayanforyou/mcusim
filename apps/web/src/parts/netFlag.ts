/**
 * Net-label flag geometry, shared by the drawing, hit area and layout tests.
 * Every flag has the same size whatever its name, so labels on neighbouring
 * header pins (one grid step apart) line up in a row without touching.
 */
import { add, GRID, rotate, type Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";

/** Length from the pin to the flag's far end: two grid steps. */
export const FLAG_LENGTH = 2 * GRID;
/** Thickness across the flag: less than a grid step, so neighbours keep a gap. */
export const FLAG_THICK = 18;
/** Length of the pointed tip at the pin. */
const TIP = 8;

/** Name font sizes (px): the normal size and the smallest still readable. */
export const FLAG_FONT = 11;
export const FLAG_FONT_MIN = 8;
/** Room for the name inside the body, and the monospace advance per em (bold, with margin). */
const TEXT_ROOM = FLAG_LENGTH - TIP - 4;
const ADVANCE = 0.62;

/** Pentagon outline in rot-0 coordinates: the point at the pin, the body to the right. */
const OUTLINE: Pt[] = [
  [0, 0],
  [TIP, -FLAG_THICK / 2],
  [FLAG_LENGTH, -FLAG_THICK / 2],
  [FLAG_LENGTH, FLAG_THICK / 2],
  [TIP, FLAG_THICK / 2],
];

/** A net label's flag: its outline, far end, the body's centre and whether it runs vertically. */
export function netFlag(part: Pick<Part, "at" | "rot">) {
  const place = (q: Pt) => add(part.at, rotate(q, part.rot));
  return {
    outline: OUTLINE.map(place),
    end: place([FLAG_LENGTH, 0]),
    centre: place([(TIP + FLAG_LENGTH) / 2, 0]),
    vertical: part.rot % 2 === 1,
  };
}

/**
 * How a name fits the fixed flag: shrink the font down to the readable minimum,
 * then cut it with an ellipsis (the caller shows the full name as a tooltip).
 */
export function fitFlagText(name: string): { text: string; size: number; cut: boolean } {
  const chars = [...name];
  const sizeFor = (n: number) => TEXT_ROOM / (n * ADVANCE);
  const size = Math.min(FLAG_FONT, sizeFor(chars.length));
  if (size >= FLAG_FONT_MIN) return { text: name, size: Math.floor(size * 2) / 2, cut: false };
  const keep = Math.max(1, Math.floor(sizeFor(1) / FLAG_FONT_MIN) - 1);
  return { text: `${chars.slice(0, keep).join("")}…`, size: FLAG_FONT_MIN, cut: true };
}
