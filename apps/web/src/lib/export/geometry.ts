/** Axis-aligned box in schematic units (the canvas's user space, CSS px at zoom 1). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Space around the drawing in an exported file. */
export const EXPORT_MARGIN = 20;

/** Smallest box holding every non-empty box (empty groups report 0×0 at the origin), or null. */
export function unionBoxes(boxes: readonly Box[]): Box | null {
  const real = boxes.filter((b) => b.w > 0 || b.h > 0);
  if (!real.length) return null;
  const x = Math.min(...real.map((b) => b.x));
  const y = Math.min(...real.map((b) => b.y));
  const x1 = Math.max(...real.map((b) => b.x + b.w));
  const y1 = Math.max(...real.map((b) => b.y + b.h));
  return { x, y, w: x1 - x, h: y1 - y };
}

/** `b` grown by `m` on every side, snapped outwards to whole units so the raster is sharp. */
export function padBox(b: Box, m: number): Box {
  const x = Math.floor(b.x - m);
  const y = Math.floor(b.y - m);
  return { x, y, w: Math.ceil(b.x + b.w + m) - x, h: Math.ceil(b.y + b.h + m) - y };
}

/**
 * Browsers refuse or silently blank canvases past roughly 16k per side or 268M pixels
 * (less on phones), so the raster scale is capped well below those limits.
 */
export const MAX_SIDE = 8192;
export const MAX_PIXELS = 4096 * 4096;

/** Pixels per schematic unit for a PNG/PDF raster: `preferred`, lowered to fit the caps. */
export function rasterScale(w: number, h: number, preferred = 2): number {
  return Math.min(preferred, MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
}
