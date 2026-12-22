import { describe, expect, it, vi } from "vitest";
import { RealtimeRunner, releaseRun, type Chunk, type Clock, type SessionLike } from "./runner";

/** Session that steps in fixed `dt` and costs `costMs` of clock time per point. */
function fakeSession(clock: { t: number }, dt: number, costMs = 0) {
  let time = 0;
  const s = {
    costMs,
    probes: [] as string[],
    time: () => time,
    nodes: () => ["out"],
    devices: () => ["V1", "R1"],
    setProbes: (ids: string[]) => void (s.probes = ids),
    current: () => new Float64Array([time, 0, ...s.probes.map(() => NaN)]),
    advance: (until: number, max: number) => {
      const rows: number[] = [];
      for (let n = 0; n < max && time < until; n++) {
        time += dt;
        clock.t += s.costMs;
        rows.push(time, Math.sin(time), ...s.probes.map(() => 1));
      }
      return new Float64Array(rows);
    },
    deviceCurrents: () => new Float64Array([2, -1, 1, 2, 1, -1]),
    takeSerial: () => "{}",
    takeScreens: () => "{}",
  };
  return s satisfies SessionLike;
}

function manualClock() {
  const c = { t: 0, queue: [] as (() => void)[] };
  const clock: Clock = {
    now: () => c.t,
    schedule: (fn) => {
      c.queue.push(fn);
      return () => (c.queue = c.queue.filter((f) => f !== fn));
    },
  };
  /** Advance real time by `ms` and run the pending tick. */
  const step = (ms: number) => {
    c.t += ms;
    const fn = c.queue.shift();
    fn?.();
  };
  return { c, clock, step };
}

describe("RealtimeRunner", () => {
  it("advances simulated time at the requested speed", () => {
    const { c, clock, step } = manualClock();
    const chunks: Chunk[] = [];
    const runner = new RealtimeRunner(
      fakeSession(c, 1e-5),
      { speed: 1e-3, probes: [] },
      (x) => chunks.push(x),
      () => {},
      clock,
    );
    runner.start();
    for (let i = 0; i < 10; i++) step(16);
    // 10 ticks of 16 ms at 1 ms/s = 160 µs simulated (to within one step).
    expect(chunks.at(-1)!.time).toBeCloseTo(160e-6, 5);
    expect(chunks[0].columns).toEqual(["t", "v:out"]);
    expect(chunks.at(-1)!.ratio).toBe(1);
    expect(chunks.at(-1)!.currents).toEqual({ V1: [-1, 1], R1: [1, -1] });
  });

  it("slows down instead of lagging when the engine is too slow", () => {
    const { c, clock, step } = manualClock();
    const chunks: Chunk[] = [];
    // 0.05 ms per point: a tick fits about 400 points (4 ms simulated), but 1 s/s asks for 16 ms.
    const session = fakeSession(c, 1e-5, 0.05);
    const runner = new RealtimeRunner(
      session,
      { speed: 1, probes: [] },
      (x) => chunks.push(x),
      () => {},
      clock,
    );
    runner.start();
    step(16);
    const tick2 = c.t + 16;
    step(16);
    expect(chunks.at(-1)!.ratio).toBeLessThan(0.5);
    const behind = chunks.at(-1)!.time;
    // Once the engine is fast again it does not race to catch up on missed time.
    session.costMs = 0;
    step(16);
    // It covers only the real time since the previous tick started (that tick's
    // work included), not the time it fell behind earlier.
    expect(chunks.at(-1)!.time - behind).toBeCloseTo((c.t - tick2) / 1000, 4);
    expect(chunks.at(-1)!.ratio).toBe(1);
  });

  it("keeps the worker busy while it is behind, and idles when it is not", () => {
    // 0.05 ms per point of 10 µs: 1 s/s takes 5 ms of work per simulated ms.
    for (const [speed, busy] of [
      [1, true],
      [Infinity, true],
      [0.05, false],
    ] as const) {
      const c = { t: 0, queue: [] as { fn: () => void; ms: number }[] };
      const clock: Clock = {
        now: () => c.t,
        schedule: (fn, ms) => (c.queue.push({ fn, ms }), () => {}),
      };
      const session = fakeSession(c, 1e-5, 0.05);
      const runner = new RealtimeRunner(
        session,
        { speed, probes: [] },
        () => {},
        () => {},
        clock,
      );
      runner.start();
      const [begin, work] = [c.t, { ms: 0 }];
      while (c.t - begin < 1000) {
        const { fn, ms } = c.queue.shift()!;
        c.t += ms;
        const from = c.t;
        fn();
        work.ms += c.t - from;
      }
      const share = work.ms / (c.t - begin);
      if (busy) expect(share, `${speed}`).toBeGreaterThan(0.95);
      else expect(share, `${speed}`).toBeLessThan(0.4);
    }
  });

  it("passes on the nets that are read, and leaves the engine at all of them otherwise", () => {
    const { c, clock } = manualClock();
    const session = fakeSession(c, 1e-6);
    const watched = vi.fn();
    const runner = new RealtimeRunner(
      { ...session, setWatched: watched },
      { speed: 1e-3, probes: [] },
      () => {},
      () => {},
      clock,
    );
    expect(watched).not.toHaveBeenCalled();
    runner.watch([], ["sck"]);
    expect(watched).toHaveBeenLastCalledWith(["sck"]);
  });

  it("pauses, resumes, records probes and stops on engine errors", () => {
    const { c, clock, step } = manualClock();
    const chunks: Chunk[] = [];
    const errors: string[] = [];
    const session = fakeSession(c, 1e-5);
    const runner = new RealtimeRunner(
      session,
      { speed: 1e-3, probes: ["R1", "nope"] },
      (x) => chunks.push(x),
      (m) => errors.push(m),
      clock,
    );
    expect(session.probes).toEqual(["R1"]);
    runner.start();
    step(16);
    expect(chunks.at(-1)!.columns).toEqual(["t", "v:out", "i:R1"]);
    runner.pause();
    expect(c.queue).toHaveLength(0);
    runner.resume();
    session.advance = () => {
      throw new Error("timestep too small");
    };
    step(16);
    expect(errors).toEqual(["timestep too small"]);
    expect(runner.running).toBe(false);
  });

  it("ends the run with an error when reading a chunk's outputs fails", () => {
    for (const broken of ["takeSerial", "takeScreens", "deviceCurrents"] as const) {
      const { c, clock, step } = manualClock();
      const errors: string[] = [];
      const session = fakeSession(c, 1e-5);
      const runner = new RealtimeRunner(
        session,
        { speed: 1e-3, probes: [] },
        () => {},
        (m) => errors.push(m),
        clock,
      );
      runner.start();
      session[broken] = () => {
        throw new Error("unreachable");
      };
      step(16);
      expect(errors, broken).toEqual(["unreachable"]);
      expect(runner.running).toBe(false);
      expect(c.queue).toHaveLength(0);
    }
  });

  it("runs as fast as the budget allows at infinite speed", () => {
    const { c, clock, step } = manualClock();
    const chunks: Chunk[] = [];
    // 0.05 ms per point: a tick fits about 400 points.
    const runner = new RealtimeRunner(
      fakeSession(c, 1e-5, 0.05),
      { speed: Infinity, probes: [] },
      (x) => chunks.push(x),
      () => {},
      clock,
    );
    runner.start();
    step(16);
    const first = chunks.at(-1)!.time;
    expect(first).toBeGreaterThan(1e-3);
    expect(chunks.at(-1)!.ratio).toBe(1);
    step(16);
    expect(chunks.at(-1)!.time).toBeGreaterThan(1.5 * first);
  });

  it("steps a paused run by one tick and stays paused", () => {
    const { c, clock } = manualClock();
    const chunks: Chunk[] = [];
    const runner = new RealtimeRunner(
      fakeSession(c, 1e-5),
      { speed: 1e-2, probes: [] },
      (x) => chunks.push(x),
      () => {},
      clock,
    );
    runner.start();
    runner.stepOnce(); // running: ignored
    expect(chunks).toHaveLength(1);
    runner.pause();
    runner.stepOnce();
    // One 16 ms tick at 10 ms/s = 160 µs simulated.
    expect(chunks.at(-1)!.time).toBeCloseTo(160e-6, 5);
    expect(runner.running).toBe(false);
    expect(c.queue).toHaveLength(0);
    runner.stop();
    runner.stepOnce();
    expect(chunks).toHaveLength(2);
  });
});

describe("releaseRun", () => {
  it("stops the runner even when freeing a broken session throws", () => {
    let stopped = false;
    const run = {
      runner: { stop: () => void (stopped = true) },
      session: {
        free: () => {
          throw new Error("recursive use of an object");
        },
      },
    };
    expect(() => releaseRun(run)).not.toThrow();
    expect(stopped).toBe(true);
  });
});
