/** Scope plotting math, free of the DOM so it can be tested. */
import type { TraceBuffer } from "@/engine/trace";

/** Horizontal and vertical grid divisions. */
export const DIVS_X = 10;
export const DIVS_Y = 8;

/** Smallest 1-2-5 step >= `x` (x > 0). */
export function niceStep(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 5, 10]) if (m * p >= x * (1 - 1e-9)) return m * p;
  return 10 * p;
}

/**
 * Vertical range for values in [lo, hi]: `DIVS_Y` divisions of a 1-2-5 size,
 * aligned to whole divisions, with zero on a grid line when the range is near it.
 */
export function niceRange(lo: number, hi: number): { min: number; max: number; div: number } {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: -1, max: 1, div: 0.25 };
  if (hi - lo < 1e-12 * Math.max(1, Math.abs(hi))) {
    // Flat line: centre it in a range of about ±10 % (or ±1 around zero).
    const pad = Math.abs(hi) * 0.1 || 1;
    [lo, hi] = [lo - pad, hi + pad];
  }
  let div = niceStep((hi - lo) / DIVS_Y);
  for (;;) {
    const min = Math.floor(lo / div + 1e-9) * div;
    if (min + DIVS_Y * div >= hi - 1e-9 * div) {
      // Centre the data in the spare divisions, keeping grid alignment.
      const spare = Math.floor((min + DIVS_Y * div - hi) / div / 2);
      const shifted = min - spare * div;
      return { min: shifted, max: shifted + DIVS_Y * div, div };
    }
    div = niceStep(div * 1.0001);
  }
}

/** Value of `col` (minus `ref`, for a differential channel) at sample `i`. */
export const signal = (b: TraceBuffer, col: string, ref: string | undefined, i: number) =>
  ref ? b.value(col, i) - b.value(ref, i) : b.value(col, i);

/**
 * Per-pixel-column [min, max] of `col` (minus `ref`) between times t0 and t1,
 * over `width` columns. Columns without samples are NaN, so the drawing links
 * across them.
 */
export function decimate(b: TraceBuffer, col: string, t0: number, t1: number, width: number, ref?: string) {
  const lo = new Float64Array(width).fill(NaN);
  const hi = new Float64Array(width).fill(NaN);
  const from = Math.max(0, b.indexAt(t0) - 1);
  const to = Math.min(b.length, b.indexAt(t1) + 1);
  const scale = width / (t1 - t0);
  for (let i = from; i < to; i++) {
    const v = signal(b, col, ref, i);
    if (Number.isNaN(v)) continue;
    const x = Math.floor((b.time(i) - t0) * scale);
    if (x < 0 || x >= width) continue;
    if (!(lo[x] <= v)) lo[x] = v;
    if (!(hi[x] >= v)) hi[x] = v;
  }
  return { lo, hi };
}

/** Data range of the decimated columns (for autoscaling). */
export function extent(lo: Float64Array, hi: Float64Array): [number, number] {
  let a = Infinity;
  let b = -Infinity;
  for (let i = 0; i < lo.length; i++) {
    if (lo[i] < a) a = lo[i];
    if (hi[i] > b) b = hi[i];
  }
  return [a, b];
}

/**
 * Time of the latest crossing of `level` by `col` (minus `ref`) in the given
 * direction at or before `latest` (linear between samples), searching back to
 * `earliest`; null if there is none. A crossing needs the signal to have been
 * `hysteresis` beyond the level on the far side first, so noise near the level
 * does not trigger.
 */
export function findTrigger(
  b: TraceBuffer,
  col: string,
  ref: string | undefined,
  level: number,
  rising: boolean,
  earliest: number,
  latest: number,
  hysteresis = 0,
): number | null {
  const s = rising ? 1 : -1;
  const from = Math.max(1, b.indexAt(earliest));
  let i = Math.min(b.length - 1, b.indexAt(latest + 1e-15) - 1);
  for (; i >= from; i--) {
    const [va, vb] = [signal(b, col, ref, i - 1), signal(b, col, ref, i)];
    if (!(s * (va - level) < 0 && s * (vb - level) >= 0)) continue;
    // Armed: somewhere before, the signal was clearly on the far side.
    let armed = hysteresis <= 0;
    for (let j = i - 1; !armed && j >= Math.max(0, i - 2000); j--) {
      const v = signal(b, col, ref, j);
      if (s * (v - level) <= -hysteresis) armed = true;
      else if (s * (v - level) >= 0) break;
    }
    if (!armed) continue;
    const [ta, tb] = [b.time(i - 1), b.time(i)];
    return ta + ((level - va) / (vb - va)) * (tb - ta);
  }
  return null;
}
