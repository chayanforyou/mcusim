/**
 * Timer for the worker's run loop (`Clock.schedule`).
 *
 * Browsers clamp nested `setTimeout(fn, 0)` to about 4 ms, which idles a run that is
 * behind schedule. A zero delay is therefore posted as a MessageChannel message: it still
 * yields to the event loop but is not clamped. Positive delays use `setTimeout`.
 *
 * Ordering (assumed from the HTML spec, not measured in a browser): channel messages and
 * the worker's incoming messages are both posted-message tasks, handled in arrival order,
 * and each tick posts only one message behind those already queued. So a `pause` or `stop`
 * that arrived before the next tick is handled first, and its cancel stops that tick.
 */
export type Schedule = (fn: () => void, ms: number) => () => void;

const timeout: Schedule = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

/** A `Schedule`; without MessageChannel (or with `Channel` null) every delay uses `setTimeout`. */
export function yieldingSchedule(
  Channel: typeof MessageChannel | null = globalThis.MessageChannel ?? null,
): Schedule {
  if (!Channel) return timeout;
  const channel = new Channel();
  // Pending zero-delay callbacks by id; a cancelled one is deleted, so its message does nothing.
  const pending = new Map<number, () => void>();
  let nextId = 0;
  channel.port1.onmessage = (e: MessageEvent<number>) => {
    const fn = pending.get(e.data);
    pending.delete(e.data);
    fn?.();
  };
  return (fn, ms) => {
    if (ms > 0) return timeout(fn, ms);
    const id = nextId++;
    pending.set(id, fn);
    channel.port2.postMessage(id);
    return () => pending.delete(id);
  };
}
