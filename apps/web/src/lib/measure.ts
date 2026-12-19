/** Waveform measurements over sampled (possibly non-uniform) data. */

export interface Measurements {
  min: number;
  max: number;
  /** Time-weighted mean. */
  avg: number;
  /** Time-weighted root mean square. */
  rms: number;
  /** Frequency from rising mid-level crossings; null if fewer than two. */
  freq: number | null;
}

/**
 * Measure `v(t)` for the samples `t[i], v[i]` (times ascending). NaN samples
 * are skipped. Returns null when there are no finite samples.
 */
export function measure(t: ArrayLike<number>, v: ArrayLike<number>): Measurements | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < v.length; i++) {
    if (Number.isNaN(v[i])) continue;
    min = Math.min(min, v[i]);
    max = Math.max(max, v[i]);
  }
  if (min > max) return null;

  // Trapezoidal integrals of v and v² over the finite stretches.
  let span = 0;
  let sum = 0;
  let sum2 = 0;
  for (let i = 1; i < v.length; i++) {
    const [a, b] = [v[i - 1], v[i]];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    const dt = t[i] - t[i - 1];
    span += dt;
    sum += ((a + b) / 2) * dt;
    sum2 += ((a * a + a * b + b * b) / 3) * dt; // exact for a linear segment
  }
  const only = (): number => {
    for (let i = 0; i < v.length; i++) if (!Number.isNaN(v[i])) return v[i];
    return NaN;
  };
  const avg = span > 0 ? sum / span : only();
  const rms = span > 0 ? Math.sqrt(sum2 / span) : Math.abs(only());

  return { min, max, avg, rms, freq: frequency(t, v, min, max) };
}

/** Rising crossings of the mid level; the signal must first dip 10 % below it (noise immunity). */
function frequency(t: ArrayLike<number>, v: ArrayLike<number>, min: number, max: number): number | null {
  const range = max - min;
  if (!(range > 0)) return null;
  const mid = (max + min) / 2;
  const lo = mid - range * 0.1;
  const crossings: number[] = [];
  let armed = false;
  for (let i = 1; i < v.length; i++) {
    const [a, b] = [v[i - 1], v[i]];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    if (b < lo) armed = true;
    if (armed && a < mid && b >= mid) {
      crossings.push(t[i - 1] + ((mid - a) / (b - a)) * (t[i] - t[i - 1]));
      armed = false;
    }
  }
  if (crossings.length < 2) return null;
  return (crossings.length - 1) / (crossings[crossings.length - 1] - crossings[0]);
}
