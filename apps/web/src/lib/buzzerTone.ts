/**
 * The tone a buzzer gives, read from the trace buffer. A passive buzzer follows the current through
 * its coil, so its pitch is measured in simulated time: it is right at any run speed, while beeps
 * and glides stretch with a slower run. An active one whistles at its own pitch on DC.
 */
import type { TraceBuffer } from "@/engine/trace";
import { meterReading, valueAt, type MeterInput } from "./meter";

/** Pitch of an active buzzer (Hz): typical, makers differ. */
export const ACTIVE_HZ = 2300;
/** Audible range (Hz). */
const [LOWEST, HIGHEST] = [20, 20e3];
/** Spans looked back over (s), shortest first so that a high tone's pitch is up to date. */
const SPANS = [5e-3, 20e-3, 2.5 / LOWEST];
/** Time (s) an active buzzer's current is averaged over: longer than a PWM period. */
const ACTIVE_SPAN = 5e-3;
/** Periods without a new cycle after which the tone has ended. */
const ENDED = 2;

/** How a buzzer hears its current: the voltage `across` its `ohms`, sounding from `on` (A). */
export interface BuzzerInput {
  active: boolean;
  across: MeterInput;
  ohms: number;
  on: number;
}

/** Frequency (Hz) the buzzer sounds at now, or null while it is silent. */
export function buzzerTone(buffer: TraceBuffer, b: BuzzerInput): number | null {
  const volts = b.on * b.ohms;
  if (b.active) return (meterReading(buffer, b.across, "dc", ACTIVE_SPAN) ?? 0) >= volts ? ACTIVE_HZ : null;
  for (const span of SPANS) {
    const cycles = risingEdges(buffer, b.across, span, volts);
    if (cycles.length < 2) continue;
    const last = cycles[cycles.length - 1];
    const period = (last - cycles[0]) / (cycles.length - 1);
    const audible = period >= 1 / HIGHEST && period <= 1 / LOWEST;
    return audible && buffer.end - last < ENDED * period ? 1 / period : null;
  }
  return null;
}

/** Times `m` rises through the middle of its range in the last `span`; none if it swings less than `swing`. */
function risingEdges(buffer: TraceBuffer, input: MeterInput, span: number, swing: number): number[] {
  const from = buffer.indexAt(buffer.end - span);
  let [min, max] = [Infinity, -Infinity];
  for (let i = from; i < buffer.length; i++) {
    const v = valueAt(buffer, input, i);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!(max - min >= swing)) return [];
  const mid = (min + max) / 2;
  // A cycle must first go well below the middle, so noise around it does not count.
  const low = mid - (max - min) / 5;
  const times: number[] = [];
  let armed = false;
  for (let i = from + 1; i < buffer.length; i++) {
    const [a, v] = [valueAt(buffer, input, i - 1), valueAt(buffer, input, i)];
    armed ||= a < low;
    if (!armed || v < mid) continue;
    const [t0, t1] = [buffer.time(i - 1), buffer.time(i)];
    times.push(a < mid ? t0 + ((t1 - t0) * (mid - a)) / (v - a) : t0);
    armed = false;
  }
  return times;
}
