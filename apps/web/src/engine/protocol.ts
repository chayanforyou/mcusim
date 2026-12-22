/**
 * Typed message protocol between the UI thread and the engine worker.
 * The netlist and solution shapes mirror `engine-core`'s serde types
 * (crates/engine-core/src/{netlist,waveform}.rs, analysis/{dc,transient}.rs).
 */

import type { Chunk } from "./runner";

/** Time-dependent stimulus (SPICE-style definitions, see waveform.rs). */
export type Waveform =
  | {
      shape: "sine";
      offset: number;
      amplitude: number;
      freq: number;
      delay?: number;
      damping?: number;
      /** Degrees. */
      phase?: number;
    }
  | {
      shape: "pulse";
      v1: number;
      v2: number;
      delay?: number;
      rise?: number;
      fall?: number;
      width: number;
      period?: number;
    }
  | { shape: "pwl"; points: [number, number][] };

/** A number (DC) or a waveform. */
export type Source = number | Waveform;

/** SPICE model parameters by name (`IS`, `BF`, `VTO`, ...), case-insensitive. */
export type ModelParams = Record<string, number>;

/** Engine elements; mirrors `ElementSpec` in `engine-core/src/netlist.rs`. */
export type ElementSpec =
  | { kind: "resistor"; id: string; a: string; b: string; ohms: number }
  | { kind: "capacitor"; id: string; a: string; b: string; farads: number }
  | { kind: "inductor"; id: string; a: string; b: string; henries: number }
  | { kind: "diode"; id: string; anode: string; cathode: string; model?: ModelParams }
  | { kind: "bjt"; id: string; c: string; b: string; e: string; pnp?: boolean; model?: ModelParams }
  | {
      kind: "mosfet";
      id: string;
      d: string;
      g: string;
      s: string;
      b: string;
      pmos?: boolean;
      model?: ModelParams;
    }
  | { kind: "jfet"; id: string; d: string; g: string; s: string; pjf?: boolean; model?: ModelParams }
  | { kind: "vcvs" | "vccs"; id: string; pos: string; neg: string; cpos: string; cneg: string; gain: number }
  | { kind: "cccs" | "ccvs"; id: string; pos: string; neg: string; control: string; gain: number }
  | { kind: "mutualInductance"; id: string; l1: string; l2: string; k: number }
  | { kind: "crystal"; id: string; a: string; b: string; rm: number; lm: number; cm: number; c0: number }
  | { kind: "behavioralVoltage" | "behavioralCurrent"; id: string; pos: string; neg: string; expr: string }
  | {
      kind: "opAmp" | "comparator";
      id: string;
      inp: string;
      inn: string;
      out: string;
      vcc: string;
      vee: string;
      model?: ModelParams;
    }
  | { kind: "regulator"; id: string; input: string; out: string; gnd: string; model?: ModelParams }
  | {
      kind: "timer555";
      id: string;
      gnd: string;
      trig: string;
      out: string;
      reset: string;
      ctrl: string;
      thr: string;
      dis: string;
      vcc: string;
      model?: ModelParams;
    }
  | { kind: "subcircuit"; id: string; pins: string[]; def: SubcircuitDef }
  /** Live inputs (`setLiveInput`): switch/changeover 0: 1 = closed / on; potentiometer 0: wiper 0..1; variable 0: its value. */
  | { kind: "switch"; id: string; a: string; b: string; closed?: boolean; ron?: number; roff?: number }
  | {
      kind: "changeover";
      id: string;
      com: string;
      nc: string;
      no: string;
      on?: boolean;
      ron?: number;
      roff?: number;
    }
  | {
      /** UART transmitter: bytes written to input 0 while running are sent as frames. */
      kind: "serialTx";
      id: string;
      pos: string;
      neg: string;
      baud: number;
      bits?: number;
      parity?: "none" | "even" | "odd";
      stop?: number;
      invert?: boolean;
      high: number;
    }
  | {
      /** Settings are live inputs 0–5 in this order (see `FUNCGEN_INPUTS`). */
      kind: "functionGenerator";
      id: string;
      pos: string;
      neg: string;
      wave: "sine" | "square" | "triangle" | "sawtooth";
      freq: number;
      amplitude: number;
      offset?: number;
      /** Fraction 0..1 (square: time high; triangle: time rising). */
      duty?: number;
      phase?: number;
    }
  | {
      kind: "potentiometer";
      id: string;
      a: string;
      wiper: string;
      b: string;
      ohms: number;
      position?: number;
    }
  | {
      /** Resistor, voltage (at `a` over `b`, behind `rout`) or current (out of `a`) set while running. */
      kind: "variable";
      id: string;
      a: string;
      b: string;
      what: "resistor" | "voltage" | "current";
      value: number;
      rout?: number;
    }
  | {
      /** SCR / TRIAC / DIAC / PUT: anode or MT2 `a`, cathode or MT1 `k`, gate `g` ("" for a DIAC). */
      kind: "thyristor";
      id: string;
      what: "scr" | "triac" | "diac" | "put";
      a: string;
      k: string;
      g?: string;
      model?: Record<string, number>;
    }
  | {
      kind: "relay";
      id: string;
      coil1: string;
      coil2: string;
      com: string;
      nc: string;
      no: string;
      model?: ModelParams;
    }
  /**
   * Digital part from the engine's library (`chipPins` lists its pins), or a
   * microcontroller (`atmega328p`) running `firmware` (Intel HEX text).
   * An empty pin name leaves that pin unconnected. A microcontroller's
   * wired reset and supply pins go in `power`.
   */
  | {
      kind: "logic";
      id: string;
      chip: string;
      pins: string[];
      model?: ModelParams;
      firmware?: string;
      power?: PowerPins;
      /** 5 V tolerant inputs: all, none or per pin (absent: none; they clamp above the supply). */
      tolerant?: boolean | boolean[];
    }
  | { kind: "voltageSource"; id: string; pos: string; neg: string; volts: Source }
  | { kind: "currentSource"; id: string; from: string; to: string; amps: Source };

/**
 * Nets on a microcontroller's reset and supply pins (each absent when not
 * wired). Held in reset while `reset` reads low; with `vdd` (and `vss`,
 * ground when absent) outputs swing between those nets, input thresholds
 * scale with VDD − VSS, and below the chip's minimum supply it is held in
 * reset (brown-out). Reset and enable lows shorter than the chip's minimum
 * reset pulse are ignored.
 */
export interface PowerPins {
  reset?: string;
  vdd?: string;
  vss?: string;
  /** Chip enable (ESP8266 CH_PD / EN): off, held in reset, while low. */
  enable?: string;
  /** The two oscillator pins: a crystal joining them sets the clock. */
  osc?: [string, string];
}

export interface SubcircuitDef {
  name: string;
  ports: string[];
  elements: ElementSpec[];
}

/** What `importSpice` found in SPICE text. */
export interface ImportedLibrary {
  models: {
    name: string;
    kind: "d" | "npn" | "pnp" | "nmos" | "pmos" | "njf" | "pjf";
    params: ModelParams;
  }[];
  subcircuits: SubcircuitDef[];
  elements: ElementSpec[];
  warnings: string[];
}

export interface Netlist {
  elements: ElementSpec[];
}

export interface DcSolution {
  /** Volts per non-ground node name. */
  nodeVoltages: Record<string, number>;
  /** Amperes through each element that owns a branch (pos -> neg through the element). */
  branchCurrents: Record<string, number>;
}

export interface TranParams {
  /** End time (s). */
  tstop: number;
  /** Output interval (s); also caps the step unless maxStep is set. */
  tstep: number;
  maxStep?: number;
  method?: "trapezoidal" | "gear2";
  /** "op" (default): start at the DC operating point; "zero": power on with every node at rest. */
  start?: "op" | "zero";
}

export interface TranResult {
  /** Accepted time points (s), from 0 to tstop. */
  time: number[];
  nodeVoltages: Record<string, number[]>;
  branchCurrents: Record<string, number[]>;
}

/** UI -> worker. Every request carries an id echoed by its response. */
/** Live-run control: `step` advances a paused run by one tick. */
export type LiveAction = "pause" | "resume" | "step" | "stop";

export type EngineRequest = { id: number } & (
  | { type: "init" }
  | { type: "solveDc"; netlist: Netlist }
  | { type: "runTransient"; netlist: Netlist; params: TranParams }
  | { type: "importSpice"; text: string }
  /** Start a live run (replacing any current one); chunks follow as `LiveEvent`s tagged `run`. */
  | { type: "liveStart"; run: number; netlist: Netlist; params: LiveParams; speed: number; watched: Watched }
  | { type: "liveControl"; action: LiveAction }
  | { type: "liveSpeed"; speed: number }
  | { type: "liveWatch"; watched: Watched }
  /** Change an input of the running circuit (a switch flipped, a pot turned). */
  | { type: "liveInput"; element: string; index: number; value: number }
);

/** What the app reads from a live run's rows. */
export interface Watched {
  /** Elements whose currents are recorded (`i:<id>`). */
  probes: string[];
  /**
   * Nets whose waveforms are read. The engine may leave a serial transfer between chips off any
   * other net, which then keeps its voltage meanwhile (much faster: see `Mixed::set_watched`).
   */
  nets: string[];
}

/** Settings of a live (open-ended, real-time) transient run. */
export interface LiveParams {
  tstep: number;
  maxStep?: number;
  method?: "trapezoidal" | "gear2";
  start?: "op" | "zero";
}

/** Worker -> UI, unsolicited, while a live run is going. */
export type LiveEvent =
  ({ type: "liveChunk"; run: number } & Chunk) | { type: "liveError"; run: number; message: string };

/** Worker -> UI. */
export type EngineResponse = { id: number } & (
  | { type: "ready"; version: string }
  | { type: "dcResult"; solution: DcSolution }
  | { type: "tranResult"; result: TranResult }
  | { type: "imported"; library: ImportedLibrary }
  | { type: "liveStarted" }
  | { type: "ok" }
  | { type: "error"; message: string }
);

/** Request body without the id; the client assigns ids. */
export type EngineCall = EngineRequest extends infer R
  ? R extends { id: number }
    ? Omit<R, "id">
    : never
  : never;

/** Decode the JSON envelope returned by the wasm exports. */
export function decodeReply<T>(json: string): { ok: T } | { error: string } {
  try {
    const v = JSON.parse(json) as { ok?: T; error?: string };
    if (v.ok !== undefined) return { ok: v.ok };
    return { error: v.error ?? "engine returned an empty reply" };
  } catch {
    return { error: "engine returned malformed JSON" };
  }
}
