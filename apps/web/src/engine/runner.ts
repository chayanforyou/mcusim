/**
 * Real-time pacing for a streamed transient run. Lives in the worker; kept
 * free of wasm and worker APIs so it can be tested with a fake session and clock.
 *
 * Every tick advances simulated time by `speed × elapsed real time` (simulated
 * seconds per real second), within a CPU budget. If the engine cannot keep up,
 * the run slows down instead of building a backlog, and `ratio` reports it.
 * An infinite speed ("max") uses the whole budget of every tick.
 */

import { ClampWatch, type Clamped, type InputBridge } from "./clamp";

/** The subset of the wasm `TransientSession` the runner uses. */
export interface SessionLike {
  time(): number;
  nodes(): string[];
  devices(): string[];
  setProbes(ids: string[]): void;
  /** Nets whose waveforms are read; until the first call, all (see `Watched`). */
  setWatched?(nets: string[]): void;
  current(): Float64Array;
  advance(until: number, maxPoints: number): Float64Array;
  deviceCurrents(): Float64Array;
  /** Serial output since the last call, JSON `{"<element id>": [bytes]}`. */
  takeSerial(): string;
  /** Changed displays since the last call, JSON `{"<element id>": Screen}`. */
  takeScreens(): string;
  /** Logic input pins, JSON `[[part, pin, device], ...]` (see `clamp.ts`). */
  inputBridges?(): string;
}

/** What a display reports: a whole screen, or a colour display's changed rectangle. */
export type Screen = TextScreen | DotScreen | SegmentScreen | ColorPatch;

/** What a display shows on the canvas (colour patches merged into a frame). */
export type ShownScreen = TextScreen | DotScreen | SegmentScreen | ColorFrame;

/** Changed rectangle of a colour display's memory. */
export interface ColorPatch {
  type: "color";
  width: number;
  height: number;
  x: number;
  y: number;
  /** 0: no pixel changed. */
  w: number;
  h: number;
  /** RGB565 big-endian, row by row, base64. */
  data: string;
  on: boolean;
  invert: boolean;
}

/** A colour display's whole memory, as RGBA. */
export interface ColorFrame {
  type: "frame";
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** Counts merged patches, so a view knows to redraw. */
  version: number;
  on: boolean;
  invert: boolean;
}

/** Pixels of a monochrome dot display. */
export interface DotScreen {
  type: "dots";
  width: number;
  height: number;
  /** Rows top to bottom, `width / 8` bytes each, most significant bit = leftmost pixel. */
  pixels: number[];
  /** Brightness 0–1. */
  level: number;
  on: boolean;
}

/** Seven-segment digits, left to right. */
export interface SegmentScreen {
  type: "segments";
  /** Per digit: bit 7 DP, 6 A, 5 B, 4 C, 3 D, 2 E, 1 F, 0 G. */
  digits: number[];
  level: number;
  on: boolean;
}

/** What a character display (HD44780) shows. */
export interface TextScreen {
  type: "text";
  /** Character codes per row (0–7: CGRAM characters). */
  rows: number[][];
  /** CGRAM: 8 characters × 8 rows of 5 pixels (bit 4 = left). */
  cgram: number[];
  on: boolean;
  /** Underline cursor and blinking block at [row, column]. */
  cursor: [number, number] | null;
  blink: [number, number] | null;
}

/** One batch of samples for the UI. */
export interface Chunk {
  /** Column names: `t`, then `v:<node>` per node, then `i:<device>` per probe. */
  columns: string[];
  /** Rows of `columns.length` numbers, flattened. */
  rows: Float64Array;
  /** Simulated time reached. */
  time: number;
  /** Achieved fraction of the requested speed over the last tick (1 = real time). */
  ratio: number;
  /** Terminal currents per device id at `time` (into each terminal). */
  currents: Record<string, number[]>;
  /** Character displays whose contents changed during the chunk. */
  screens?: Record<string, Screen>;
  /** Inputs found driven beyond their supply in this chunk (each reported once per run). */
  clamped?: Clamped[];
}

export interface Clock {
  now(): number;
  schedule(fn: () => void, ms: number): () => void;
}

/** Real time between ticks. A tick that is behind works through all of it. */
const TICK_MS = 16;
/** Longest real-time gap one tick catches up on (after a stall or a hidden tab). */
const MAX_GAP_MS = 100;
/** Points per wasm call: small enough that one call stays well inside the budget. */
const POINTS_PER_CALL = 200;

export class RealtimeRunner {
  private probes: string[] = [];
  private speed: number;
  private target = 0;
  private last = 0;
  private cancel: (() => void) | null = null;
  private stopped = false;
  private clamps: ClampWatch;

  constructor(
    private session: SessionLike,
    opts: { speed: number; probes: string[]; nets?: string[] },
    private emit: (c: Chunk) => void,
    private fail: (message: string) => void,
    private clock: Clock,
  ) {
    this.speed = opts.speed;
    this.watch(opts.probes, opts.nets);
    this.clamps = new ClampWatch(JSON.parse(session.inputBridges?.() ?? "[]") as InputBridge[]);
  }

  get running() {
    return this.cancel !== null;
  }

  /** Send the t = 0 point and start ticking. */
  start() {
    this.target = this.session.time();
    this.send(this.session.current(), 1);
    this.resume();
  }

  pause() {
    this.cancel?.();
    this.cancel = null;
  }

  resume() {
    if (this.stopped || this.cancel) return;
    this.last = this.clock.now();
    this.cancel = this.clock.schedule(() => this.tick(), TICK_MS);
  }

  stop() {
    this.pause();
    this.stopped = true;
  }

  /** Simulated seconds per real second; `Infinity` runs as fast as the budget allows. */
  setSpeed(speed: number) {
    this.speed = speed;
  }

  /** While paused: advance by what one tick covers at the current speed, then stay paused. */
  stepOnce() {
    if (this.stopped || this.cancel) return;
    this.target = this.session.time();
    this.guarded(() => this.advanceBy(TICK_MS / 1000, this.clock.now()));
  }

  /**
   * Probed devices (unknown ids are dropped: they were not simulated), and the nets whose
   * waveforms are read (all when absent).
   */
  watch(ids: string[], nets?: string[]) {
    const known = new Set(this.session.devices());
    this.probes = ids.filter((id) => known.has(id));
    this.session.setProbes(this.probes);
    if (nets) this.session.setWatched?.(nets);
  }

  private columns() {
    return ["t", ...this.session.nodes().map((n) => `v:${n}`), ...this.probes.map((p) => `i:${p}`)];
  }

  private currents(): Record<string, number[]> {
    const flat = this.session.deviceCurrents();
    const out: Record<string, number[]> = {};
    let k = 0;
    for (const id of this.session.devices()) {
      if (k >= flat.length) break;
      const n = flat[k];
      out[id] = Array.from(flat.subarray(k + 1, k + 1 + n));
      k += 1 + n;
    }
    return out;
  }

  private send(rows: Float64Array, ratio: number) {
    const chunk: Chunk = {
      columns: this.columns(),
      rows,
      time: this.session.time(),
      ratio,
      currents: this.currents(),
    };
    const clamped = this.clamps.check(chunk.currents);
    if (clamped.length > 0) chunk.clamped = clamped;
    // Serial lines are read from their wires (`lib/serialLink.ts`); the chips' own logs of sent
    // bytes are only taken so that they do not grow.
    this.session.takeSerial();
    const screens = JSON.parse(this.session.takeScreens()) as Record<string, Screen>;
    if (Object.keys(screens).length > 0) chunk.screens = screens;
    this.emit(chunk);
  }

  tick() {
    const begin = this.clock.now();
    if (!this.guarded(() => this.step())) return;
    // Ticks start every TICK_MS, not TICK_MS after the work: a run that is behind uses
    // the core. A zero delay still yields, so the worker keeps handling messages.
    const wait = Math.max(0, TICK_MS - (this.clock.now() - begin));
    if (this.cancel) this.cancel = this.clock.schedule(() => this.tick(), wait);
  }

  /** Run `work`; any failure (solver, serial, displays, currents) ends the run with a message. */
  private guarded(work: () => void): boolean {
    try {
      work();
      return true;
    } catch (e) {
      this.stop();
      this.fail(e instanceof Error ? e.message : String(e));
      return false;
    }
  }

  private step() {
    const now = this.clock.now();
    const gap = Math.min(now - this.last, MAX_GAP_MS) / 1000;
    this.last = now;
    this.advanceBy(gap, now);
  }

  /** Advance by `gap` real seconds' worth of simulated time, within the budget from `now`. */
  private advanceBy(gap: number, now: number) {
    const start = this.session.time();
    const max = !Number.isFinite(this.speed);
    // The target moves at exactly `speed`; a step that overshoots it is not counted twice.
    this.target = max ? Infinity : this.target + this.speed * gap;

    const parts: Float64Array[] = [];
    while (this.session.time() < this.target && this.clock.now() - now < TICK_MS) {
      const rows = this.session.advance(this.target, POINTS_PER_CALL);
      if (rows.length === 0) break;
      parts.push(rows);
    }
    // Behind schedule: report the achieved fraction and drop the backlog, so the
    // run slows down instead of racing to catch up later.
    const now2 = this.session.time();
    const wanted = this.speed * gap;
    const ratio = max || now2 >= this.target || wanted <= 0 ? 1 : Math.max(0, (now2 - start) / wanted);
    if (now2 < this.target) this.target = now2;

    const rows = new Float64Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (rows.set(p, at), at + p.length), 0);
    this.send(rows, ratio);
  }
}

/**
 * Stop a live run and free its wasm session. After a wasm panic `free` may throw; the
 * session is dropped anyway so the next run can start.
 */
export function releaseRun(run: { runner: { stop(): void }; session: { free(): void } }) {
  run.runner.stop();
  try {
    run.session.free();
  } catch {
    // Already broken: nothing left to free.
  }
}
