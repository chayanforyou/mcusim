/**
 * Meter readings over the trace buffer: the time-weighted mean (DC) or the
 * AC-coupled true RMS of a signal over the last `window` seconds, like a
 * digital multimeter. Samples are joined linearly (trapezoids), so uneven
 * step sizes do not bias the result.
 */
import { digitize, edgeStats, type Thresholds } from "@/components/logic/analyzer";
import type { TraceBuffer } from "@/engine/trace";

export type MeterMode = "dc" | "ac";

/** What a meter reads: `pos − neg`, each a column or (absent) zero, e.g. ground. */
export interface MeterInput {
  pos?: string;
  neg?: string;
}

/** Signal value at sample `i`; NaN if a column is missing. */
export function valueAt(buffer: TraceBuffer, input: MeterInput, i: number) {
  return (input.pos ? buffer.value(input.pos, i) : 0) - (input.neg ? buffer.value(input.neg, i) : 0);
}

/**
 * Reading of `m` over `[end − window, end]` (or what the buffer holds);
 * null without data. DC: mean. AC: RMS of the deviation from the mean.
 */
export function meterReading(
  buffer: TraceBuffer,
  input: MeterInput,
  mode: MeterMode,
  window: number,
): number | null {
  const n = buffer.length;
  if (n === 0 || (input.pos && !buffer.has(input.pos)) || (input.neg && !buffer.has(input.neg))) return null;
  const end = buffer.end;
  const from = Math.max(0, buffer.indexAt(end - window) - 1);
  if (from >= n - 1) return valueAt(buffer, input, n - 1) * (mode === "dc" ? 1 : 0);
  // Integrals of x and x² over the window, by trapezoids.
  let [span, s1, s2] = [0, 0, 0];
  for (let i = from; i < n - 1; i++) {
    const [ti, t1] = [buffer.time(i), buffer.time(i + 1)];
    const t0 = Math.max(ti, end - window);
    const dt = t1 - t0;
    if (dt <= 0) continue;
    const b = valueAt(buffer, input, i + 1);
    // A segment cut by the window start begins at the interpolated value.
    const a = b + ((valueAt(buffer, input, i) - b) * (t1 - t0)) / (t1 - ti);
    span += dt;
    s1 += ((a + b) / 2) * dt;
    s2 += ((a * a + a * b + b * b) / 3) * dt;
  }
  if (span === 0) return valueAt(buffer, input, n - 1) * (mode === "dc" ? 1 : 0);
  const mean = s1 / span;
  return mode === "dc" ? mean : Math.sqrt(Math.max(0, s2 / span - mean * mean));
}

/** Wattmeter modes: `params.mode`. */
export const POWER_MODES = [
  { label: "Real power", unit: "W" },
  { label: "Apparent power", unit: "VA" },
  { label: "Power factor", unit: "" },
] as const;

/**
 * Wattmeter reading over the last `window` seconds: real power (mean of
 * v·i), apparent power (Vrms·Irms) or power factor (their ratio); null
 * without data. `v` is the voltage pair, `i` the current column.
 */
export function powerReading(
  buffer: TraceBuffer,
  v: MeterInput,
  i: string,
  mode: number,
  window: number,
): number | null {
  const n = buffer.length;
  if (n === 0 || !buffer.has(i) || (v.pos && !buffer.has(v.pos)) || (v.neg && !buffer.has(v.neg)))
    return null;
  const end = buffer.end;
  const from = Math.max(0, buffer.indexAt(end - window) - 1);
  // Integrals of v·i, v² and i² by trapezoids (both linear over a segment).
  let [span, pvi, pvv, pii] = [0, 0, 0, 0];
  for (let k = from; k < n - 1; k++) {
    const [tk, t1] = [buffer.time(k), buffer.time(k + 1)];
    const t0 = Math.max(tk, end - window);
    const dt = t1 - t0;
    if (dt <= 0) continue;
    const f = (t1 - t0) / (t1 - tk);
    const [vb, ib] = [valueAt(buffer, v, k + 1), buffer.value(i, k + 1)];
    const [va, ia] = [vb + (valueAt(buffer, v, k) - vb) * f, ib + (buffer.value(i, k) - ib) * f];
    const prod = (a1: number, b1: number, a2: number, b2: number) =>
      (2 * a1 * a2 + a1 * b2 + b1 * a2 + 2 * b1 * b2) / 6;
    span += dt;
    pvi += prod(va, vb, ia, ib) * dt;
    pvv += prod(va, vb, va, vb) * dt;
    pii += prod(ia, ib, ia, ib) * dt;
  }
  if (span === 0) {
    const [vn, in_] = [valueAt(buffer, v, n - 1), buffer.value(i, n - 1)];
    return mode === 0
      ? vn * in_
      : mode === 1
        ? Math.abs(vn * in_)
        : vn * in_ === 0
          ? null
          : Math.sign(vn * in_);
  }
  const p = pvi / span;
  const s = Math.sqrt((pvv / span) * (pii / span));
  return mode === 0 ? p : mode === 1 ? s : s > 0 ? p / s : null;
}

/** Frequency counter modes: `params.mode`. */
export const COUNTER_MODES = [
  { label: "Frequency", unit: "Hz" },
  { label: "Period", unit: "s" },
  { label: "Duty cycle", unit: "%" },
  { label: "Pulse width", unit: "s" },
  { label: "Count", unit: "" },
] as const;

/** Rising edges counted so far in a run: samples leave the buffer, the count stays. */
export interface EdgeCounter {
  /** What was counted: the buffer's `epoch`, the column and the thresholds. */
  of: string;
  count: number;
  /** Samples up to this time are counted; the level then (null: undecided). */
  until: number;
  high: boolean | null;
}
export const newCounter = (): EdgeCounter => ({ of: "", count: 0, until: -Infinity, high: null });

/** Bring `counter` up to the buffer's latest sample and return its count. */
function countRises(buffer: TraceBuffer, col: string, th: Thresholds, counter: EdgeCounter): number {
  const of = [buffer.epoch, col, th.low, th.high].join();
  if (counter.of !== of) Object.assign(counter, newCounter(), { of });
  const value = buffer.reader(col);
  for (let i = buffer.indexAfter(counter.until); i < buffer.length; i++) {
    const v = value(i);
    const high = v >= th.high ? true : v <= th.low ? false : counter.high;
    if (high && counter.high === false) counter.count++;
    counter.high = high;
  }
  counter.until = buffer.end;
  return counter.count;
}

/**
 * Frequency counter reading of column `col` (null: no column, or not enough
 * edges). Edges cross `threshold ± hysteresis / 2`. Frequency, period, duty
 * and pulse width are over the last `gate` seconds (reciprocal counting from
 * interpolated edge times); count is rising edges since the run began, as kept in `counter`.
 */
export function counterReading(
  buffer: TraceBuffer,
  col: string,
  mode: number,
  gate: number,
  threshold: number,
  hysteresis: number,
  counter = newCounter(),
): number | null {
  if (buffer.length < 2 || !buffer.has(col)) return null;
  const th = { low: threshold - hysteresis / 2, high: threshold + hysteresis / 2 };
  const end = buffer.end;
  if (mode === 4) return countRises(buffer, col, th, counter);
  const t0 = Math.max(buffer.start, end - gate);
  const s = edgeStats(digitize(buffer, col, t0, end, th), t0, end);
  switch (mode) {
    case 0:
      return s.freq;
    case 1:
      return s.freq ? 1 / s.freq : null;
    case 2:
      return s.duty === null ? null : 100 * s.duty;
    default:
      return s.freq && s.duty !== null ? s.duty / s.freq : null;
  }
}
