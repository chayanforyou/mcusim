import { afterEach, describe, expect, it, vi } from "vitest";
import { yieldingSchedule } from "./schedule";

/**
 * A MessageChannel whose messages join one FIFO task queue, shared with simulated
 * incoming worker messages (the browser's posted-message task order, assumed).
 */
function fifoChannel() {
  const tasks: (() => void)[] = [];
  class Channel {
    port1 = { onmessage: null as ((e: { data: unknown }) => void) | null };
    port2 = { postMessage: (data: unknown) => tasks.push(() => this.port1.onmessage?.({ data })) };
  }
  const runAll = () => {
    for (let task; (task = tasks.shift());) task();
  };
  return { Channel: Channel as unknown as typeof MessageChannel, tasks, runAll };
}

describe("yieldingSchedule", () => {
  afterEach(() => vi.useRealTimers());

  it("runs zero delays in order, after the current task, and honours cancel", async () => {
    const schedule = yieldingSchedule();
    const ran: string[] = [];
    schedule(() => ran.push("a"), 0);
    const cancelB = schedule(() => ran.push("b"), 0);
    schedule(() => ran.push("c"), 0);
    cancelB();
    expect(ran).toEqual([]);
    await new Promise((r) => setTimeout(r, 20));
    expect(ran).toEqual(["a", "c"]);
  });

  it("uses setTimeout for positive delays", () => {
    vi.useFakeTimers();
    const { Channel, tasks } = fifoChannel();
    const schedule = yieldingSchedule(Channel);
    const fn = vi.fn();
    const cancel = schedule(fn, 5);
    schedule(fn, 5);
    cancel();
    expect(tasks).toHaveLength(0);
    vi.advanceTimersByTime(5);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("falls back to setTimeout without MessageChannel", () => {
    vi.useFakeTimers();
    const schedule = yieldingSchedule(null);
    const fn = vi.fn();
    schedule(fn, 0);
    schedule(fn, 0)();
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("lets a stop that arrives during a tick cancel the next tick", () => {
    const { Channel, tasks, runAll } = fifoChannel();
    const schedule = yieldingSchedule(Channel);
    let ticks = 0;
    let cancel = () => {};
    const tick = () => {
      if (++ticks > 10) return; // cancel failed: end instead of looping
      // While this tick works, a `stop` message arrives and is queued ahead of the next tick.
      if (ticks === 2) tasks.push(() => cancel());
      cancel = schedule(tick, 0);
    };
    cancel = schedule(tick, 0);
    runAll();
    expect(ticks).toBe(2);
  });
});
