/** Position of a floating panel the user can drag over an area (the tool strip over the canvas). Pure. */

export interface Pos {
  x: number;
  y: number;
}

/** Width and height in CSS pixels. */
export type Size = readonly [number, number];

/** Gap kept between a floating panel and the area's edges. */
export const EDGE = 8;

/** Keep a panel of `size` inside `area`; a panel larger than the area sticks to its top left. */
export function clampPos({ x, y }: Pos, size: Size, area: Size, edge = EDGE): Pos {
  const fit = (v: number, room: number) => Math.max(edge, Math.min(v, room - edge));
  return { x: fit(x, area[0] - size[0]), y: fit(y, area[1] - size[1]) };
}

/** Default place of a panel: centred at the top of the area. */
const TOP = 12;

/**
 * Where a panel of `size` goes in `area`: the user's place (`saved`, from a drag), else centred at
 * the top; either way kept inside the area, so it follows the area when side panels open or the
 * window shrinks while the saved place itself stays as dragged.
 */
export function placePanel(saved: Pos | null, size: Size, area: Size): Pos {
  return clampPos(saved ?? { x: (area[0] - size[0]) / 2, y: TOP }, size, area);
}

/** Widest a panel may be in `area` (it wraps beyond that), keeping the margins free. */
export const roomFor = (area: Size, edge = EDGE) => Math.max(0, area[0] - 2 * edge);

/** A saved position, or null when missing or malformed (the panel then takes its default place). */
export function parsePos(raw: string | null): Pos | null {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== "object") return null;
    const { x, y } = v as Record<string, unknown>;
    return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
      ? { x, y }
      : null;
  } catch {
    return null;
  }
}
