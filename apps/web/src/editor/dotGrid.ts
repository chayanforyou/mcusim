/**
 * The canvas dot grid: fine dots at half the snap step, so a part reads
 * against a light texture, thinning out as the view zooms out so the dots
 * never turn into noise. Only drawing: snapping always uses `GRID`.
 */
import { GRID } from "./geometry";

/** Closest dots allowed on screen (px) before the grid drops to a coarser pitch. */
const MIN_GAP = 7;
/** Dot radius on screen (px). */
const DOT_RADIUS = 0.75;

export interface DotGrid {
  /** Dot pitch in world units. */
  pitch: number;
  /** Dot radius in world units. */
  r: number;
  /** 0–1: fades in as the pitch grows past `MIN_GAP`. */
  opacity: number;
}

/** The dot grid at zoom `k` (screen px per world unit), or null when even the coarsest pitch would be noise. */
export function dotGrid(k: number): DotGrid | null {
  for (const pitch of [GRID / 2, GRID, GRID * 5]) {
    const gap = pitch * k;
    if (gap >= MIN_GAP)
      return { pitch, r: DOT_RADIUS / k, opacity: Math.min(1, (gap - MIN_GAP) / MIN_GAP + 0.4) };
  }
  return null;
}
