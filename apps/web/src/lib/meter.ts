/**
 * Meter readings over the trace buffer: the time-weighted mean (DC) or the
 * AC-coupled true RMS of a signal over the last `window` seconds, like a
 * digital multimeter. Samples are joined linearly (trapezoids), so uneven
 * step sizes do not bias the result.
 */
import { digitize, edgeStats } from "@/components/logic/analyzer";
import type { TraceBuffer } from "@/engine/trace";

export type MeterMode = "dc" | "ac";

/** What a meter reads: `pos − neg`, each a column or (absent) zero, e.g. ground. */
export interface MeterInput {
  pos?: string;
  neg?: string;
}

/** Signal value at sample `i`; NaN if a column is missing. */
export function valueAt(buf: TraceBuffer, m: MeterInput, i: number) {
  return (m.pos ? buf.value(m.pos, i) : 0) - (m.neg ? buf.value(m.neg, i) : 0);
}

/**
 * Reading of `m` over `[end − window, end]` (or what the buffer holds);
 * null without data. DC: mean. AC: RMS of the deviation from the mean.
 */
export function meterReading(
  buf: TraceBuffer,
  m: MeterInput,
  mode: MeterMode,
  window: number,
): number | null {
  const n = buf.length;
  if (n === 0 || (m.pos && !buf.has(m.pos)) || (m.neg && !buf.has(m.neg))) return null;
  const end = buf.end;
  const from = Math.max(0, buf.indexAt(end - window) - 1);
  if (from >= n - 1) return valueAt(buf, m, n - 1) * (mode === "dc" ? 1 : 0);
  // Integrals of x and x² over the window, by trapezoids.
  let [span, s1, s2] = [0, 0, 0];
  for (let i = from; i < n - 1; i++) {
    const [ti, t1] = [buf.time(i), buf.time(i + 1)];
    const t0 = Math.max(ti, end - window);
    const dt = t1 - t0;
    if (dt <= 0) continue;
    const b = valueAt(buf, m, i + 1);
    // A segment cut by the window start begins at the interpolated value.
    const a = b + ((valueAt(buf, m, i) - b) * (t1 - t0)) / (t1 - ti);
    span += dt;
    s1 += ((a + b) / 2) * dt;
    s2 += ((a * a + a * b + b * b) / 3) * dt;
  }
  if (span === 0) return valueAt(buf, m, n - 1) * (mode === "dc" ? 1 : 0);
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
  buf: TraceBuffer,
  v: MeterInput,
  i: string,
  mode: number,
  window: number,
): number | null {
  const n = buf.length;
  if (n === 0 || !buf.has(i) || (v.pos && !buf.has(v.pos)) || (v.neg && !buf.has(v.neg))) return null;
  const end = buf.end;
  const from = Math.max(0, buf.indexAt(end - window) - 1);
  // Integrals of v·i, v² and i² by trapezoids (both linear over a segment).
  let [span, pvi, pvv, pii] = [0, 0, 0, 0];
  for (let k = from; k < n - 1; k++) {
    const [tk, t1] = [buf.time(k), buf.time(k + 1)];
    const t0 = Math.max(tk, end - window);
    const dt = t1 - t0;
    if (dt <= 0) continue;
    const f = (t1 - t0) / (t1 - tk);
    const [vb, ib] = [valueAt(buf, v, k + 1), buf.value(i, k + 1)];
    const [va, ia] = [vb + (valueAt(buf, v, k) - vb) * f, ib + (buf.value(i, k) - ib) * f];
    const prod = (a1: number, b1: number, a2: number, b2: number) =>
      (2 * a1 * a2 + a1 * b2 + b1 * a2 + 2 * b1 * b2) / 6;
    span += dt;
    pvi += prod(va, vb, ia, ib) * dt;
    pvv += prod(va, vb, va, vb) * dt;
    pii += prod(ia, ib, ia, ib) * dt;
  }
  if (span === 0) {
    const [vn, in_] = [valueAt(buf, v, n - 1), buf.value(i, n - 1)];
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

/**
 * Frequency counter reading of column `col` (null: no column, or not enough
 * edges). Edges cross `threshold ± hysteresis / 2`. Frequency, period, duty
 * and pulse width are over the last `gate` seconds (reciprocal counting from
 * interpolated edge times); count is rising edges since the buffer start.
 */
export function counterReading(
  buf: TraceBuffer,
  col: string,
  mode: number,
  gate: number,
  threshold: number,
  hysteresis: number,
): number | null {
  if (buf.length < 2 || !buf.has(col)) return null;
  const th = { low: threshold - hysteresis / 2, high: threshold + hysteresis / 2 };
  const end = buf.end;
  const t0 = mode === 4 ? buf.start : Math.max(buf.start, end - gate);
  const s = edgeStats(digitize(buf, col, t0, end, th), t0, end);
  switch (mode) {
    case 0:
      return s.freq;
    case 1:
      return s.freq ? 1 / s.freq : null;
    case 2:
      return s.duty === null ? null : 100 * s.duty;
    case 3:
      return s.freq && s.duty !== null ? s.duty / s.freq : null;
    default:
      return s.rising;
  }
}
