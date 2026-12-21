/**
 * Simulation checks for the examples library: shared helpers.
 *
 * Every example is run through the real wasm engine and checked for the one
 * or two results its description promises. Each category has its own test
 * file, `tests/<file>.sim.test.ts` (file names in `CATEGORY_FILE`), so the
 * categories run in parallel and can be written independently.
 *
 * Adding an example:
 * 1. Write it in its category's source file (`src/examples/<file>.ts`) with
 *    the `Sketch` builder (`build.ts`). Ids are kebab-case and unique.
 * 2. In `tests/<file>.sim.test.ts`, add an entry with the same id to the
 *    object passed to `simulates`: run the circuit and assert the numbers
 *    the description states (a voltage, a frequency, which LED is lit, what
 *    a display reads), with tolerances that say what is being checked.
 *    - DC circuits: `solve(example(id))` (operating point; switches and
 *      sliders as saved, or changed with `edit`).
 *    - Waveforms: `run(s, tstop, tstep)` and the trace helpers (`after`,
 *      `at`, `rises`, `frequency`, `duty`, `average`, `amplitude`).
 *    - LEDs, displays, serial output, inputs changed while running: `Bench`.
 * 3. An example that cannot run as it comes (no firmware shipped) goes in the
 *    `skip` argument with the reason; `simulates` fails without one or the other.
 * 4. `examples.test.ts` checks the drawing (no overlaps, no hidden joins, no
 *    loose wire ends) of every example without further work.
 * 5. The live run opens at the circuit's automatic speed (two periods of its
 *    fastest source per second; see `engine/live.ts`). If what the check waits
 *    for would take over `WATCH_SECONDS` to watch at that speed (a motor behind
 *    kHz PWM, a 1 Hz oscillator with no source to time it), the check fails:
 *    set `speed` (simulated seconds per real second, or "max") with
 *    `Sketch.settings`.
 *
 * Nets: name the ones you measure with net labels (`Sketch.label`) and read
 * them by name; for unnamed nets use `net(s, "R1", 2)` or `net(s, "U1", "out")`.
 */
import { describe, expect, it } from "vitest";
import type { Schematic } from "@/editor/model";
import { connectivity } from "@/editor/netlist";
import { partCurrents } from "@/editor/flow";
import type { DcSolution, TranResult } from "@/engine/protocol";
import type { Screen, TextScreen } from "@/engine/runner";
import { TransientSession } from "@/engine/wasm/engine";
import { autoSpeed, documentSpeed, speedLabel } from "@/engine/live";
import { serialDriver, serialTx } from "@/lib/serialLink";
import { dc, netlistOf, tran } from "@/parts/fixtures";
import { pinNamesOf } from "@/parts/registry";
import { BY_CATEGORY, EXAMPLES, type Category } from "../index";

/** The example's schematic, freshly built. */
export function example(id: string): Schematic {
  const e = EXAMPLES.find((x) => x.id === id);
  if (!e) throw new Error(`no example ${id}`);
  return e.build();
}

/** A copy of `s` with some parts' parameters changed (switch positions, slider values, ...). */
export function edit(s: Schematic, params: Record<string, Record<string, number>>): Schematic {
  return {
    ...s,
    parts: s.parts.map((p) => (params[p.id] ? { ...p, params: { ...p.params, ...params[p.id] } } : p)),
  };
}

/** The net on pin `pin` (1-based number or pin name) of part `id`. */
export function net(s: Schematic, id: string, pin: number | string = 1): string {
  const part = s.parts.find((p) => p.id === id);
  if (!part) throw new Error(`no part ${id}`);
  const k = typeof pin === "number" ? pin - 1 : (pinNamesOf(part)?.indexOf(pin) ?? -1);
  const name = connectivity(s).nets[id]?.[k];
  if (name === undefined) throw new Error(`${id} has no connected pin ${pin}`);
  return name;
}

/** Operating point (DC). Node voltages by net name ("0" is ground and not listed). */
export const solve = (s: Schematic): DcSolution => dc(netlistOf(s));

/**
 * Longest stretch of simulated time the running check waited for a result, from the start or
 * from its latest input (a switch flipped, bytes sent): how long the example takes to show what
 * it promises (see `simulates`).
 */
let reached = 0;
const reach = (t: number) => void (reached = Math.max(reached, t));

/** Transient run from the operating point to `tstop`, output every `tstep`. */
export function run(s: Schematic, tstop: number, tstep: number): TranResult {
  reach(tstop);
  return tran(netlistOf(s), tstop, tstep);
}

/** Samples of net `name` (ground reads 0). */
export const trace = (r: TranResult, name: string): number[] =>
  name === "0" ? r.time.map(() => 0) : r.nodeVoltages[name];

/** Samples of `name` from time `t0` on. */
export const after = (r: TranResult, name: string, t0: number): number[] =>
  trace(r, name).filter((_, k) => r.time[k] >= t0);

/** Value of `name` at the first time point at or after `t`. */
export const at = (r: TranResult, name: string, t: number): number =>
  trace(r, name)[r.time.findIndex((u) => u >= t)];

/** Times at which `name` rises through `level` (from `t0` on). */
export function rises(r: TranResult, name: string, level: number, t0 = 0): number[] {
  const v = trace(r, name);
  return r.time.filter((t, k) => t >= t0 && k > 0 && v[k - 1] < level && v[k] >= level);
}

/** Times at which `name` falls through `level` (from `t0` on). */
export function falls(r: TranResult, name: string, level: number, t0 = 0): number[] {
  const v = trace(r, name);
  return r.time.filter((t, k) => t >= t0 && k > 0 && v[k - 1] >= level && v[k] < level);
}

export const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
/** Half the peak-to-peak swing. */
export const amplitude = (v: number[]) => (Math.max(...v) - Math.min(...v)) / 2;

/** Mean period from a list of edge times, skipping the first `skip`. */
export function period(edges: number[], skip = 0): number {
  const e = edges.slice(skip);
  if (e.length < 2) throw new Error(`need two edges, got ${e.length}`);
  return (e[e.length - 1] - e[0]) / (e.length - 1);
}

/** Frequency of `name` from its rising edges through `level` after `t0` (Hz). */
export const frequency = (r: TranResult, name: string, level: number, t0 = 0) =>
  1 / period(rises(r, name, level, t0));

/** Time-weighted mean of `name` from `t0` on (exact for unevenly spaced points). */
export function average(r: TranResult, name: string, t0 = 0): number {
  const v = trace(r, name);
  let [area, span] = [0, 0];
  for (let k = 1; k < r.time.length; k++) {
    if (r.time[k - 1] < t0) continue;
    const dt = r.time[k] - r.time[k - 1];
    area += ((v[k] + v[k - 1]) / 2) * dt;
    span += dt;
  }
  return area / span;
}

/** Share of the time from `t0` on that `name` is at or above `level`. */
export function duty(r: TranResult, name: string, level: number, t0 = 0): number {
  const v = trace(r, name);
  let [high, span] = [0, 0];
  for (let k = 1; k < r.time.length; k++) {
    if (r.time[k - 1] < t0) continue;
    const dt = r.time[k] - r.time[k - 1];
    if (v[k - 1] >= level) high += dt;
    span += dt;
  }
  return high / span;
}

/** Logic level of a voltage: 1 above 70 % of `vcc`, 0 below 30 %, else an error. */
export function logic(volts: number, vcc = 5): 0 | 1 {
  if (volts >= 0.7 * vcc) return 1;
  if (volts <= 0.3 * vcc) return 0;
  throw new Error(`${volts} V is neither low nor high for a ${vcc} V supply`);
}

/** Current (A) from which an LED counts as lit: the canvas starts drawing light at 1 µA, people see ~0.5 mA. */
export const LED_ON = 0.5e-3;

/** Text a character display shows, row by row (CGRAM characters as their code). */
export const displayText = (screen: TextScreen): string[] =>
  screen.rows.map((row) => String.fromCharCode(...row).replace(/[\0-\x07]/g, (c) => `{${c.charCodeAt(0)}}`));

/** A net to type serial text into: its baud rate and logic high (V, default 5). */
interface Keyboard {
  net: string;
  baud: number;
  high?: number;
}

/**
 * A running circuit, as the canvas sees it: node voltages, the current into
 * every part's pins, displays and serial output, and inputs that can be
 * changed while it runs (a switch flipped, a slider moved).
 */
export class Bench {
  readonly session: TransientSession;
  private readonly nodes: string[];
  private readonly screens: Record<string, Screen> = {};
  private serialOut: Record<string, number[]> = {};
  /** Simulated time of the latest input: waiting for people does not count as showing. */
  private since = 0;

  /**
   * Solves the operating point (or powers on from rest with `start: "zero"`), then takes one
   * solver point (at most `tstep`): the engine reports device currents only for accepted points,
   * so without it `currents()` would read nothing until the first `until`. `keyboard` is what
   * `type` sends on, as a line of the Serial tab does.
   */
  constructor(
    readonly schematic: Schematic,
    tstep = 1e-5,
    { keyboard, ...opts }: { maxStep?: number; start?: "op" | "zero"; keyboard?: Keyboard } = {},
  ) {
    const netlist = netlistOf(schematic);
    if (keyboard)
      netlist.elements.push(
        ...serialDriver("KEYS", keyboard.net, {
          baud: keyboard.baud,
          bits: 8,
          parity: "none",
          stop: 1,
          high: keyboard.high ?? 5,
        }),
      );
    this.session = new TransientSession(JSON.stringify(netlist), JSON.stringify({ tstep, ...opts }));
    this.nodes = this.session.nodes();
    this.session.advance(tstep, 1);
  }

  /** Type `text` on the bench's keyboard (constructor option), 8N1. */
  type(text: string): this {
    for (const c of text) this.set(serialTx("KEYS"), c.charCodeAt(0));
    return this;
  }

  /** Run on to simulated time `t` (seconds). */
  until(t: number): this {
    reach(t - this.since);
    while (this.session.time() < t * (1 - 1e-12)) this.session.advance(t, 1e6);
    for (const [id, s] of Object.entries(JSON.parse(this.session.takeScreens()) as Record<string, Screen>))
      this.screens[id] = s;
    for (const [id, bytes] of Object.entries(
      JSON.parse(this.session.takeSerial()) as Record<string, number[]>,
    ))
      this.serialOut[id] = [...(this.serialOut[id] ?? []), ...bytes];
    return this;
  }

  /** Run on for another `dt` seconds. */
  for(dt: number): this {
    return this.until(this.session.time() + dt);
  }

  /** Simulated time now. */
  get time(): number {
    return this.session.time();
  }

  /** Voltage of net `name` now. */
  v(name: string): number {
    if (name === "0") return 0;
    const k = this.nodes.indexOf(name);
    if (k < 0) throw new Error(`no net ${name}`);
    return this.session.current()[1 + k];
  }

  /** Voltage at pin `pin` of part `id` now. */
  pinV(id: string, pin: number | string = 1): number {
    return this.v(net(this.schematic, id, pin));
  }

  /** Current into each pin of each part now (what the canvas animates). */
  currents(): Record<string, number[]> {
    const flat = this.session.deviceCurrents();
    const devices: Record<string, number[]> = {};
    let k = 0;
    for (const id of this.session.devices()) {
      if (k >= flat.length) break;
      devices[id] = Array.from(flat.subarray(k + 1, k + 1 + flat[k]));
      k += 1 + flat[k];
    }
    return partCurrents(this.schematic, devices);
  }

  /** Current into pin `pin` (1-based) of part `id` now. */
  current(id: string, pin = 1): number {
    return this.currents()[id]?.[pin - 1] ?? 0;
  }

  /** True if LED `id` carries at least `LED_ON` forward (into its anode, pin 1). */
  lit(id: string): boolean {
    return this.current(id, 1) >= LED_ON;
  }

  /** Set live input `index` of engine element `element` (a switch: 0 open, 1 closed). */
  set(element: string, value: number, index = 0): this {
    this.session.setInput(element, index, value);
    this.since = this.time;
    return this;
  }

  /** Hold push button `id` down (a saved button is never pressed: `pressed` is canvas-only). */
  press(id: string): this {
    return this.set(id, 1);
  }

  /** Let go of push button `id`. */
  release(id: string): this {
    return this.set(id, 0);
  }

  /** The latest screen of display part `id` (its element id, or one starting with "id:"). */
  screen(id: string): Screen | undefined {
    const key = Object.keys(this.screens).find((k) => k === id || k.startsWith(`${id}:`));
    return key === undefined ? undefined : this.screens[key];
  }

  /** Text on character display `id`, row by row. */
  text(id: string): string[] {
    const s = this.screen(id);
    if (s?.type !== "text") throw new Error(`${id} shows no text`);
    return displayText(s);
  }

  /** Everything element `id` (a microcontroller) sent on its serial port so far. */
  serial(id: string): string {
    const key = Object.keys(this.serialOut).find((k) => k === id || k.startsWith(`${id}:`));
    return key === undefined ? "" : String.fromCharCode(...this.serialOut[key]);
  }

  /** Bytes to element `id`'s serial port. */
  send(id: string, text: string): this {
    this.session.sendSerial(
      id,
      [...text].map((c) => c.charCodeAt(0)),
    );
    this.since = this.time;
    return this;
  }
}

/** Longest a reader should wait, in real seconds, to see what an example promises. */
export const WATCH_SECONDS = 10;

/** One example's check: throws (through `expect`) if the example does not do what it says. */
export type Check = () => void | Promise<void>;

/**
 * Register the simulation checks of one category: a check per example of the
 * category, or a reason in `skip` why it cannot run. Fails if an example has
 * neither, or if a check names an example that is not in the category. A check
 * also fails if the simulated time it waits for (from the start or its latest
 * input) takes longer than `WATCH_SECONDS` to play at the example's live speed.
 */
export function simulates(
  category: Category,
  checks: Record<string, Check>,
  skip: Record<string, string> = {},
  timeout = 30_000,
): void {
  describe(`${category} examples simulate as described`, () => {
    it("has a check, or a reason why not, for every example of the category", () => {
      const ids = BY_CATEGORY[category].map((e) => e.id);
      const covered = new Set([...Object.keys(checks), ...Object.keys(skip)]);
      expect(
        ids.filter((id) => !covered.has(id)),
        "examples without a check",
      ).toEqual([]);
      expect(
        [...covered].filter((id) => !ids.includes(id)),
        "checks for other categories",
      ).toEqual([]);
      for (const [id, why] of Object.entries(skip))
        expect(why.length, `reason to skip ${id}`).toBeGreaterThan(15);
    });
    for (const [id, check] of Object.entries(checks)) {
      it(
        id,
        async () => {
          reached = 0;
          await check();
          // What the check waited for must play within `WATCH_SECONDS` at the speed the example
          // opens with; else give it a `speed` in its settings.
          const s = example(id);
          const speed = documentSpeed(s.sim) ?? autoSpeed(netlistOf(s));
          expect(reached / speed, `real seconds to show at ${speedLabel(speed)}`).toBeLessThanOrEqual(
            WATCH_SECONDS,
          );
        },
        timeout,
      );
    }
  });
}
