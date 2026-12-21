/**
 * "Fit to view": the zoom and offset that show a circuit's bounds in the part
 * of the canvas that floating chrome (the tool panels, the zoom buttons) leaves
 * free. Pure maths; the canvas measures the rects.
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
