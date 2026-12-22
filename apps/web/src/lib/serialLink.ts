/**
 * A serial line on any net of the circuit: text read from the simulated voltages, and bytes sent
 * through the engine's serial transmitter, so it works with software UARTs as well as an MCU's
 * USART.
 */
import { digitize } from "@/components/logic/analyzer";
import type { ElementSpec } from "@/engine/protocol";
import type { TraceBuffer } from "@/engine/trace";
import { decodeUart, frameBits, type UartLine } from "./uart";

/** A line's framing and its logic high (V). */
export type DrivenLine = UartLine & { high: number };

/** Output resistance (Ω), as a logic output. */
const R_OUT = 100;

/** Engine element that sends the bytes of driver `id` (input 0 takes one byte). */
export const serialTx = (id: string) => `${id}:TX`;

/** Elements that send serial bytes on `net` as `id`: the transmitter and its output resistance. */
export const serialDriver = (id: string, net: string, l: DrivenLine): ElementSpec[] => [
  {
    kind: "serialTx",
    id: serialTx(id),
    pos: `${id}_tx`,
    neg: "0",
    baud: l.baud,
    bits: l.bits,
    parity: l.parity,
    stop: l.stop,
    invert: l.invert ?? false,
    high: l.high,
  },
  { kind: "resistor", id: `${id}:RTX`, a: `${id}_tx`, b: net, ohms: R_OUT },
];

/** Received bytes kept per line. */
const KEEP = 64 * 1024;
/** Frames the engine is let queue ahead of simulated time (its queue holds 256). */
const AHEAD = 128;

/** A line's state for one run: kept while the Serial tab is closed or shows something else. */
export interface SerialSession {
  rx: number[];
  /** Frames with a parity or framing error, and glitches. */
  errors: number;
  /** Decoding continues from here (simulated s). */
  resume: number;
  /** Typed bytes not yet handed to the engine (held by the queue limit). */
  queue: number[];
  /** Estimated end of the last byte handed to the engine. */
  sentUntil: number;
  /** The buffer's `epoch` this state belongs to. */
  epoch: number;
}

const sessions = new WeakMap<TraceBuffer, Map<string, SerialSession>>();
const fresh = (epoch = 0): SerialSession => ({
  rx: [],
  errors: 0,
  resume: 0,
  queue: [],
  sentUntil: 0,
  epoch,
});

export function serialSession(buffer: TraceBuffer, id: string): SerialSession {
  let m = sessions.get(buffer);
  if (!m) sessions.set(buffer, (m = new Map()));
  let s = m.get(id);
  if (!s) m.set(id, (s = fresh(buffer.epoch)));
  return s;
}

/**
 * Bring `s` up to the buffer's latest sample: decode net `rx` (if any), then hand queued bytes to `send`
 * while the engine's queue has room. Returns whether anything changed.
 */
export function pumpSerial(
  session: SerialSession,
  l: DrivenLine,
  rx: string | null,
  buffer: TraceBuffer,
  send: ((byte: number) => void) | null,
): boolean {
  const n = buffer.length;
  if (n === 0) return false;
  const now = buffer.time(n - 1);
  let changed = false;
  if (buffer.epoch !== session.epoch) {
    // A new run: start over (typed bytes not yet sent still go out).
    Object.assign(session, fresh(buffer.epoch), { queue: session.queue });
    changed = true;
  }
  if (rx !== null && buffer.has(`v:${rx}`)) {
    const th = { low: 0.3 * l.high, high: 0.7 * l.high };
    const digital = digitize(buffer, `v:${rx}`, Math.max(session.resume, buffer.time(0)), now, th);
    const { frames, resume, glitches } = decodeUart(digital, session.resume, now, l);
    if (frames.length || glitches) {
      session.rx.push(...frames.map((f) => f.value));
      if (session.rx.length > KEEP) session.rx.splice(0, session.rx.length - KEEP);
      session.errors += glitches + frames.filter((f) => f.error).length;
      changed = true;
    }
    session.resume = resume;
  }
  if (send && session.queue.length) {
    const frame = frameBits(l) / l.baud;
    while (session.queue.length && Math.max(session.sentUntil, now) - now < AHEAD * frame) {
      send(session.queue.shift()!);
      session.sentUntil = Math.max(session.sentUntil, now) + frame;
      changed = true;
    }
  }
  return changed;
}

/** Forget what was received. */
export function clearSerial(session: SerialSession) {
  session.rx = [];
  session.errors = 0;
}

/** Queue typed bytes for sending. */
export function typeSerial(session: SerialSession, bytes: number[]) {
  session.queue.push(...bytes);
}

/** Received bytes as text, with control characters other than line breaks and tabs shown as hex. */
export function rxText(bytes: number[]): string {
  return bytes
    .map((b) =>
      b === 10 || b === 9 || (b >= 32 && b !== 127)
        ? String.fromCharCode(b)
        : b === 13
          ? ""
          : `[${b.toString(16).padStart(2, "0")}]`,
    )
    .join("");
}
