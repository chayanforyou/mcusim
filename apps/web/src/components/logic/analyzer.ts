/**
 * Logic analyzer maths: net voltages from the live trace buffer turned into
 * logic levels with a Schmitt-style pair of thresholds, as a real analyzer's
 * input stage does. Between the thresholds a channel keeps its last level.
 */
import type { TraceBuffer } from "@/engine/trace";

export interface Thresholds {
  /** Below this a channel reads low (V). */
  low: number;
  /** Above this a channel reads high (V). */
  high: number;
}

/** CMOS input levels for a supply: 0.3·VCC and 0.7·VCC, in whole centivolts. */
export function cmosThresholds(vcc: number): Thresholds {
  const cv = (k: number) => Math.round(k * vcc * 100) / 100;
  return { low: cv(0.3), high: cv(0.7) };
}

/** Defaults for 5 V CMOS. */
export const CMOS_5V = cmosThresholds(5);

/**
 * The lowest logic supply among the parts that have one (`vcc`), 5 V when
 * none has: thresholds from it also read the higher-voltage logic of a mixed
 * circuit, while 5 V thresholds would miss every 3.3 V signal.
 */
export function logicSupply(parts: { params: Record<string, number> }[]): number {
  const supplies = parts.map((p) => p.params.vcc).filter((v) => v > 0);
  return supplies.length ? Math.min(...supplies) : 5;
}

/** A digitised channel over a window. */
export interface Digital {
  /**
   * Level at the window start (the first decided level when the window starts
   * before the data); null while undecided (no samples, or between thresholds).
   */
  start: boolean | null;
  /** Level changes inside the window, in time order. */
  edges: { t: number; high: boolean }[];
}

/**
 * Digitise column `col` over [t0, t1]. Edge times are interpolated to where
 * the signal crosses the threshold it had to pass.
 */
export function digitize(
  buffer: TraceBuffer,
  col: string,
  t0: number,
  t1: number,
  thresholds: Thresholds,
): Digital {
  const edges: Digital["edges"] = [];
  let level: boolean | null = null;
  let start: boolean | null = null;
  const first = Math.max(0, buffer.indexAt(t0) - 1);
  const last = Math.min(buffer.length - 1, buffer.indexAt(t1));
  const [value, time] = [buffer.reader(col), buffer.reader()];
  for (let i = first; i <= last; i++) {
    const v = value(i);
    if (!Number.isFinite(v)) continue;
    const next: boolean | null = v >= thresholds.high ? true : v <= thresholds.low ? false : level;
    // A window starting before the data: its start is the first decided level.
    if (level === null && next !== null && start === null && edges.length === 0) start = next;
    if (level !== null && next !== level) {
      const at = crossing(buffer, col, i, next ? thresholds.high : thresholds.low);
      if (at <= t0) start = next;
      else if (at <= t1) edges.push({ t: at, high: next as boolean });
    }
    level = next;
    if (time(i) <= t0) start = level;
  }
  return { start, edges };
}

/** Time sample `i`'s segment from `i − 1` crosses voltage `v` (linear). */
function crossing(buffer: TraceBuffer, col: string, i: number, v: number) {
  const [ta, tb] = [buffer.time(i - 1), buffer.time(i)];
  const [va, vb] = [buffer.value(col, i - 1), buffer.value(col, i)];
  if (!Number.isFinite(va) || va === vb) return tb;
  const f = Math.min(1, Math.max(0, (v - va) / (vb - va)));
  return ta + f * (tb - ta);
}

/** Level at time `t` (null if undecided). */
export function levelAt(digital: Digital, t: number): boolean | null {
  let level = digital.start;
  for (const e of digital.edges) {
    if (e.t > t) break;
    level = e.high;
  }
  return level;
}

export interface EdgeStats {
  rising: number;
  falling: number;
  /** From the mean spacing of rising edges; null with fewer than two. */
  freq: number | null;
  /** Fraction of the decided time spent high; null if never decided. */
  duty: number | null;
}

/** Edge counts, frequency and duty cycle of a channel over [t0, t1]. */
export function edgeStats(digital: Digital, t0: number, t1: number): EdgeStats {
  const rises = digital.edges.filter((e) => e.high).map((e) => e.t);
  let [high, decided, level, at] = [0, 0, digital.start, t0];
  for (const e of [...digital.edges, { t: t1, high: null }]) {
    if (level !== null) {
      decided += e.t - at;
      if (level) high += e.t - at;
    }
    [level, at] = [e.high, e.t];
  }
  return {
    rising: rises.length,
    falling: digital.edges.length - rises.length,
    freq: rises.length >= 2 ? (rises.length - 1) / (rises.at(-1)! - rises[0]) : null,
    duty: decided > 0 ? high / decided : null,
  };
}

/** Channels as a word, the first channel the least significant bit; null if any is undecided. */
export function busValue(levels: (boolean | null)[]): number | null {
  if (levels.length === 0 || levels.some((l) => l === null)) return null;
  return levels.reduce((w, l, k) => w + (l ? 2 ** k : 0), 0);
}
