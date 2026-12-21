import { MAX_CHANNELS } from "./logic/LogicAnalyzer";
import { CHANNELS, MAX_TRACES, type Trace } from "./scope/Scope";

/** Why a probe was not added: every channel is in use. */
export const SCOPE_FULL = `The scope has ${MAX_TRACES} channels (${CHANNELS[0]} to ${CHANNELS[MAX_TRACES - 1]}): remove one to probe another signal.`;
export const LOGIC_FULL = `The logic analyzer has ${MAX_CHANNELS} channels (0 to ${MAX_CHANNELS - 1}): remove one to add another.`;
export const SERIAL_FULL = "Serial has one RX and one TX: remove one to connect another wire.";

/**
 * The scope probe tool on `key`: removes it when it is shown, else gives it the first free
 * channel (A, B, C, D); `full` when all four are taken (nothing changes).
 */
export function toggleTrace(ts: Trace[], key: string): { traces: Trace[]; full: boolean } {
  if (ts.some((t) => t.key === key)) return { traces: ts.filter((t) => t.key !== key), full: false };
  const used = new Set(ts.map((t) => t.slot));
  const slot = [...Array(MAX_TRACES).keys()].find((s) => !used.has(s));
  return slot === undefined ? { traces: ts, full: true } : { traces: [...ts, { key, slot }], full: false };
}

/** The logic probe tool on `net`: removes it when shown, else adds it as the next channel. */
export function toggleChannel(cs: string[], net: string): { channels: string[]; full: boolean } {
  if (cs.includes(net)) return { channels: cs.filter((c) => c !== net), full: false };
  return cs.length < MAX_CHANNELS ? { channels: [...cs, net], full: false } : { channels: cs, full: true };
}
