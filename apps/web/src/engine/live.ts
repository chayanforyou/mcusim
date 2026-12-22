/**
 * Settings for a live run, derived from the circuit: the run should show its
 * fastest repeating stimulus at about two periods per real second, with enough
 * points per period to draw it smoothly.
 */
import type { SimSettings } from "@/editor/model";
import { formatSI } from "@/lib/units";
import { parsePattern } from "@/parts/pattern";
import type { LiveParams, Netlist, Waveform } from "./protocol";

/** Time scale used when no source repeats (an RC charging from DC, say). */
const DEFAULT_SCALE = 5e-3;
/** Time scale with a microcontroller: real time (firmware delays are meant for people). */
const MCU_SCALE = 0.5;
/** Chips that run firmware: ATmega328P, STM32, PY32, CH32, ESP8266 / ESP32, PIC, dsPIC, STC8 and STM8. */
const MCU_CHIP = /^(atmega328p|stm32|py32|ch32|esp8266|esp32|pic1[026]f|dspic|stc8|stm8)/i;
/** Real seconds per period of the fastest source. */
const PERIODS_PER_SECOND = 2;
/** Most simulated points per period. */
const POINTS_PER_PERIOD = 200;

/** Speeds offered in the UI (simulated seconds per real second), 1-2-5 steps. */
export const SPEEDS: number[] = [];
for (let e = -6; e <= 1; e++) for (const m of [1, 2, 5]) SPEEDS.push(Number((m * 10 ** e).toPrecision(1)));

/** "As fast as the engine can": the runner then uses its whole budget every tick. */
export const MAX_SPEED = Infinity;

/** How a speed is named in the UI ("Real time" for 1 s/s). */
export function speedLabel(speed: number): string {
  if (!Number.isFinite(speed)) return "Max";
  return speed === 1 ? "Real time" : `${formatSI(speed, "s")}/s`;
}

/** The speed a document asks for (`SimSettings.speed`), if any. */
export const documentSpeed = (sim?: SimSettings): number | undefined =>
  sim?.speed === "max" ? MAX_SPEED : sim?.speed;

/** The characteristic period of a waveform, or null if it does not repeat. */
function period(w: Waveform): number | null {
  switch (w.shape) {
    case "sine":
      return w.freq > 0 ? 1 / w.freq : null;
    case "pulse":
      return w.period && w.period > 0 ? w.period : null;
    case "pwl":
      return w.points.length > 1 ? w.points[w.points.length - 1][0] : null;
  }
}

/** Shortest period among the circuit's sources (or the default scale). */
export function timeScale(netlist: Netlist): number {
  let scale = Infinity;
  if (netlist.elements.some((element) => element.kind === "logic" && MCU_CHIP.test(element.chip)))
    return MCU_SCALE;
  for (const element of netlist.elements) {
    if (element.kind === "logic" && element.chip.toLowerCase() === "clock") {
      const key = Object.keys(element.model ?? {}).find((k) => k.toUpperCase() === "FREQ");
      const freq = key ? element.model![key] : 1e3;
      if (freq > 0) scale = Math.min(scale, 1 / freq);
      continue;
    }
    // A pattern generator repeats once per pass through its words.
    if (element.kind === "logic" && element.chip === "pattern") {
      const words = parsePattern(element.firmware ?? "");
      const rate = element.model?.RATE ?? 1e3;
      if (typeof words !== "string" && rate > 0) scale = Math.min(scale, words.length / rate);
      continue;
    }
    if (element.kind === "functionGenerator") {
      if (element.freq > 0) scale = Math.min(scale, 1 / element.freq);
      continue;
    }
    const src =
      element.kind === "voltageSource"
        ? element.volts
        : element.kind === "currentSource"
          ? element.amps
          : null;
    if (src && typeof src === "object") {
      const p = period(src);
      if (p) scale = Math.min(scale, p);
    }
  }
  return Number.isFinite(scale) ? scale : DEFAULT_SCALE;
}

/** Nearest offered speed to `speed`. */
export function snapSpeed(speed: number): number {
  return SPEEDS.reduce((best, s) =>
    Math.abs(Math.log(s / speed)) < Math.abs(Math.log(best / speed)) ? s : best,
  );
}

/** Automatic live speed: `PERIODS_PER_SECOND` periods of the fastest source per real second. */
export const autoSpeed = (netlist: Netlist) => snapSpeed(PERIODS_PER_SECOND * timeScale(netlist));

/** Automatic scope / logic analyzer window: two periods of the fastest source. */
export const autoWindow = (netlist: Netlist) => 2 * timeScale(netlist);

/** Automatic largest solver step: `POINTS_PER_PERIOD` points over the circuit's time scale. */
export const autoMaxStep = (netlist: Netlist) => timeScale(netlist) / POINTS_PER_PERIOD;

/**
 * Speed and solver settings for a live run of `netlist`. `maxStep` (the user's choice) replaces
 * the automatic step limit; the output interval stays automatic. `start` "zero" powers the circuit
 * on from rest instead of its operating point.
 */
export function liveSettings(
  netlist: Netlist,
  maxStep?: number,
  start?: LiveParams["start"],
): { speed: number; params: LiveParams } {
  const tstep = autoMaxStep(netlist);
  return {
    speed: autoSpeed(netlist),
    params: { tstep, maxStep: maxStep ?? tstep, ...(start === "zero" ? { start } : {}) },
  };
}

/** An input of a running circuit (see `ElementSpec`): which element, which slot, what value. */
export interface LiveInput {
  element: string;
  index: number;
  value: number;
}

/** Function generator waveforms, by their input value (input 0). */
export const WAVES = ["sine", "square", "triangle", "sawtooth"] as const;

/** The live inputs a netlist sets: switch positions, potentiometer wipers, generator settings. */
export function liveInputs(netlist: Netlist): LiveInput[] {
  return netlist.elements.flatMap((element): LiveInput[] => {
    switch (element.kind) {
      case "switch":
        return [{ element: element.id, index: 0, value: element.closed ? 1 : 0 }];
      case "changeover":
        return [{ element: element.id, index: 0, value: element.on ? 1 : 0 }];
      case "potentiometer":
        return [{ element: element.id, index: 0, value: element.position ?? 0.5 }];
      case "variable":
        return [{ element: element.id, index: 0, value: element.value }];
      case "functionGenerator": {
        const values = [
          WAVES.indexOf(element.wave),
          element.freq,
          element.amplitude,
          element.offset ?? 0,
          element.duty ?? 0.5,
          element.phase ?? 0,
        ];
        return values.map((value, index) => ({ element: element.id, index, value }));
      }
      default:
        return [];
    }
  });
}

/** The netlist without its live inputs: what decides whether a run must restart. */
export function withoutInputs(netlist: Netlist): Netlist {
  return {
    elements: netlist.elements.map((element) => {
      switch (element.kind) {
        case "switch":
          return { ...element, closed: undefined };
        case "changeover":
          return { ...element, on: undefined };
        case "potentiometer":
          return { ...element, position: undefined };
        case "variable":
          return { ...element, value: 0 };
        case "functionGenerator":
          return { kind: element.kind, id: element.id, pos: element.pos, neg: element.neg } as typeof element;
        default:
          return element;
      }
    }),
  };
}
