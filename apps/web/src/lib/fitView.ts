/**
 * "Fit to view": the zoom and offset that show a whole circuit clear of the
 * floating chrome (the tool panels, the zoom buttons). Pure maths; the canvas
 * measures the rects.
 */

/** Screen = world * k + (x, y). */
export interface View {
  x: number;
  y: number;
  k: number;
}

/** A rectangle in canvas pixels (relative to the canvas' top left). */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Canvas pixels kept free at each edge. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * Insets that keep a fitted circuit clear of floating chrome. Each rect that
 * overlaps the canvas is taken as hugging the edge it leaves the least room
 * at (a strip at the top reserves down to its bottom edge, buttons in the
 * bottom-right corner reserve up to their top). A rect that would take more
 * than `maxShare` of the width or height (a strip dragged to the middle) is
 * ignored: no edge band can avoid it.
 */
export function chromeInsets(width: number, height: number, rects: Rect[], maxShare = 0.4): Insets {
  const out = { ...NO_INSETS };
  for (const r of rects) {
    if (r.right <= 0 || r.bottom <= 0 || r.left >= width || r.top >= height) continue;
    const bands: [keyof Insets, number, number][] = [
      ["top", r.bottom, height],
      ["bottom", height - r.top, height],
      ["left", r.right, width],
      ["right", width - r.left, width],
    ];
    const [edge, inset, size] = bands.reduce((a, b) => (b[1] < a[1] ? b : a));
    if (inset <= maxShare * size) out[edge] = Math.max(out[edge], inset);
  }
  return out;
}

export interface FitOptions {
  /** Screen pixels kept free around the bounds, inside the free area. */
  margin: number;
  minK: number;
  /** Largest zoom a fit picks (a tiny circuit is not blown up past it). */
  maxK: number;
}

/**
 * The view that centres world `bounds` [x0, y0, x1, y1] in the free area of a
 * `width` × `height` canvas, so the bounds reach the free area's limiting side
 * less `margin` pixels, zoomed no further than `maxK`. No bounds: 100 %, the
 * origin at the free area's centre.
 */
export function fitView(
  bounds: [number, number, number, number] | null,
  width: number,
  height: number,
  insets: Insets,
  { margin, minK, maxK }: FitOptions,
): View {
  let { top, right, bottom, left } = insets;
  // Chrome that leaves no room is ignored rather than producing a negative area.
  if (width - left - right <= 0) left = right = 0;
  if (height - top - bottom <= 0) top = bottom = 0;
  const [w, h] = [width - left - right, height - top - bottom];
  const [cx, cy] = [left + w / 2, top + h / 2];
  if (!bounds) return { k: 1, x: cx, y: cy };
  const [x0, y0, x1, y1] = bounds;
  // A margin wider than the room left is dropped rather than turning the zoom negative.
  const room = (size: number) => (size > 2 * margin ? size - 2 * margin : size);
  const fits = Math.min(room(w) / Math.max(x1 - x0, 1), room(h) / Math.max(y1 - y0, 1));
  const k = Math.min(maxK, Math.max(minK, fits));
  return { k, x: cx - ((x0 + x1) / 2) * k, y: cy - ((y0 + y1) / 2) * k };
}

/** A box around something drawn, in world units: [x0, y0, x1, y1]. */
type WorldBox = readonly [number, number, number, number];

/** Zooms tried between the whole canvas's fit and the one clear of every band, and places tried each way. */
const ZOOMS = 16;
const SHIFTS = 8;
/**
 * Zoom (as a share of the largest) worth giving up to be nearer the middle, per canvas width and
 * height off it: a gap above the drawing shows more than one beside it.
 */
const OFF_CENTRE = { x: 0.5, y: 1.5 } as const;
/** Screen pixels kept between the drawing and the chrome. */
const CLEAR = 8;

/**
 * A view of `boxes` that none of them shares with `chrome`, as large and as near the middle of the
 * canvas as that allows: a panel in a corner takes only its own place when the drawing has nothing
 * there. Falls back to `fitView` clear of the chrome's whole bands (`chromeInsets`).
 */
export function fitClear(
  boxes: WorldBox[],
  width: number,
  height: number,
  chrome: Rect[],
  opts: FitOptions,
): View {
  const banded = (bounds: [number, number, number, number] | null) =>
    fitView(bounds, width, height, chromeInsets(width, height, chrome), opts);
  if (boxes.length === 0) return banded(null);
  const bounds: [number, number, number, number] = [
    Math.min(...boxes.map((b) => b[0])),
    Math.min(...boxes.map((b) => b[1])),
    Math.max(...boxes.map((b) => b[2])),
    Math.max(...boxes.map((b) => b[3])),
  ];
  const safe = banded(bounds);
  const largest = fitView(bounds, width, height, NO_INSETS, opts).k;
  const hits = ({ k, x, y }: View) =>
    chrome.some((r) =>
      boxes.some(
        (b) =>
          b[0] * k + x < r.right + CLEAR &&
          b[2] * k + x > r.left - CLEAR &&
          b[1] * k + y < r.bottom + CLEAR &&
          b[3] * k + y > r.top - CLEAR,
      ),
    );
  const [x0, y0, x1, y1] = bounds;
  let best = { view: safe, score: -Infinity };
  for (let i = 0; i <= ZOOMS; i++) {
    const k = largest + ((safe.k - largest) * i) / ZOOMS;
    // How far the drawing can move from the middle before it enters the margin.
    const slack = (size: number, drawn: number) => Math.max(0, (size - drawn * k) / 2 - opts.margin);
    const [sx, sy] = [slack(width, x1 - x0), slack(height, y1 - y0)];
    const steps = Array.from({ length: 2 * SHIFTS + 1 }, (_, n) => n / SHIFTS - 1);
    const cost = ([dx, dy]: number[]) =>
      (OFF_CENTRE.x * Math.abs(dx)) / width + (OFF_CENTRE.y * Math.abs(dy)) / height;
    const place = ([dx, dy]: number[]): View => ({
      k,
      x: width / 2 + dx - ((x0 + x1) / 2) * k,
      y: height / 2 + dy - ((y0 + y1) / 2) * k,
    });
    const shift = steps
      .flatMap((u) => steps.map((v) => [u * sx, v * sy]))
      .sort((a, b) => cost(a) - cost(b))
      .find((d) => !hits(place(d)));
    const score = shift ? k / largest - cost(shift) : -Infinity;
    if (shift && score > best.score) best = { view: place(shift), score };
  }
  return best.view;
}
