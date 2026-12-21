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
 * are skipped. Returns null when there are no finite samples. A signal that moves by no more than
 * `floor` (or a millionth of its level) is steady: it has no frequency.
 */
export function measure(t: ArrayLike<number>, v: ArrayLike<number>, floor = 0): Measurements | null {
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

  return { min, max, avg, rms, freq: frequency(t, v, min, max, floor) };
}

/**
 * A peak-to-peak below this share of the level is solver noise on a steady signal, not a waveform
 * (measured on the DC examples: up to 1e-8).
 */
const STEADY = 1e-6;
/** Fewer samples than this per period is the solver flipping about a steady level at every step. */
const MIN_SAMPLES = 3.5;

/** Rising crossings of the mid level; the signal must first dip 10 % below it (noise immunity). */
function frequency(
  t: ArrayLike<number>,
  v: ArrayLike<number>,
  min: number,
  max: number,
  floor: number,
): number | null {
  const range = max - min;
  if (!(range > Math.max(floor, STEADY * Math.max(Math.abs(min), Math.abs(max))))) return null;
  const mid = (max + min) / 2;
  const lo = mid - range * 0.1;
  const crossings: number[] = [];
  let first = 0;
  let last = 0;
  let armed = false;
  for (let i = 1; i < v.length; i++) {
    const [a, b] = [v[i - 1], v[i]];
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    if (b < lo) armed = true;
    if (armed && a < mid && b >= mid) {
      crossings.push(t[i - 1] + ((mid - a) / (b - a)) * (t[i] - t[i - 1]));
      armed = false;
      first ||= i;
      last = i;
    }
  }
  const periods = crossings.length - 1;
  if (periods < 1 || last - first < MIN_SAMPLES * periods) return null;
  return periods / (crossings[crossings.length - 1] - crossings[0]);
}
