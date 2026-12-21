/**
 * Geometry of the floating tool panels over the canvas: a title bar above a grid of equal tiles.
 * The user drags a panel anywhere and pulls its left or right edge to choose how many columns the
 * tiles take; the rows follow. Pure.
 */

export interface Pos {
  x: number;
  y: number;
}

/** Width and height in CSS pixels. */
export type Size = readonly [number, number];

/** What the user chose for a panel; a missing part takes its default. */
export interface PanelState {
  pos?: Pos;
  cols?: number;
  folded?: boolean;
}

/** How a panel starts: at the top right with `cols` columns, `right` pixels kept free beside it. */
export interface Home {
  cols: number;
  right: number;
}

/** Gap kept between a panel and the area's edges. */
export const EDGE = 8;
/** Side of a tool button, the gap between two, the space around them, and the title bar's height. */
export const TILE = 36;
export const GAP = 2;
export const PAD = 4;
export const BAR = 24;
const BORDER = 1;

/** Outer width of a panel with `cols` columns. */
export const panelWidth = (cols: number) => cols * (TILE + GAP) - GAP + 2 * (PAD + BORDER);

/** Outer size of a panel of `n` tools in `cols` columns; a folded one is its title bar only. */
export function panelSize(n: number, cols: number, folded = false): Size {
  const rows = Math.ceil(n / cols);
  const body = folded ? 0 : rows * (TILE + GAP) - GAP + 2 * PAD;
  return [panelWidth(cols), BAR + body + 2 * BORDER];
}

/** The number of columns, 1 to `n`, whose panel is closest to `width` and no wider than `room`. */
function colsFor(width: number, n: number, room: number): number {
  const exact = (w: number) => (w - 2 * (PAD + BORDER) + GAP) / (TILE + GAP);
  return Math.max(1, Math.min(n, Math.round(exact(width)), Math.floor(exact(room))));
}

/** Keep a panel of `size` inside `area`; a panel larger than the area sticks to its top left. */
export function clampPos({ x, y }: Pos, size: Size, area: Size, edge = EDGE): Pos {
  const fit = (v: number, room: number) => Math.max(edge, Math.min(v, room - edge));
  return { x: fit(x, area[0] - size[0]), y: fit(y, area[1] - size[1]) };
}

export interface Placed extends Pos {
  cols: number;
}

/**
 * Where a panel of `n` tools goes in `area`, and its columns: the user's choices, else its home.
 * Either way it stays inside the area, while the saved choices stay as made.
 */
export function placePanel(state: PanelState, n: number, home: Home, area: Size): Placed {
  const room = area[0] - 2 * EDGE;
  const cols = state.cols
    ? colsFor(panelWidth(state.cols), n, room)
    : colsFor(panelWidth(home.cols), n, room - home.right);
  const size = panelSize(n, cols, state.folded);
  const start = { x: area[0] - EDGE - home.right - size[0], y: EDGE };
  return { cols, ...clampPos(state.pos ?? start, size, area) };
}

/** The panel after its `side` edge is pulled `dx` pixels: whole columns, the other edge fixed. */
export function resizePanel(from: Placed, side: "left" | "right", dx: number, n: number, area: Size): Placed {
  const width = panelWidth(from.cols);
  const right = from.x + width;
  const room = side === "left" ? right - EDGE : area[0] - EDGE - from.x;
  const cols = colsFor(width + (side === "left" ? -dx : dx), n, room);
  return { cols, x: side === "left" ? right - panelWidth(cols) : from.x, y: from.y };
}

/** Saved choices; anything missing or malformed is left out (it then takes its default). */
export function parsePanel(raw: string | null): PanelState {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== "object") return {};
    const { pos, cols, folded } = v as { pos?: Partial<Pos>; cols?: unknown; folded?: unknown };
    return {
      ...(Number.isFinite(pos?.x) && Number.isFinite(pos?.y) && { pos: { x: pos!.x!, y: pos!.y! } }),
      ...(Number.isInteger(cols) && (cols as number) > 0 && { cols: cols as number }),
      ...(folded === true && { folded }),
    };
  } catch {
    return {};
  }
}
