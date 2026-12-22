/**
 * UART decoding from a digitised line: start-bit edges, then each bit read
 * at its middle from the edge list (so the trace's sample spacing does not
 * matter, only that every edge was caught). Shared by the serial monitor
 * and the logic analyser's decoder.
 */
import type { Digital } from "@/components/logic/analyzer";

export const BAUDS = [
  300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 250000, 500000, 1000000,
];
export const DEFAULT_BAUD = 9600;

export type Parity = "none" | "even" | "odd";
export const PARITIES: Parity[] = ["none", "even", "odd"];

export interface UartLine {
  baud: number;
  /** Data bits (5–9). */
  bits: number;
  parity: Parity;
  /** Stop bits (1 or 2). */
  stop: number;
  /** Idle low, start bit high. */
  invert?: boolean;
}

export interface UartFrame {
  /** Start-bit edge (s). */
  t: number;
  /** End of the last stop bit (s). */
  end: number;
  value: number;
  /** Wrong parity bit, or a stop bit read as space (framing). */
  error?: "parity" | "framing";
}

/** Shortest space that may be a start bit, in bit times (a baud rate is off by a few percent at most). */
const SHORTEST_START = 0.9;

export const frameBits = (line: UartLine) => 1 + line.bits + (line.parity === "none" ? 0 : 1) + line.stop;

/**
 * Frames in `d` (digitised over [t0, t1]). `resume` is where the next call
 * should start: the start of a frame cut off at t1, else after the last frame.
 * `glitches` counts the pulses too short for a start bit that no frame followed (a pin while its
 * port is set up): they are passed over, so the frames after them are read right.
 */
export function decodeUart(
  digital: Digital,
  t0: number,
  t1: number,
  line: UartLine,
): { frames: UartFrame[]; resume: number; glitches: number } {
  const bitTime = 1 / line.baud;
  const frameLength = frameBits(line);
  const mark = !line.invert;
  // Line level (true = high) at t.
  const levelAt = (t: number) => {
    let lo = 0;
    let hi = digital.edges.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (digital.edges[m].t <= t) lo = m + 1;
      else hi = m;
    }
    return lo === 0 ? digital.start : digital.edges[lo - 1].high;
  };
  const isMark = (t: number) => levelAt(t) === mark;

  const frames: UartFrame[] = [];
  let glitches = 0;
  let resume = t0;
  let after = t0;
  for (const [i, e] of digital.edges.entries()) {
    // A start bit: mark → space, not inside the frame just read.
    if (e.t < after || e.high === mark) continue;
    if (e.t + frameLength * bitTime > t1) return { frames, resume: e.t - bitTime / 4, glitches };
    const at = (k: number) => e.t + (k + 0.5) * bitTime;
    let value = 0;
    for (let k = 0; k < line.bits; k++) if (isMark(at(1 + k))) value |= 1 << k;
    let error: UartFrame["error"];
    if (line.parity !== "none") {
      let ones = isMark(at(1 + line.bits)) ? 1 : 0;
      for (let k = 0; k < line.bits; k++) ones += (value >> k) & 1;
      if ((ones % 2 === 0) !== (line.parity === "even")) error = "parity";
    }
    const firstStop = frameLength - line.stop;
    for (let k = firstStop; k < frameLength; k++) if (!isMark(at(k))) error = "framing";
    const rise = digital.edges.at(i + 1)?.t ?? t1;
    if (error === "framing" && rise - e.t < SHORTEST_START * bitTime) {
      glitches++;
      resume = rise;
      continue;
    }
    frames.push({ t: e.t, end: e.t + frameLength * bitTime, value, ...(error ? { error } : {}) });
    // Resynchronise from the middle of the first stop bit.
    after = at(firstStop);
    resume = after;
  }
  return { frames, resume: Math.max(resume, t1 - bitTime / 4), glitches };
}
