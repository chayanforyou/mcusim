/**
 * Outline of a display module whose header runs along its bottom edge (TFT,
 * GLCD), as the owner asked: the board hugs the screen with a thin bezel at
 * the top and sides, and below the screen only the strip for the pin names.
 * Pins sit at x 0, 20, … on y 0, with the shared lead and names (`PinRow`).
 */
import { nameDepth, PIN, type Box } from "./outline";

/** Default bezel width around the screen (TFTs). */
export const BEZEL = 10;
/** Default clear space between the pin names and the screen (TFTs). */
const GAP = 15;

/**
 * Board and viewing area for a header of pins named `names` and a screen
 * of `w` × `h`: the screen is scaled up (aspect kept) to span the pin row
 * when the row is wider. `bezel` is the border at the top and sides, `gap`
 * the clear space between the screen and the pin names.
 */
export function displayLayout(names: string[], [w, h]: [number, number], { bezel = BEZEL, gap = GAP } = {}) {
  const span = 20 * (names.length - 1);
  const s = Math.max(1, span / w);
  const [vw, vh] = [w * s, h * s];
  const mid = span / 2;
  const bottom = -PIN.lead - nameDepth("bottom", names) - gap;
  const view: Box = [mid - vw / 2, bottom - vh, mid + vw / 2, bottom];
  const half = Math.max(vw / 2 + bezel, mid + bezel);
  const board: Box = [mid - half, bottom - vh - bezel, mid + half, -PIN.lead];
  return { board, view };
}
