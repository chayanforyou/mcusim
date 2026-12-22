/**
 * Part registry: the single place a new part is declared for the UI.
 * Each definition gives its pins (local grid offsets, before rotation), its
 * editable parameters, and how it maps onto engine netlist elements.
 * Its drawing lives in `symbols.tsx` under the same kind.
 */
import { WAVES } from "@/engine/live";
import type { ElementSpec, ImportedLibrary, ModelParams, PowerPins } from "@/engine/protocol";
import { formatSI, parseSI } from "@/lib/units";
import type { Pt, Rot } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import { firmwareSize, type FirmwareSpace } from "@/lib/firmware";
import {
  adcPins,
  ASWITCH_PINS,
  ATMEGA328P_PACKAGE,
  ATMEGA328P_PINS,
  DSPIC30F2010_PACKAGE,
  DSPIC30F2010_PINS,
  DSPIC30F4013_PACKAGE,
  DSPIC30F4013_PINS,
  ESP12F_PACKAGE,
  ESP32_PORTS,
  ESP32_WROOM_PACKAGE,
  ESP8266_PORTS,
  STM32F103C8_PACKAGE,
  STM32F103C8_PINS,
  PY32F002A_PACKAGE,
  PY32F002A_PINS,
  PY32F002AL15S_PACKAGE,
  PY32F002AL15S_PINS,
  ch32Pins,
  type Ch32Kind,
  boxPins,
  dipPins,
  dipX,
  STC8G1K08A_PACKAGE,
  STC8G1K08A_PINS,
  STM8S003_PACKAGE,
  STM8S003_PINS,
  packagePins,
  CHIPS,
  chipByName,
  dacPins,
  gatePins,
  type ChipPin,
} from "./chips";
import { darlington, opto, ssr, uln } from "./discrete";
import { patternGen } from "./pattern";
import { virtualTerminal } from "./virtualTerminal";
import { max7219 } from "./max7219";
import { supplyPins } from "./supplyPins";
import { tft } from "./tft";
import { rtc } from "./rtc";
import { dcMotor, servo, solenoid, stepper } from "./motors";
import { glcd } from "./glcd";
import { oled } from "./oled";
import { hub75 } from "./hub75";
import { diac, put, scr, triac } from "./thyristors";
import { igbt, tunnel, ujt } from "./special";
import { inAmp, sampleHold, tl431, vco } from "./linear";
import { elementPins } from "./currents";
import {
  PACKAGE_MODELS,
  packageCurrents,
  functionsOf,
  oscPins,
  packageElements,
  packagePower,
  type PackageModel,
} from "./mcuPackage";
import { ir2104, ir2110, pushPull, pushPullPins } from "./gatedrivers";
import { dht, gasSensor, hcsr04, ldr, lm35, ntc, photodiode, pir, soilProbe, solar } from "./sensors";
import { buzzer, ledBar, rgbLed } from "./indicators";
import { fuse } from "./protection";
import { tristate } from "./tristate";
import { PRESETS, type ModelFamily } from "./models";
import type { Slider } from "./slider";

/** A family's preset names, so the palette search finds a part by its type number. */
const presetNames = (f: ModelFamily) => PRESETS[f].map((p) => p.name).join(" ");
import {
  BLACK_PILL,
  CH32V003_EVT,
  NUCLEO_F446,
  BLUE_PILL,
  D1_MINI,
  ESP01,
  ESP32_DEVKIT,
  ESP32_PINS,
  ESP8266_PINS,
  MCU_PIN_NAMES,
  NODEMCU,
  NANO,
  PRO_MINI,
  UNO,
  mcuPin,
  stm32PinNames,
  type Board,
} from "./boards";
import { PIC_DEVICES, type PicDevice } from "./picDevices";
import { LCD_PINS } from "./lcdArt";
import { COUNTER_MODES, POWER_MODES } from "@/lib/meter";

export type PartKind =
  | "resistor"
  | "capacitor"
  | "inductor"
  | "diode"
  | "dcVoltage"
  | "battery"
  | "power"
  | "sineVoltage"
  | "pulseVoltage"
  | "pwlVoltage"
  | "dcCurrent"
  | "ground"
  | "label"
  | "zener"
  | "led"
  | "npn"
  | "pnp"
  | "nmos"
  | "pmos"
  | "njf"
  | "pjf"
  | "opamp"
  | "comparator"
  | "regulator"
  | "timer555"
  | "crystal"
  | "transformer"
  | "vcvs"
  | "vccs"
  | "bVoltage"
  | "bCurrent"
  | "subckt"
  | "pushButton"
  | "switch"
  | "spdt"
  | "potentiometer"
  | "relay"
  | "sevenSeg"
  | "ledMatrix"
  | "gate"
  | "chip"
  | "clock"
  | "adc"
  | "dac"
  | "aswitch"
  | "arduinoUno"
  | "arduinoNano"
  | "arduinoProMini"
  | "bluePill"
  | "blackPill"
  | "nucleoF446"
  | "ch32v003evt"
  | "nodemcu"
  | "esp32devkit"
  | "d1mini"
  | "esp01"
  | "esp01s"
  | "stm32f103c8"
  | "py32f002a"
  | "py32f002al15s"
  | Ch32Kind
  | "esp12f"
  | "esp32wroom"
  | "atmega328p"
  | "dspic30f2010"
  | "stc8g1k08a"
  | "stm8s003f3p6"
  | "dspic30f4013"
  | "picmid"
  | "tlp250"
  | "lcd"
  | "voltmeter"
  | "ammeter"
  | "funcGen"
  | "freqCounter"
  | "darlington"
  | "uln"
  | "opto"
  | "patternGen"
  | "virtualTerminal"
  | "max7219"
  | "tft"
  | "rtc"
  | "dcMotor"
  | "servo"
  | "stepper"
  | "glcd"
  | "oled"
  | "hub75"
  | "scr"
  | "triac"
  | "diac"
  | "put"
  | "igbt"
  | "ujt"
  | "tunnel"
  | "inAmp"
  | "sampleHold"
  | "vco"
  | "ir2104"
  | "ir2110"
  | "lm35"
  | "ntc"
  | "ldr"
  | "hcsr04"
  | "dht"
  | "solar"
  | "wattmeter"
  | "fuse"
  | "buzzer"
  | "rgbLed"
  | "ledBar"
  | "solenoid"
  | "photodiode"
  | "pir"
  | "gasSensor"
  | "soilProbe"
  | "ssr"
  | "tl431"
  | "tristate";

/** What the palette hands the canvas to place. */
export interface Placing {
  kind: PartKind;
  /** Type (gate, chip) to place it with. */
  model?: string;
  /** Quarter turns to place it with (R while placing); 0 when absent. */
  rot?: Rot;
  /** Mirrored (X or Y while placing), as `Part.flip`. */
  flip?: boolean;
}

export interface ParamDef {
  key: string;
  name: string;
  unit: string;
  default: number;
  /** Strictly positive values only. */
  positive?: boolean;
  /** Zero or positive values only. */
  nonNegative?: boolean;
  /** Largest allowed value. */
  max?: number;
  /** Offer these values in a list instead of a text field. */
  choices?: { value: number; label: string }[];
  /** The types (`part.model`) that have this parameter; all when absent. */
  types?: string[];
  /**
   * A parameter added, or whose default changed, at pin-layout `revision`
   * (storage.ts `GEOMETRY`) in a way that changes what older parts did: a
   * part of a file saved before it that lacks the parameter gets `value`
   * (the old behaviour) instead of the default. Several entries, by rising
   * revision: the first whose revision the file predates applies.
   */
  before?: { revision: number; value: number }[];
}

/** A free-text parameter stored in `part.text` (e.g. PWL points). */
export interface TextDef {
  name: string;
  default: string;
  hint: string;
  /** Null if `text` is valid, else what is wrong. */
  validate(text: string): string | null;
}

/** What `toElements` needs besides the part and its nets. */
export interface BuildEnv {
  /** Resolved model parameters, for parts with a model family. */
  model: ModelParams;
  /** The document's imported SPICE library, if any. */
  lib: ImportedLibrary | null;
  /** Indices of pins nothing is connected to (for parts with `openPins`). */
  open: number[];
}

export { dragFraction, POSITION, sliderAt, sliderValue, type Slider } from "./slider";

export interface PartDef {
  kind: PartKind;
  label: string;
  /** Prefix for generated ids (R1, C2, ...). */
  prefix: string;
  /** Pin offsets from the origin, before rotation (per part for subcircuits). */
  pins: Pt[] | ((part: Part) => Pt[]);
  /** Pin names, in pin order (shown in the properties panel and on chip boxes). */
  pinNames?: string[] | ((part: Part) => string[]);
  /** A fixed list of types to pick from (`part.model`), first = default: gate types, chips. */
  types?: { name: string; title: string }[];
  /** Kinds with the same pins that the properties panel can turn the part into (itself included). */
  variants?: { kind: PartKind; title: string }[];
  /** An instrument that only reads and drives through the app: no element in the netlist, no current. */
  offCircuit?: boolean;
  /** Pins may be left unconnected (unused IC pins, display segments, a spare contact). */
  openPins?: boolean;
  /** Drawn as its package, with an older port-only layout kept for old files (`Part.pinout`). */
  portsLayout?: boolean;
  /** Runs a program: `part.text` holds its firmware (Intel HEX), loaded in the properties panel. */
  firmware?: Firmware | ((part: Part) => Firmware);
  /** Operated on the canvas while running: pressed while held, flipped per click, or dragged. */
  interactive?: "button" | "toggle" | "slider";
  /** What a "slider" part's drag changes (default: `position`, 0 to 1); `log` drags on a log scale. */
  slider?: Slider;
  params: ParamDef[];
  /** Free-text parameter, if the part has one. */
  text?: TextDef;
  /** The part takes a model of this family (`part.model`; overrides in `part.params`). */
  family?: ModelFamily;
  /** Short value shown under the symbol (default: the first parameter). */
  summary?(part: Part): string;
  /** Ground ties its pin to the reference net. */
  ground?: boolean;
  /** The part references the circuit to ground itself (a board with GND pins). */
  grounded?: boolean;
  /** Net label: names the net at its pin with `part.text`. */
  netLabel?: boolean;
  /**
   * Engine elements for this part, given the net name at each pin.
   * Throws (with a message for the user) if the part cannot be built.
   */
  toElements(part: Part, nets: string[], env: BuildEnv): ElementSpec[];
  /**
   * Current into each pin, from the engine's terminal currents by device id
   * (default: the device with the part's id, terminals in pin order). Values
   * past the pins are for the symbol (an LED matrix's per-LED currents).
   */
  pinCurrents?(part: Part, devices: Record<string, number[]>): number[] | undefined;
  /**
   * Parts read straight from their engine element (no `pinCurrents`): the
   * pins that carry the current when several pins share one net, first
   * preferred (default: the first of them). See `partCurrents` (flow.ts).
   */
  drivePins?: number[];
  /**
   * Parts built from several engine elements: the one (id suffix) that carries the current into
   * the first pin, which a current probe reads (default: the element with the part's id).
   */
  currentElement?: string;
}

/** Leakage between transformer windings (Ω). */
const ISOLATION_OHMS = 1e9;

/**
 * Q (ωL/R at 50 Hz) of a transformer winding whose resistance is left at 0
 * (auto). With regulation ε and magnetising current m (share of the rated
 * current) and the copper loss split evenly, Q = 2 / (ε·m). Read: a 10 VA
 * EI 48 mains transformer has ε ≈ 0.29 (12 V rated, 15.5 V open circuit;
 * Hahn BV EI 481 1295 datasheet). m is not published there (assumed 0.1–0.3),
 * which gives Q ≈ 23–69; 50 sits inside. Larger transformers regulate
 * better (higher Q). Resistance and inductance both grow with turns², so
 * the secondary's share follows the turns ratio.
 */
const WINDING_Q = 50;
/** Automatic resistance (Ω) of a winding of `henries`. */
const windingOhms = (henries: number) => (2 * Math.PI * 50 * henries) / WINDING_Q;

/** A voltage source's waveforms: one part to the user, each kind with its own settings. */
const VOLTAGE_SOURCES: PartDef["variants"] = [
  { kind: "dcVoltage", title: "DC" },
  { kind: "sineVoltage", title: "Sine (AC)" },
  { kind: "pulseVoltage", title: "Pulse / square" },
  { kind: "pwlVoltage", title: "PWL (points)" },
];

const modelName = (part: Part) => part.model ?? "";

/** Three-terminal transistors: pins [c/d, b/g, e/s], base or gate on the left. */
const TRANSISTOR: Pt[] = [
  [20, -40],
  [-40, 0],
  [20, 40],
];

function bjtPart(kind: "npn" | "pnp", label: string): PartDef {
  return {
    kind,
    label,
    prefix: "Q",
    pins: TRANSISTOR,
    pinNames: ["collector", "base", "emitter"],
    params: [],
    family: kind,
    summary: modelName,
    toElements: (part, [c, b, e], { model }) => [
      { kind: "bjt", id: part.id, c, b, e, pnp: kind === "pnp", model },
    ],
  };
}

function mosfet(kind: "nmos" | "pmos", label: string): PartDef {
  return {
    kind,
    label,
    prefix: "M",
    pins: TRANSISTOR,
    pinNames: ["drain", "gate", "source"],
    params: [],
    family: kind,
    summary: modelName,
    // Discrete parts: the body is tied to the source.
    toElements: (part, [d, g, s], { model }) => [
      { kind: "mosfet", id: part.id, d, g, s, b: s, pmos: kind === "pmos", model },
    ],
    pinCurrents: (part, dev) => {
      const i = dev[part.id];
      return i && [i[0], i[1], i[2] + i[3]];
    },
  };
}

function jfetPart(kind: "njf" | "pjf", label: string): PartDef {
  return {
    kind,
    label,
    prefix: "J",
    pins: TRANSISTOR,
    pinNames: ["drain", "gate", "source"],
    params: [],
    family: kind,
    summary: modelName,
    toElements: (part, [d, g, s], { model }) => [
      { kind: "jfet", id: part.id, d, g, s, pjf: kind === "pjf", model },
    ],
  };
}

function amplifier(kind: "opamp" | "comparator", label: string, prefix: string): PartDef {
  return {
    kind,
    label,
    prefix,
    // Engine order: in+ in- out v+ v-.
    pins: [
      [-40, 20],
      [-40, -20],
      [40, 0],
      [0, -40],
      [0, 40],
    ],
    pinNames: ["in +", "in −", "out", "V+", "V−"],
    // A follower's in − and out share a net: the output carries its current.
    drivePins: [2],
    params: [],
    family: kind,
    summary: modelName,
    toElements: (part, [inp, inn, out, vcc, vee], { model }) => [
      { kind: kind === "opamp" ? "opAmp" : "comparator", id: part.id, inp, inn, out, vcc, vee, model },
    ],
  };
}

function controlled(
  kind: "vcvs" | "vccs",
  label: string,
  prefix: string,
  name: string,
  unit: string,
): PartDef {
  return {
    kind,
    label,
    prefix,
    pins: [
      [40, -40],
      [40, 40],
      [-40, -20],
      [-40, 20],
    ],
    pinNames: ["out +", "out −", "control +", "control −"],
    params: [{ key: "gain", name, unit, default: kind === "vcvs" ? 10 : 1e-3 }],
    toElements: (part, [pos, neg, cpos, cneg]) => [
      { kind, id: part.id, pos, neg, cpos, cneg, gain: part.params.gain },
    ],
    pinCurrents: (part, dev) => {
      const i = dev[part.id];
      return i && [i[0], i[1], 0, 0];
    },
  };
}

function behavioral(kind: "bVoltage" | "bCurrent", label: string): PartDef {
  return {
    kind,
    label,
    prefix: "B",
    pins: [
      [0, -40],
      [0, 40],
    ],
    params: [],
    text: {
      name: kind === "bVoltage" ? "V = (expression)" : "I = (expression, flows top → bottom inside)",
      default: kind === "bVoltage" ? "5*sin(2*pi*50*time)" : "1m*tanh(V(in))",
      hint: "Like 2*V(in) or V(a,b)*I(R1); functions sin, exp, tanh, min, max, if(c,a,b), ...",
      validate: (t) => (t.trim() ? null : "enter an expression"),
    },
    summary: (part) => (part.text ?? "").slice(0, 18),
    toElements: (part, [pos, neg]) => [
      {
        kind: kind === "bVoltage" ? "behavioralVoltage" : "behavioralCurrent",
        id: part.id,
        pos,
        neg,
        expr: part.text ?? "",
      },
    ],
  };
}

/** Subcircuit box pins: first half down the left side, the rest down the right. */
export function subcktPins(n: number): Pt[] {
  const left = Math.ceil(n / 2);
  const side = (count: number, x: number): Pt[] =>
    Array.from({ length: count }, (_, i) => [x, (i - Math.floor((count - 1) / 2)) * 40] as Pt);
  return [...side(left, -60), ...side(n - left, 60)];
}

/** Pin names of `p`, if the part names its pins. */
export const pinNamesOf = (part: Part): string[] | undefined => {
  const names = PARTS[part.kind].pinNames;
  return typeof names === "function" ? names(part) : names;
};

const VCC: ParamDef = { key: "vcc", name: "Supply (VCC)", unit: "V", default: 5, positive: true };
const BITS: ParamDef = {
  key: "bits",
  name: "Resolution",
  unit: "",
  default: 8,
  choices: [4, 6, 8, 10, 12].map((b) => ({ value: b, label: `${b} bits` })),
};
const VREF: ParamDef = { key: "vref", name: "Reference (full scale)", unit: "V", default: 5, positive: true };

/** Digital part: one engine `logic` element, pins in the chip's order. */
function logic(part: Part, chip: string, nets: string[], model: ModelParams): ElementSpec[] {
  return [{ kind: "logic", id: part.id, chip, pins: nets, model: { VCC: part.params.vcc, ...model } }];
}

/**
 * Current into each digital pin: its bridges' (output driver, and on I/O pins
 * the pull-up and the input; switch ends: none).
 */
const bridgeCurrents = (pins: (part: Part) => ChipPin[]) => (part: Part, dev: Record<string, number[]>) =>
  pins(part).map((q) =>
    q.kind === "switch"
      ? 0
      : ["", ":pu", ":in"].reduce((sum, s) => sum + (dev[`${part.id}:${q.name}${s}`]?.[0] ?? 0), 0),
  );

/**
 * Microcontroller drawn as its package (`pkg`, pin 1 first, by `dipPins`), or
 * for old files (`pinout: "ports"`) as the port-only box of `ports`, laid out
 * by `boxPins`. `ports` are the engine's pins, in its order. The package's
 * supply, reset and oscillator pins (`mcuPackage.ts`, per `model`) reach
 * the engine element through `power` and passive circuitry through `extras`.
 */
function mcuBox(
  ports: (part: Part) => ChipPin[],
  pkg: (part: Part) => ChipPin[],
  model: PackageModel,
  osc?: (part: Part) => [number, number],
): Pick<PartDef, "pins" | "pinNames" | "pinCurrents" | "openPins" | "portsLayout"> & {
  extras: (part: Part, nets: string[], open: number[]) => ElementSpec[];
  power: (part: Part, nets: string[], open: number[]) => { power?: PowerPins };
} {
  const packaged = (part: Part) => part.pinout !== "ports";
  const shown = (part: Part) => (packaged(part) ? pkg(part) : ports(part));
  return {
    openPins: true,
    portsLayout: true,
    pins: (part) => (packaged(part) ? dipPins(pkg(part).length, dipX(pkg(part))) : boxPins(ports(part))),
    pinNames: (part) => shown(part).map((q) => q.name),
    pinCurrents: (part, dev) => {
      const engine = ports(part).map((q) => q.name);
      const current = bridgeCurrents(ports)(part, dev);
      const passive = packaged(part) ? packageCurrents(part, pkg(part), dev) : [];
      return shown(part).map((q, k) => (q.nc ? (passive[k] ?? 0) : (current[engine.indexOf(q.name)] ?? 0)));
    },
    extras: (part, nets, open) => (packaged(part) ? packageElements(part, pkg(part), nets, open, model) : []),
    power: (part, nets, open) => {
      const power = packaged(part) ? packagePower(pkg(part), nets, open, osc?.(part)) : undefined;
      return power ? { power } : {};
    },
  };
}

/**
 * Nets of an `mcuBox` part's engine pins (in `ports` order) from the nets on
 * its drawn pins; open pins and pins the engine lacks are "" (not connected).
 * Supply, reset and oscillator pins of a package reach no engine pin.
 */
function portNets(part: Part, ports: ChipPin[], nets: string[], open: number[]): string[] {
  const names = pinNamesOf(part) ?? [];
  return ports.map((q) => {
    const k = names.indexOf(q.name);
    return k < 0 || open.includes(k) ? "" : nets[k];
  });
}

/** Box part for a digital chip: pins from `pins`, laid out by `boxPins`. */
function portBox(pins: (part: Part) => ChipPin[]): Pick<PartDef, "pins" | "pinNames" | "pinCurrents"> {
  return {
    pins: (part) => boxPins(pins(part)),
    pinNames: (part) => pins(part).map((q) => q.name),
    pinCurrents: bridgeCurrents(pins),
  };
}

export const GATE_TYPES = ["nand", "and", "nor", "or", "xor", "xnor", "not", "buf"].map((name) => ({
  name,
  title: name === "buf" ? "Buffer" : name === "not" ? "Inverter (NOT)" : `${name.toUpperCase()} gate`,
}));
const gateType = (part: Part) => part.model ?? "nand";
/** Inputs of a gate part (one for NOT and buffer). */
export const gateInputs = (part: Part) =>
  ["not", "buf"].includes(gateType(part)) ? 1 : Math.min(4, Math.max(2, Math.round(part.params.inputs)));
/** Gate input pin heights by input count. */
const GATE_Y: Record<number, number[]> = { 1: [0], 2: [-20, 20], 3: [-20, 0, 20], 4: [-40, -20, 20, 40] };
/** Chip placed when none is named: the 74HC00. */
const DEFAULT_CHIP = "74HC00";
const chipPins = (part: Part) => chipByName(part.model ?? DEFAULT_CHIP)?.pins ?? [];

/**
 * Program memory of a microcontroller part. `flash` is in bytes of HEX
 * address space below `memEnd` (HEX data above it is configuration or
 * EEPROM); `scale` turns those into device bytes (a dsPIC's 24-bit words
 * take 4 HEX bytes).
 */
export interface Firmware extends FirmwareSpace {
  scale?: number;
}

/** ATmega328P flash (bytes). */
const FLASH_328P = 32 * 1024;
const FW_328P: Firmware = { flash: FLASH_328P };
const MCU_CLOCK: ParamDef = { key: "clock", name: "Clock", unit: "Hz", default: 16e6, positive: true };
/**
 * ATmega328P brown-out detector (BODLEVEL), used when the firmware carries
 * no fuses: VBOT typical 1.8 / 2.7 / 4.3 V (Atmel-42735B Table 32-8). Off:
 * the chip stops below its 1.8 V minimum supply only. Needs VCC wired.
 */
const BOD: ParamDef = {
  key: "bod",
  name: "Brown-out",
  unit: "V",
  default: 0,
  choices: [{ value: 0, label: "Off" }, ...[1.8, 2.7, 4.3].map((v) => ({ value: v, label: `${v} V` }))],
};

/** The part's firmware, checked against `fw`; undefined if none is loaded. */
function firmwareOf(part: Part, fw: Firmware, chip: string): string | undefined {
  const text = part.text?.trim();
  if (!text) return undefined;
  let size;
  try {
    size = firmwareSize(text, fw);
  } catch (e) {
    throw new Error(`firmware: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (size > fw.flash) {
    const s = fw.scale ?? 1;
    throw new Error(`firmware is ${Math.ceil(size * s)} bytes; the ${chip} has ${fw.flash * s}`);
  }
  return text;
}

/** dsPIC30F program memory: `words` 24-bit instructions. */
const dspicFlash = (words: number): Firmware => ({ flash: 4 * words, memEnd: 4 * words, scale: 0.75 });
const FCY: ParamDef = {
  key: "clock",
  name: "Instruction clock (FCY)",
  unit: "Hz",
  default: 24.576e6,
  positive: true,
};
const VDD: ParamDef = { key: "vcc", name: "Supply (VDD)", unit: "V", default: 5, positive: true };

/** A dsPIC30F part: its package, the engine's port pins (`pins`, in its order) on their package pins. */
function dspic(
  kind: "dspic30f2010" | "dspic30f4013",
  label: string,
  pins: ChipPin[],
  pkg: ChipPin[],
  fw: Firmware,
): PartDef {
  const { extras, power, ...shape } = mcuBox(
    () => pins,
    () => pkg,
    PACKAGE_MODELS.dspic,
    () => oscPins(functionsOf(pkg), ["OSC1", "OSC2"]),
  );
  return {
    kind,
    firmware: fw,
    label,
    prefix: "U",
    ...shape,
    params: [FCY, VDD],
    summary: (part) => (part.text?.trim() ? label : `${label} · no program`),
    toElements: (part, nets, { open }) => [
      {
        kind: "logic",
        id: part.id,
        chip: label,
        pins: portNets(part, pins, nets, open),
        model: { VDD: part.params.vcc, FCY: part.params.clock },
        firmware: firmwareOf(part, fw, label),
        ...power(part, nets, open),
      },
      ...extras(part, nets, open),
    ],
  };
}

/** PIC12F/16F placed when none is named. */
export const DEFAULT_PIC = "PIC16F877A";
export const picDevice = (part: Part): PicDevice => {
  const name = part.model ?? DEFAULT_PIC;
  const d = PIC_DEVICES.find((x) => x.name === name);
  if (!d) throw new Error(`unknown PIC "${name}"`);
  return d;
};
/** Functions shown next to a port pin's name, most useful first. */
const PIC_SHOWN =
  /^(AN\d+|CCP\d|P1A|TX|RX|INT|T0CKI|T1CKI|SDA|SCL|SDI|SDO|SCK|MCLR|CIN[+-]|C\dIN[+-]?|Vref\+?)$/;
/**
 * Pins of a PIC box: port pins in the engine's order, named with their main
 * function ("RC2/CCP1"); the first ports down the left, the rest down the right.
 */
export function picPins(d: PicDevice): ChipPin[] {
  const port = (n: string) => n.replace(/\d+$/, "");
  const ports = [...new Set(d.pins.map((q) => port(q.name)))];
  let left = 0;
  const leftPorts = new Set<string>();
  for (const pt of ports) {
    const n = d.pins.filter((q) => port(q.name) === pt).length;
    if (left > 0 && left + n / 2 > d.pins.length / 2) break;
    leftPorts.add(pt);
    left += n;
  }
  // A single port (GPIO): split it.
  const half = ports.length === 1 ? Math.ceil(d.pins.length / 2) : Infinity;
  return d.pins.map((q, k) => {
    const shown = q.fns.find((f) => PIC_SHOWN.test(f));
    const side =
      ports.length === 1 ? (k < half ? "left" : "right") : leftPorts.has(port(q.name)) ? "left" : "right";
    return { name: shown ? `${q.name}/${shown}` : q.name, kind: "io" as const, side };
  });
}
/** A PIC's package pins: port pins by their box name, shown as "RC2 CCP1"; supply, MCLR and oscillator pins by their first function. */
export const picPackage = (d: PicDevice): ChipPin[] =>
  packagePins(d.package, picPins(d), (fns, port) => (port ? port.name.replace("/", " ") : fns[0]));

/** PIC program memory: 14-bit words, two HEX bytes each; configuration and EEPROM sit above 0x4000. */
const picFlash = (d: PicDevice): Firmware => ({ flash: 2 * d.words, memEnd: 0x4000 });
const FOSC: ParamDef = { key: "clock", name: "Oscillator (FOSC)", unit: "Hz", default: 4e6, positive: true };

const {
  extras: picExtras,
  power: picPower,
  ...picShape
} = mcuBox(
  (part) => picPins(picDevice(part)),
  (part) => picPackage(picDevice(part)),
  PACKAGE_MODELS.pic,
  (part) => oscPins(picDevice(part).package, ["OSC1", "OSC2"]),
);

/** A PIC12F/16F part (`part.model` picks the device): port pins only, in the engine's order. */
const picmid: PartDef = {
  kind: "picmid",
  firmware: (part) => picFlash(picDevice(part)),
  label: "PIC12F / 16F",
  prefix: "U",
  ...picShape,
  params: [FOSC, VDD],
  types: [DEFAULT_PIC, ...PIC_DEVICES.map((d) => d.name).filter((n) => n !== DEFAULT_PIC)].map((name) => {
    const d = PIC_DEVICES.find((x) => x.name === name)!;
    return { name, title: `${name} · ${d.package.length} pins, ${d.words / 1024}K words` };
  }),
  summary: (part) =>
    part.text?.trim() ? (part.model ?? DEFAULT_PIC) : `${part.model ?? DEFAULT_PIC} · no program`,
  toElements: (part, nets, { open }) => {
    const d = picDevice(part);
    return [
      {
        kind: "logic",
        id: part.id,
        chip: d.name,
        pins: portNets(part, picPins(d), nets, open),
        model: { VDD: part.params.vcc, FOSC: part.params.clock },
        firmware: firmwareOf(part, picFlash(d), d.name),
        ...picPower(part, nets, open),
      },
      ...picExtras(part, nets, open),
    ];
  },
};

const {
  extras: stc8Extras,
  power: stc8Power,
  ...stc8Shape
} = mcuBox(
  () => STC8G1K08A_PINS,
  () => STC8G1K08A_PACKAGE,
  PACKAGE_MODELS.stc8,
);
/** Program memory (8 KB; the EEPROM is separate). */
const FW_STC8: Firmware = { flash: 8 * 1024 };
const HSE: ParamDef = { key: "clock", name: "Crystal (HSE)", unit: "Hz", default: 8e6, positive: true };
/** The clock the programmer sets (STC-ISP "IRC frequency", the Arduino core's Clock menu). */
const SYSCLK: ParamDef = {
  key: "clock",
  name: "System clock (SYSclk)",
  unit: "Hz",
  default: 11.0592e6,
  positive: true,
};

/** STC8G1K08A: an 8051 with one clock per cycle in 8 pins. */
const stc8g1k08a: PartDef = {
  kind: "stc8g1k08a",
  firmware: FW_STC8,
  label: "STC8G1K08A",
  prefix: "U",
  ...stc8Shape,
  params: [SYSCLK, VCC],
  summary: (part) => (part.text?.trim() ? "STC8G1K08A" : "STC8G1K08A · no program"),
  toElements: (part, nets, { open }) => [
    {
      kind: "logic",
      id: part.id,
      chip: "STC8G1K08A",
      pins: portNets(part, STC8G1K08A_PINS, nets, open),
      model: { VCC: part.params.vcc, FOSC: part.params.clock },
      firmware: firmwareOf(part, FW_STC8, "STC8G1K08A"),
      ...stc8Power(part, nets, open),
    },
    ...stc8Extras(part, nets, open),
  ],
};

const {
  extras: stm8Extras,
  power: stm8Power,
  ...stm8Shape
} = mcuBox(
  () => STM8S003_PINS,
  () => STM8S003_PACKAGE,
  PACKAGE_MODELS.stm8,
  () => oscPins(functionsOf(STM8S003_PACKAGE), ["OSCIN", "OSCOUT"]),
);
/** Program memory from 0x8000 (8 KB); a HEX file may also set the EEPROM and the option bytes below it. */
const FW_STM8: Firmware = { flash: 8 * 1024, memStart: 0x8000 };

/**
 * STM8S003F3P6: runs from its 16 MHz oscillator unless the program chooses
 * the crystal. PB4 and PB5 are true open-drain pins and may go above VDD.
 */
const stm8s003f3p6: PartDef = {
  kind: "stm8s003f3p6",
  firmware: FW_STM8,
  label: "STM8S003F3P6",
  prefix: "U",
  ...stm8Shape,
  params: [{ ...HSE, default: 16e6 }, VCC],
  summary: (part) => (part.text?.trim() ? "STM8S003F3P6" : "STM8S003F3P6 · no program"),
  toElements: (part, nets, { open }) => [
    {
      kind: "logic",
      id: part.id,
      chip: "STM8S003F3P6",
      pins: portNets(part, STM8S003_PINS, nets, open),
      model: { VDD: part.params.vcc, HSE: part.params.clock },
      firmware: firmwareOf(part, FW_STM8, "STM8S003F3P6"),
      tolerant: STM8S003_PINS.map(({ name }) => /^PB[45]$/.test(name)),
      ...stm8Power(part, nets, open),
    },
    ...stm8Extras(part, nets, open),
  ],
};

/** TLP250 pins: LED anode/cathode in, VCC / VO / GND out (DIP-8 pins 2, 3, 8, 6+7, 5; Toshiba TLP250 datasheet 2007-10-01). */
export const TLP250_PINS: ChipPin[] = [
  { name: "A", kind: "in" },
  { name: "K", kind: "in" },
  { name: "VCC", kind: "out" },
  { name: "VO", kind: "out" },
  { name: "GND", kind: "out" },
];

/**
 * TLP250 gate-driver optocoupler, behavioural: an infrared LED (VF ≈ 1.6 V
 * at 10 mA) whose current switches a push-pull output between GND and VCC
 * above 1.2 mA (datasheet IFLH: 5 mA max). An RC of 0.22 µs, referred to
 * GND, gives the 0.15 µs typical propagation delay; 8 Ω output resistance
 * (1.5 A peak at 12 V). The output sources through VCC and sinks through
 * GND; VCC also draws the 11 mA quiescent current (assumed resistive).
 */
const tlp250: PartDef = {
  kind: "tlp250",
  label: "TLP250 gate driver",
  prefix: "U",
  pins: boxPins(TLP250_PINS),
  pinNames: TLP250_PINS.map((q) => q.name),
  params: [],
  summary: () => "TLP250",
  toElements: (part, [a, k, vcc, vo, gnd]) => {
    const n = (s: string) => `${part.id}_${s}`;
    const on = `limit((V(${n("xd")}, ${gnd}) - 0.3) / 0.4, 0, 1)`;
    return [
      {
        kind: "diode",
        id: `${part.id}:LED`,
        anode: a,
        cathode: n("k"),
        model: { IS: 2.3e-17, N: 1.8, RS: 2 },
      },
      { kind: "voltageSource", id: n("IF"), pos: n("k"), neg: k, volts: 0 },
      {
        kind: "behavioralVoltage",
        id: `${part.id}:X`,
        pos: n("x"),
        neg: gnd,
        expr: `0.5 + 0.5 * tanh((I(${n("IF")}) - 1.2m) / 0.2m)`,
      },
      { kind: "resistor", id: `${part.id}:RD`, a: n("x"), b: n("xd"), ohms: 1e3 },
      { kind: "capacitor", id: `${part.id}:CD`, a: n("xd"), b: gnd, farads: 220e-12 },
      ...pushPull(`${part.id}:O`, vo, vcc, gnd, on, 8),
      { kind: "resistor", id: `${part.id}:RQ`, a: vcc, b: gnd, ohms: 1.4e3 },
    ];
  },
  // A 0, K 1, VCC 2, VO 3, GND 4. The LED current leaves through K (via the 0 V sense source).
  pinCurrents: (part, dev) => {
    const i = tlp250Pins(part, dev);
    i[1] = -i[0];
    return i;
  },
};
const tlp250Pins = elementPins(5, [
  ["LED", 0, -1],
  ["X", -1, 4],
  ["CD", -1, 4],
  ...pushPullPins("O", 3, 2, 4),
  ["RQ", 2, 4],
]);

/** LCD module sizes: `part.model`. */
export const LCD_TYPES = [
  { name: "1602", title: "16 × 2 characters", cols: 16, rows: 2 },
  { name: "2004", title: "20 × 4 characters", cols: 20, rows: 4 },
];
export const lcdSize = (p?: Part) => LCD_TYPES.find((t) => t.name === p?.model) ?? LCD_TYPES[0];

/**
 * HD44780 character LCD module: the controller on RS, RW, E, D0–D7, running
 * from VDD and VSS (off when either is open), 1.5 mA supply current between VDD
 * and VSS, contrast input V0 (10 kΩ to VSS) and the backlight LED between A
 * and K. Assumed: a 100 Ω backlight resistor on the module.
 */
const lcd: PartDef = {
  kind: "lcd",
  openPins: true,
  label: "Character LCD (HD44780)",
  prefix: "LCD",
  pins: LCD_PINS.map((_, k) => [20 * k, 0] as Pt),
  pinNames: LCD_PINS,
  params: [{ ...VDD, name: "Logic supply (VDD)" }],
  types: LCD_TYPES.map(({ name, title }) => ({ name, title: `${name} · ${title}` })),
  summary: (part) => `${lcdSize(part).name} LCD`,
  // Only the backlight current is shown (into A, out of K).
  pinCurrents: (part, dev) => {
    const i = dev[`${part.id}:BL`]?.[0] ?? 0;
    return LCD_PINS.map((_, k) => (k === 14 ? i : k === 15 ? -i : 0));
  },
  toElements: (part, nets, { open }) => {
    const n = (k: number) => (open.includes(k) ? "" : nets[k]);
    const { cols, rows } = lcdSize(part);
    const out: ElementSpec[] = [
      {
        kind: "logic",
        id: part.id,
        chip: "HD44780",
        pins: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(n),
        model: { VDD: part.params.vcc, COLS: cols, ROWS: rows },
        power: supplyPins(n(1), n(0)),
      },
    ];
    if (n(0) && n(1))
      out.push({
        kind: "resistor",
        id: `${part.id}:Rsupply`,
        a: n(1),
        b: n(0),
        ohms: part.params.vcc / 1.5e-3,
      });
    if (n(0) && n(2))
      out.push({ kind: "resistor", id: `${part.id}:Rcontrast`, a: n(2), b: n(0), ohms: 10e3 });
    if (n(14) && n(15)) {
      out.push(
        { kind: "resistor", id: `${part.id}:Rbacklight`, a: n(14), b: `${part.id}:bl`, ohms: 100 },
        {
          kind: "diode",
          id: `${part.id}:BL`,
          anode: `${part.id}:bl`,
          cathode: n(15),
          model: { IS: 1.21e-21, N: 2.5, RS: 12, CJO: 20e-12 },
        },
      );
    }
    return out;
  },
};

/** The firmware limits of part `p`'s definition. */
export const firmwareInfo = (def: PartDef, part: Part): Firmware | undefined =>
  typeof def.firmware === "function" ? def.firmware(part) : def.firmware;

/** An ATmega328P with `pins` in the engine's order (`ATMEGA328P_PINS`; "" = not connected). */
function atmega(part: Part, pins: string[], chip = "atmega328p", power?: PowerPins): ElementSpec {
  return {
    kind: "logic",
    id: part.id,
    chip,
    pins,
    model: {
      VCC: part.params.vcc,
      CLOCK: part.params.clock,
      ...(part.params.bod ? { BOD: part.params.bod } : {}),
    },
    firmware: firmwareOf(part, FW_328P, "ATmega328P"),
    ...(power ? { power } : {}),
  };
}

/** ATmega328P package indices of XTAL1 and XTAL2 (PB6, PB7). */
const ATMEGA328P_XTAL = oscPins(functionsOf(ATMEGA328P_PACKAGE), ["XT1", "XT2"]);

const {
  extras: avrExtras,
  power: avrPower,
  ...avrShape
} = mcuBox(
  () => ATMEGA328P_PINS,
  () => ATMEGA328P_PACKAGE,
  PACKAGE_MODELS.avr,
  () => ATMEGA328P_XTAL,
);

/** Uno header pin names, in pin order. */
export const UNO_PINS = UNO.pins.map((q) => q.name);

/** Series resistor and forward voltage of the boards' indicator LEDs (assumed typical values). */
const BOARD_LED = { ohms: 1e3, vf: 1.8 };

/**
 * An on-board indicator LED and its 1 kΩ, from `a` to `b` on a `volts` supply, as one resistor `id`
 * that passes the LED's full current when the pin drives it: a diode on a pin that toggles at MHz
 * (the SPI clock on D13) made the solver take tiny nonlinear steps at every edge, a resistor costs
 * nothing. Its current lights the board's LED. Assumed: it also conducts (dimly) below the LED's
 * forward voltage, which a real LED does not.
 */
const boardLed = (id: string, a: string, b: string, volts: number): ElementSpec => ({
  kind: "resistor",
  id,
  a,
  b,
  ohms: (volts * BOARD_LED.ohms) / Math.max(0.1, volts - BOARD_LED.vf),
});

/**
 * On-board pull-ups of a board's reset and (ESP8266) enable lines (Ω; 0:
 * none), read from the board schematics:
 * - Arduino Uno: RN1D 10 kΩ to +5V (UNO-TH_Rev3e, docs.arduino.cc A000066).
 * - Arduino Nano: RP1D 1 kΩ to +5V (NanoV3.3, docs.arduino.cc A000005).
 * - Arduino Pro Mini: R2 10 kΩ to VCC (SparkFun Pro Mini REV 14).
 * - Blue Pill: R2 10 kΩ to 3.3 V (vcc-gnd.com schematic 2016/1/26, via
 *   stm32-base.org; clones may differ).
 * - NodeMCU: R4 12 kΩ on RST, R3 12 kΩ on EN (NodeMCU DevKit V1.0).
 * - D1 mini: R6 12 kΩ on RST, R7 12 kΩ on CH_EN (WEMOS D1 mini V3.0.0).
 * - Black Pill: R4 10 kΩ marked NC (not fitted), C3 0.1 µF to GND (WeAct
 *   MiniF4x1Cx_V31 schematic), so only the STM32F401's own NRST pull-up:
 *   RPU 30/40/50 kΩ min/typ/max (DS9716 Rev 11, Table 57); 40 kΩ is used.
 *   (The Blue Pill's F103 has one too, in parallel with R2; not modelled.)
 * - Nucleo-F446RE: the STM32F446's own NRST pull-up, 40 kΩ typ (assumed
 *   the only one).
 * - CH32V003 EVT: S1 and C11 0.1 µF (not modelled) but no resistor on NRST
 *   (WCH's schematic CH32V003F4P6-R0-1v1): the chip's own 45 kΩ.
 * - ESP32 DevKit V1 (DOIT, no published schematic): assumed as Espressif's
 *   DevKitC V4, R11 10 kΩ and C9 0.1 µF on EN (esp32_devkitc_v4-sch); the
 *   capacitor is not modelled.
 * The ESP-01 and ESP-01S parts have no RST or CH_PD terminal (see
 * `boards.ts`): always enabled, reset only by the simulator.
 */
const BOARD_PULL_UPS: Partial<Record<PartKind, { reset: number; enable?: number }>> = {
  arduinoUno: { reset: 10e3 },
  arduinoNano: { reset: 1e3 },
  arduinoProMini: { reset: 10e3 },
  bluePill: { reset: 10e3 },
  blackPill: { reset: 40e3 },
  nucleoF446: { reset: 40e3 },
  ch32v003evt: { reset: 45e3 },
  nodemcu: { reset: 12e3, enable: 12e3 },
  d1mini: { reset: 12e3, enable: 12e3 },
};
const boardPullUps = (part: Part) => BOARD_PULL_UPS[part.kind] ?? { reset: 10e3, enable: 10e3 };

/**
 * A board's wired reset header `net`: the chip's reset input (the logic
 * element's `power`), pulled up to `rail` on the board.
 */
const boardReset = (part: Part, net: string, rail: string): ElementSpec => ({
  kind: "resistor",
  id: `${part.id}:RRST`,
  a: rail,
  b: net,
  ohms: boardPullUps(part).reset,
});

/** Current into a board's reset header: its pull-up's and the chip's reset input's. */
const boardResetCurrent = (part: Part, dev: Record<string, number[]>) =>
  (dev[`${part.id}:RRST`]?.[1] ?? 0) + (dev[`${part.id}:RESET`]?.[0] ?? 0);

/**
 * An ATmega328P board: header pins wired to the MCU, the supply rail (5V or
 * VCC pin) driven at the VCC parameter, 3.3 V on a 3V3 pin, the on-board
 * "L" LED on D13, and GND pins tied to the circuit's ground. Pins carrying
 * the same signal (GND, IOREF = 5V, SCL = A5, SDA = A4) are joined. A wired
 * RESET resets the MCU, with the board's 10 kΩ pull-up to the 5V rail. VIN /
 * RAW and DTR are not modelled. `buffered`: the L LED hangs off an
 * op-amp follower (Uno R3, recalled from its schematic), so D13 carries no
 * load; otherwise it is on D13 directly (Nano, Pro Mini).
 */
function arduinoBoard(
  kind: PartKind,
  label: string,
  prefix: string,
  board: Board,
  buffered = false,
): PartDef {
  const signals = board.pins.map((q) => q.signal);
  return {
    kind,
    openPins: true,
    firmware: FW_328P,
    label,
    prefix,
    grounded: true,
    pins: board.pins.map((q) => q.at),
    pinNames: board.pins.map((q) => q.name),
    params: [MCU_CLOCK, { ...VCC, name: "Supply (5V pin)" }],
    summary: (part) => (part.text?.trim() ? "ATmega328P" : "no program"),
    toElements: (part, nets, { open }) => {
      const out: ElementSpec[] = [];
      // First connected pin per signal; the others are tied to it.
      const first = new Map<string, string>();
      const ties: [string, string][] = [];
      signals.forEach((s, k) => {
        if (open.includes(k) || s === "NC" || s === "VIN") return;
        const n = nets[k];
        const f = first.get(s);
        if (f === undefined) first.set(s, n);
        else if (f !== n) ties.push([n, f]);
      });
      // D13 always reaches the on-board LED.
      if (!first.has("D13")) first.set("D13", `${part.id}:D13`);
      const pins = MCU_PIN_NAMES.slice(0, board.chip === "atmega328p" ? 23 : 25).map(() => "");
      for (const [s, n] of first) {
        const k = mcuPin(s);
        if (k !== null && k < pins.length) pins[k] = n;
      }
      const reset = first.get("RESET");
      // The reset pull-up needs the 5V rail even when its pin is open.
      if (reset !== undefined && !first.has("VCC")) first.set("VCC", `${part.id}:5Vn`);
      out.push(atmega(part, pins, board.chip, reset === undefined ? undefined : { reset }));
      if (reset !== undefined) out.push(boardReset(part, reset, first.get("VCC")!));
      const d13 = first.get("D13")!;
      if (buffered) {
        const [pos, id] = [`${part.id}:L`, `${part.id}:LB`];
        out.push({ kind: "vcvs", id, pos, neg: "0", cpos: d13, cneg: "0", gain: 1 });
        out.push(boardLed(`${part.id}:L`, pos, "0", part.params.vcc));
      } else out.push(boardLed(`${part.id}:L`, d13, "0", part.params.vcc));
      const rail = (s: string, id: string, volts: number) => {
        const n = first.get(s);
        if (n !== undefined)
          out.push({ kind: "voltageSource", id: `${part.id}:${id}`, pos: n, neg: "0", volts });
      };
      rail("VCC", "5V", part.params.vcc);
      rail("3V3", "3V3", 3.3);
      // GND pins are the circuit's ground: tie them to it if not drawn so.
      const gnd = first.get("GND");
      const grounds = [gnd, ...ties.filter(([, f]) => f === gnd).map(([n]) => n)].filter(
        (n): n is string => n !== undefined && !isGroundNet(n),
      );
      [...new Set(grounds)].forEach((n, k) =>
        out.push({ kind: "voltageSource", id: `${part.id}:GND${k}`, pos: n, neg: "0", volts: 0 }),
      );
      ties
        .filter(([, f]) => f !== gnd)
        .forEach(([n, f], k) =>
          out.push({ kind: "voltageSource", id: `${part.id}:J${k}`, pos: n, neg: f, volts: 0 }),
        );
      return out;
    },
    pinCurrents: (part, dev) => {
      const seen = new Set<string>();
      const pins = board.pins.map((q) => {
        // A signal's current shows on the first pin listed for it.
        if (seen.has(q.signal)) return 0;
        seen.add(q.signal);
        const k = mcuPin(q.signal);
        if (k !== null) return dev[`${part.id}:${MCU_PIN_NAMES[k]}`]?.[0] ?? 0;
        if (q.signal === "VCC") return -(dev[`${part.id}:5V`]?.[0] ?? 0);
        if (q.signal === "3V3") return -(dev[`${part.id}:3V3`]?.[0] ?? 0);
        if (q.signal === "RESET") return boardResetCurrent(part, dev);
        return 0;
      });
      // Past the pins: the on-board LED's current.
      return [...pins, dev[`${part.id}:L`]?.[0] ?? 0];
    },
  };
}
const isGroundNet = (n: string) => n === "0" || n.toLowerCase() === "gnd";

/**
 * Whether STM32 pin `name` is 5 V tolerant (FT). STM32F103x8: FT are PA8–PA15,
 * PB2–PB4 and PB6–PB15 (DS5319 Rev 20, Table 5, LQFP48 column; OSC_IN/OSC_OUT,
 * remappable to PD0/PD1, are listed without FT). STM32F401: every I/O of the
 * 48-pin package is FT (DS9716 Rev 11, Table 8), except in analog mode,
 * which is not modelled. STM32F446: as well, but for PA4 and PA5 (TTa,
 * DS10693 Rev 11, Table 10). PY32F002A: no pin is 5 V tolerant (VCC itself may be
 * 1.7–5.5 V; input voltage at most VCC + 0.3 V, datasheet Rev 0.2 table 5-1).
 * CH32V003: PC1, PC2, PC5 and PC6 are FT (datasheet V1.8, table 2-1).
 */
export function stm32Tolerant(chip: string, name: string): boolean {
  if (/^CH32/i.test(chip)) return /^PC[1256]$/.test(name);
  if (/^PY32/i.test(chip)) return false;
  if (/^STM32F446/i.test(chip)) return !/^PA[45]$/.test(name);
  if (!/^STM32F103/i.test(chip)) return true;
  const m = /^P([AB])(\d+)$/.exec(name);
  if (!m) return false;
  const k = Number(m[2]);
  return m[1] === "A" ? k >= 8 : k >= 2 && k !== 5;
}

/** STM32 flash: HEX, ELF or BIN at 0x08000000. */
const stm32Flash = (kb: number): Firmware => ({ flash: kb * 1024, memStart: 0x0800_0000, binary: true });
const STM32_VDD: ParamDef = {
  key: "vcc",
  name: "Supply (3.3V pin)",
  unit: "V",
  default: 3.3,
  positive: true,
};

/**
 * The STM32 `logic` element, shared by the boards and the bare chip: `pins`
 * are the nets of the engine's pins (`stm32PinNames` order), 5 V tolerant
 * where the chip's pin is FT (`stm32Tolerant`).
 */
const stm32Logic = (
  part: Part,
  chip: string,
  fw: Firmware,
  pins: string[],
  power?: PowerPins,
): ElementSpec => ({
  kind: "logic",
  id: part.id,
  chip,
  pins,
  model: { VDD: part.params.vcc, HSE: part.params.clock },
  firmware: firmwareOf(part, fw, chip),
  ...(power ? { power } : {}),
  tolerant: stm32PinNames(chip).map((s) => stm32Tolerant(chip, s)),
});
const stm32Summary = (chip: string) => (part: Part) => (part.text?.trim() ? chip : `${chip} · no program`);

/** What an STM32 (or CH32) board has on its pins: LEDs, and pins held High by a resistor (Ω). */
interface OnBoard {
  /** The signals its LEDs hang on. */
  leds: string[];
  /** The LEDs go to ground (lit when High) rather than to 3.3 V. */
  toGround?: boolean;
  pullUps?: Record<string, number>;
  /** Where its programs are linked, if not at 0x08000000. */
  memStart?: number;
}
const PILL_PARTS: OnBoard = { leds: ["PC13"] };
/** CH32V003 EVT: two LEDs with 1 kΩ from VCC to their own header pins, wired to nothing else. */
const EVT_PARTS: OnBoard = { leds: ["LED1", "LED2"], memStart: 0 };
/**
 * Nucleo-64: green LD2 on D13 to ground (UM1724 §7.6), and the pull-up of
 * the USER button B1 on PC13 (§7.7; 4.7 kΩ recalled, not read), which is
 * never pressed here.
 */
const NUCLEO_PARTS: OnBoard = { leds: ["PA5"], toGround: true, pullUps: { PC13: 4.7e3 } };

/**
 * An STM32 board: header pins wired to the MCU, 3.3 V on the 3.3 pins (the
 * VDD parameter), 5 V on the 5V pins (USB power), what the board itself has
 * on its pins (`OnBoard`; LEDs through 1 kΩ, assumed), GND pins on the circuit's ground. Pins
 * carrying the same signal are joined. A wired RESET (NRST) resets the MCU,
 * with the board's pull-up to 3.3 V (`BOARD_PULL_UPS`). VBAT is not modelled.
 */
function stm32Board(
  kind: PartKind,
  label: string,
  prefix: string,
  board: Board,
  hse: number,
  flashKb: number,
  own: OnBoard = PILL_PARTS,
): PartDef {
  const signals = board.pins.map((q) => q.signal);
  const engine = stm32PinNames(board.chip);
  const fw = { ...stm32Flash(flashKb), ...(own.memStart === undefined ? {} : { memStart: own.memStart }) };
  const ledId = (part: Part, k: number) => `${part.id}:L${k || ""}`;
  return {
    kind,
    openPins: true,
    firmware: fw,
    label,
    prefix,
    grounded: true,
    pins: board.pins.map((q) => q.at),
    pinNames: board.pins.map((q) => q.name),
    params: [{ ...HSE, default: hse }, STM32_VDD],
    summary: stm32Summary(board.chip),
    toElements: (part, nets, { open }) => {
      const out: ElementSpec[] = [];
      const first = new Map<string, string>();
      const ties: [string, string][] = [];
      signals.forEach((s, k) => {
        if (open.includes(k) || ["VBAT", "VIN", "NC"].includes(s)) return;
        const n = nets[k];
        const f = first.get(s);
        if (f === undefined) first.set(s, n);
        else if (f !== n) ties.push([n, f]);
      });
      // The board's own parts always reach their pins and the 3.3 V rail.
      for (const s of [...own.leds, ...Object.keys(own.pullUps ?? {})])
        if (!first.has(s)) first.set(s, `${part.id}:${s}`);
      if (!first.has("3V3")) first.set("3V3", `${part.id}:3V3n`);
      const reset = first.get("RESET");
      out.push(
        stm32Logic(
          part,
          board.chip,
          fw,
          engine.map((s) => first.get(s) ?? ""),
          reset === undefined ? undefined : { reset },
        ),
      );
      if (reset !== undefined) out.push(boardReset(part, reset, first.get("3V3")!));
      for (const [s, ohms] of Object.entries(own.pullUps ?? {}))
        out.push({ kind: "resistor", id: `${part.id}:R${s}`, a: first.get("3V3")!, b: first.get(s)!, ohms });
      own.leds.forEach((s, k) => {
        const [from, to] = own.toGround ? [first.get(s)!, "0"] : [first.get("3V3")!, first.get(s)!];
        out.push(boardLed(ledId(part, k), from, to, part.params.vcc));
      });
      out.push({
        kind: "voltageSource",
        id: `${part.id}:3V3`,
        pos: first.get("3V3")!,
        neg: "0",
        volts: part.params.vcc,
      });
      const usb = first.get("5V");
      if (usb !== undefined)
        out.push({ kind: "voltageSource", id: `${part.id}:5V`, pos: usb, neg: "0", volts: 5 });
      const gnd = first.get("GND");
      const grounds = [gnd, ...ties.filter(([, f]) => f === gnd).map(([n]) => n)].filter(
        (n): n is string => n !== undefined && !isGroundNet(n),
      );
      [...new Set(grounds)].forEach((n, k) =>
        out.push({ kind: "voltageSource", id: `${part.id}:GND${k}`, pos: n, neg: "0", volts: 0 }),
      );
      ties
        .filter(([, f]) => f !== gnd)
        .forEach(([n, f], k) =>
          out.push({ kind: "voltageSource", id: `${part.id}:J${k}`, pos: n, neg: f, volts: 0 }),
        );
      return out;
    },
    pinCurrents: (part, dev) => {
      const lit = (k: number) => dev[ledId(part, k)]?.[0] ?? 0;
      const seen = new Set<string>();
      const pins = board.pins.map((q) => {
        if (seen.has(q.signal)) return 0;
        seen.add(q.signal);
        if (engine.includes(q.signal)) return dev[`${part.id}:${q.signal}`]?.[0] ?? 0;
        if (q.signal === "3V3") return -(dev[`${part.id}:3V3`]?.[0] ?? 0);
        if (q.signal === "5V") return -(dev[`${part.id}:5V`]?.[0] ?? 0);
        if (q.signal === "RESET") return boardResetCurrent(part, dev);
        const led = own.leds.indexOf(q.signal);
        return led < 0 ? 0 : -lit(led);
      });
      return [...pins, ...own.leds.map((_, k) => lit(k))];
    },
  };
}

/** ESP8266 / ESP32 boards: 4 MB flash; ELF or .bin (esptool / Arduino) programs. */
const ESP_FLASH: Firmware = { flash: 4 << 20, binary: true, noHex: true, sparse: true };

/** An ESP board's chip: engine pins, pulled-down strapping pins, LED wiring. */
interface EspChip {
  chip: string;
  pins: string[];
  pullDowns: number[];
  /** LEDs from the pin to ground (lit when high) rather than from 3.3 V. */
  ledsToGround: boolean;
}
const ESP8266_CHIP: EspChip = { chip: "ESP8266", pins: ESP8266_PINS, pullDowns: [15], ledsToGround: false };
const ESP32_CHIP: EspChip = { chip: "ESP32", pins: ESP32_PINS, pullDowns: [], ledsToGround: true };

/** The ESP8266 / ESP32 `logic` element, shared by the boards and the modules: `pins` in `c.pins` order. */
const espLogic = (part: Part, c: EspChip, pins: string[], power?: PowerPins): ElementSpec => ({
  kind: "logic",
  id: part.id,
  chip: c.chip,
  pins,
  model: { VDD: part.params.vcc },
  firmware: firmwareOf(part, ESP_FLASH, c.chip),
  ...(power ? { power } : {}),
});
const espSummary = (c: EspChip) => (part: Part) => (part.text?.trim() ? c.chip : `${c.chip} · no program`);

/**
 * An ESP8266 or ESP32 board: header pins wired to the chip's GPIOs, 3.3 V on
 * the 3V3 pins, 5 V on a 5V pin (USB power), the strapping resistors (10 kΩ
 * pull-ups on `pullUps`, the chip's pull-downs; assumed), and blue LEDs on
 * `leds` through 1 kΩ (ESP8266 boards: from 3.3 V, lit when the pin is low;
 * ESP32 DevKit: to ground, lit when high; resistor assumed). An ESP8266
 * board's A0 header reaches the chip's A0 (TOUT, 0–1 V) through the
 * 220 kΩ / 100 kΩ divider of the NodeMCU and D1 mini schematics, so 3.2 V
 * reads full scale. A wired reset (`resetSignal`: RST on ESP8266 boards, EN
 * on the ESP32 DevKit) resets the chip; an ESP8266 board's EN (CH_PD) turns
 * it off while low. Each has the board's pull-up to 3.3 V (`BOARD_PULL_UPS`).
 * VIN and the flash pins are not modelled.
 */
function espBoard(
  kind: PartKind,
  label: string,
  prefix: string,
  board: Board,
  leds: number[],
  pullUps = [0, 2],
  c = ESP8266_CHIP,
): PartDef {
  const signals = board.pins.map((q) => q.signal);
  const resetSignal = c === ESP32_CHIP ? "EN" : "RST";
  const enableSignal = c === ESP32_CHIP ? undefined : "EN";
  const skip = new Set(["VIN", "NC"]);
  const divider = signals.includes("A0") && c.pins.includes("A0");
  // Two terminals of one GPIO (ESP-01: GPIO1 = TX, GPIO3 = RX): the chip pin
  // sits on an internal node and each wired terminal joins it through a 0 V
  // source `T<k>`, so either terminal drives and reads the pin alike, the
  // pin's drive is counted once and each terminal reports its own current.
  const aliased = new Set(signals.filter((s, k) => s.startsWith("GPIO") && signals.indexOf(s) !== k));
  return {
    kind,
    openPins: true,
    firmware: ESP_FLASH,
    label,
    prefix,
    grounded: true,
    pins: board.pins.map((q) => q.at),
    pinNames: board.pins.map((q) => q.name),
    params: [STM32_VDD],
    summary: espSummary(c),
    toElements: (part, nets, { open }) => {
      const out: ElementSpec[] = [];
      const first = new Map<string, string>();
      const ties: [string, string][] = [];
      signals.forEach((s, k) => {
        if (open.includes(k) || skip.has(s) || aliased.has(s)) return;
        const n = nets[k];
        const f = first.get(s);
        if (f === undefined) first.set(s, n);
        else if (f !== n) ties.push([n, f]);
      });
      const net = (s: string) => {
        if (!first.has(s)) first.set(s, `${part.id}:${s}`);
        return first.get(s)!;
      };
      const v33 = net("3V3");
      const gpio = (k: number) => net(`GPIO${k}`);
      signals.forEach((s, k) => {
        if (aliased.has(s) && !open.includes(k))
          out.push({ kind: "voltageSource", id: `${part.id}:T${k}`, pos: nets[k], neg: net(s), volts: 0 });
      });
      // Strapping resistors and LEDs reach their pins even when unwired.
      [...pullUps, ...c.pullDowns, ...leds].forEach(gpio);
      const tout = `${part.id}:TOUT`;
      const reset = first.get(resetSignal);
      const enable = enableSignal === undefined ? undefined : first.get(enableSignal);
      if (divider)
        out.push(
          { kind: "resistor", id: `${part.id}:RA0`, a: net("A0"), b: tout, ohms: 220e3 },
          { kind: "resistor", id: `${part.id}:RA1`, a: tout, b: "0", ohms: 100e3 },
        );
      out.push(
        espLogic(
          part,
          c,
          c.pins.map((s) => (s === "A0" ? (divider ? tout : "") : (first.get(s) ?? ""))),
          reset === undefined && enable === undefined
            ? undefined
            : {
                ...(reset === undefined ? {} : { reset }),
                ...(enable === undefined ? {} : { enable }),
              },
        ),
      );
      if (reset !== undefined) out.push(boardReset(part, reset, v33));
      const ren = boardPullUps(part).enable ?? 0;
      if (enable !== undefined && ren > 0)
        out.push({ kind: "resistor", id: `${part.id}:REN`, a: v33, b: enable, ohms: ren });
      out.push(
        { kind: "voltageSource", id: `${part.id}:3V3`, pos: v33, neg: "0", volts: part.params.vcc },
        ...pullUps.map((k): ElementSpec => ({
          kind: "resistor",
          id: `${part.id}:R${k}`,
          a: v33,
          b: gpio(k),
          ohms: 10e3,
        })),
        ...c.pullDowns.map((k): ElementSpec => ({
          kind: "resistor",
          id: `${part.id}:R${k}`,
          a: gpio(k),
          b: "0",
          ohms: 10e3,
        })),
      );
      leds.forEach((k) => {
        const [a, b] = c.ledsToGround ? [gpio(k), "0"] : [v33, gpio(k)];
        out.push(boardLed(`${part.id}:L${k}`, a, b, part.params.vcc));
      });
      const usb = first.get("5V");
      if (usb !== undefined)
        out.push({ kind: "voltageSource", id: `${part.id}:5V`, pos: usb, neg: "0", volts: 5 });
      const gnd = first.get("GND");
      const grounds = [gnd, ...ties.filter(([, f]) => f === gnd).map(([n]) => n)].filter(
        (n): n is string => n !== undefined && !isGroundNet(n),
      );
      [...new Set(grounds)].forEach((n, k) =>
        out.push({ kind: "voltageSource", id: `${part.id}:GND${k}`, pos: n, neg: "0", volts: 0 }),
      );
      ties
        .filter(([, f]) => f !== gnd)
        .forEach(([n, f], k) =>
          out.push({ kind: "voltageSource", id: `${part.id}:J${k}`, pos: n, neg: f, volts: 0 }),
        );
      return out;
    },
    pinCurrents: (part, dev) => {
      const seen = new Set<string>();
      const pins = board.pins.map((q, k) => {
        if (aliased.has(q.signal)) return dev[`${part.id}:T${k}`]?.[0] ?? 0;
        if (seen.has(q.signal)) return 0;
        seen.add(q.signal);
        if (q.signal.startsWith("GPIO")) return dev[`${part.id}:${q.signal}`]?.[0] ?? 0;
        if (q.signal === "3V3") return -(dev[`${part.id}:3V3`]?.[0] ?? 0);
        if (q.signal === "5V") return -(dev[`${part.id}:5V`]?.[0] ?? 0);
        if (q.signal === "A0") return dev[`${part.id}:RA0`]?.[0] ?? 0;
        if (q.signal === resetSignal) return boardResetCurrent(part, dev);
        if (q.signal === enableSignal)
          return (dev[`${part.id}:REN`]?.[1] ?? 0) + (dev[`${part.id}:ENABLE`]?.[0] ?? 0);
        return 0;
      });
      return [...pins, ...leds.map((k) => dev[`${part.id}:L${k}`]?.[0] ?? 0)];
    },
  };
}

/**
 * A bare STM32 chip drawn as its package (`STM32F103C8_PACKAGE`), on the
 * STM32 boards' engine element (`stm32Logic`): same program files, HSE and
 * VDD settings. Supply, NRST and OSC_IN / OSC_OUT act as on the ATmega and
 * PIC packages (`mcuPackage.ts`; a crystal across OSC_IN / OSC_OUT sets the
 * HSE). VBAT, VDDA / VSSA and BOOT0 are not modelled (10 MΩ leakage when
 * wired); it always boots from flash. The PY32F002A uses it too, with its
 * own `model` (its PF0 / PF1 oscillator pins are port pins here).
 */
function stm32Chip(
  kind: PartKind,
  chip: string,
  ports: ChipPin[],
  pkg: ChipPin[],
  hse: number,
  flashKb: number,
  model: PackageModel = PACKAGE_MODELS.stm32,
  /** Where its programs are linked. */
  memStart = 0x0800_0000,
): PartDef {
  const fw = { ...stm32Flash(flashKb), memStart };
  const { extras, power, ...shape } = mcuBox(
    () => ports,
    () => pkg,
    model,
    () => oscPins(functionsOf(pkg), ["OSC_IN", "OSC_OUT"]),
  );
  return {
    kind,
    firmware: fw,
    label: chip,
    prefix: "U",
    ...shape,
    params: [{ ...HSE, default: hse }, STM32_VDD],
    summary: stm32Summary(chip),
    toElements: (part, nets, { open }) => [
      stm32Logic(part, chip, fw, portNets(part, ports, nets, open), power(part, nets, open).power),
      ...extras(part, nets, open),
    ],
  };
}

/** A CH32V003: its programs start at address 0, and it runs at 24 MHz × 2 without a crystal. */
function ch32Chip(kind: Ch32Kind): PartDef {
  const { ports, pkg } = ch32Pins(kind);
  return stm32Chip(kind, kind.toUpperCase(), ports, pkg, 24e6, 16, PACKAGE_MODELS.ch32, 0);
}

/**
 * An ESP8266 or ESP32 module drawn by its pads (`pkg`), on the ESP boards'
 * engine element (`espLogic`): same program files and VDD setting; flash and
 * crystal are inside. Its ADC pad is the chip's A0 directly (0–1 V, no
 * divider). Supply, reset (RST; ESP32: EN) and enable (ESP8266: CH_PD) pins
 * act as on the ATmega and PIC packages (`mcuPackage.ts`), with no pull-ups:
 * wire them as the module's datasheet asks. No strapping resistors or LED
 * (assumed: the ESP-12F's blue LED on GPIO2 is not modelled); the flash pads
 * are not modelled (10 MΩ leakage when wired).
 */
function espModule(kind: PartKind, label: string, c: EspChip, ports: ChipPin[], pkg: ChipPin[]): PartDef {
  const { extras, power, ...shape } = mcuBox(
    () => ports,
    () => pkg,
    c === ESP32_CHIP ? PACKAGE_MODELS.esp32 : PACKAGE_MODELS.esp8266,
  );
  return {
    kind,
    firmware: ESP_FLASH,
    label,
    prefix: "U",
    ...shape,
    params: [STM32_VDD],
    summary: espSummary(c),
    toElements: (part, nets, { open }) => [
      espLogic(part, c, portNets(part, ports, nets, open), power(part, nets, open).power),
      ...extras(part, nets, open),
    ],
  };
}

/** Segment pins of a 7-segment display, in order. */
export const SEGMENTS = ["a", "b", "c", "d", "e", "f", "g", "dp"];
/** LED matrix size (rows = anodes, columns = cathodes). */
export const MATRIX = 8;

/** Model parameter overrides of `p`: its params other than the part's own. */
export const modelOverrides = (part: Part): Record<string, number> => {
  const own = new Set(PARTS[part.kind].params.map((param) => param.key));
  return Object.fromEntries(Object.entries(part.params).filter(([k]) => !own.has(k)));
};

/** The part's own parameters (dropping model overrides). */
export const ownParams = (part: Part): Record<string, number> => {
  const own = new Set(PARTS[part.kind].params.map((param) => param.key));
  return Object.fromEntries(Object.entries(part.params).filter(([k]) => own.has(k)));
};

/** Pin offsets of `p` before rotation. */
export const pinOffsets = (part: Part): Pt[] => {
  const pins = PARTS[part.kind].pins;
  return typeof pins === "function" ? pins(part) : pins;
};

/** Two-terminal parts are 80 units long: pins 2 grid steps either side of the origin. */
const HORIZONTAL_PINS: Pt[] = [
  [-40, 0],
  [40, 0],
];
/** Sources stand upright with the + / from pin on top. */
const VERTICAL_PINS: Pt[] = [
  [0, -40],
  [0, 40],
];

/** Meter settings shared by the voltmeter and ammeter. */
const METER_PARAMS: ParamDef[] = [
  {
    key: "ac",
    name: "Mode",
    unit: "",
    default: 0,
    choices: [
      { value: 0, label: "DC (average)" },
      { value: 1, label: "AC (true RMS)" },
    ],
  },
  { key: "window", name: "Averaging time", unit: "s", default: 20e-3, positive: true },
];
/** The face shows the mode; nothing below the part. */
const meterSummary = () => "";

export const PARTS: Record<PartKind, PartDef> = {
  freqCounter: {
    kind: "freqCounter",
    label: "Frequency counter",
    prefix: "FC",
    pins: [[-60, 0]],
    pinNames: ["in"],
    params: [
      {
        key: "mode",
        name: "Mode",
        unit: "",
        default: 0,
        choices: COUNTER_MODES.map((m, k) => ({ value: k, label: m.label })),
      },
      { key: "gate", name: "Gate time", unit: "s", default: 10e-3, positive: true },
      { key: "threshold", name: "Trigger level", unit: "V", default: 2.5 },
      { key: "hysteresis", name: "Hysteresis", unit: "V", default: 0.2, nonNegative: true },
    ],
    summary: () => "",
    // 10 MΩ input to ground, like a counter's BNC input.
    toElements: (part, [a]) => [{ kind: "resistor", id: part.id, a, b: "0", ohms: 10e6 }],
  },
  voltmeter: {
    kind: "voltmeter",
    label: "Voltmeter",
    prefix: "VM",
    pins: HORIZONTAL_PINS,
    pinNames: ["+", "−"],
    params: METER_PARAMS,
    summary: meterSummary,
    // A DMM's 10 MΩ input.
    toElements: (part, [a, b]) => [{ kind: "resistor", id: part.id, a, b, ohms: 10e6 }],
  },
  wattmeter: {
    kind: "wattmeter",
    label: "Wattmeter",
    prefix: "WM",
    // Current coil left to right, voltage coil top to bottom.
    pins: [
      [-60, 0],
      [60, 0],
      [0, -60],
      [0, 60],
    ],
    pinNames: ["I+", "I−", "V+", "V−"],
    params: [
      {
        key: "mode",
        name: "Shows",
        unit: "",
        default: 0,
        choices: POWER_MODES.map((m, k) => ({
          value: k,
          label: `${m.label}${m.unit ? ` (${m.unit})` : ""}`,
        })),
      },
      { key: "window", name: "Averaging time", unit: "s", default: 20e-3, positive: true },
    ],
    summary: meterSummary,
    // An ideal current coil (0 V source, reading the current in at I+) and a
    // 10 MΩ voltage coil.
    toElements: (part, [ip, im, vp, vm]) => [
      { kind: "voltageSource", id: part.id, pos: ip, neg: im, volts: 0 },
      { kind: "resistor", id: `${part.id}:RV`, a: vp, b: vm, ohms: 10e6 },
    ],
    pinCurrents: (part, dev) => {
      const i = dev[part.id]?.[0] ?? 0;
      const iv = dev[`${part.id}:RV`]?.[0] ?? 0;
      return [i, -i, iv, -iv];
    },
  },
  ammeter: {
    kind: "ammeter",
    label: "Ammeter",
    prefix: "AM",
    pins: HORIZONTAL_PINS,
    pinNames: ["+", "−"],
    params: METER_PARAMS,
    summary: meterSummary,
    // Ideal: a 0 V source; it reads the current flowing in at + and out at −.
    toElements: (part, [a, b]) => [{ kind: "voltageSource", id: part.id, pos: a, neg: b, volts: 0 }],
  },
  resistor: {
    kind: "resistor",
    label: "Resistor",
    prefix: "R",
    pins: HORIZONTAL_PINS,
    params: [{ key: "ohms", name: "Resistance", unit: "Ω", default: 1e3, positive: true }],
    toElements: (part, [a, b]) => [{ kind: "resistor", id: part.id, a, b, ohms: part.params.ohms }],
  },
  capacitor: {
    kind: "capacitor",
    label: "Capacitor",
    prefix: "C",
    pins: HORIZONTAL_PINS,
    params: [{ key: "farads", name: "Capacitance", unit: "F", default: 1e-6, positive: true }],
    toElements: (part, [a, b]) => [{ kind: "capacitor", id: part.id, a, b, farads: part.params.farads }],
  },
  inductor: {
    kind: "inductor",
    label: "Inductor",
    prefix: "L",
    pins: HORIZONTAL_PINS,
    params: [{ key: "henries", name: "Inductance", unit: "H", default: 1e-3, positive: true }],
    toElements: (part, [a, b]) => [{ kind: "inductor", id: part.id, a, b, henries: part.params.henries }],
  },
  diode: {
    kind: "diode",
    label: "Diode",
    prefix: "D",
    pins: HORIZONTAL_PINS,
    pinNames: ["anode", "cathode"],
    params: [],
    family: "diode",
    summary: modelName,
    toElements: (part, [anode, cathode], { model }) => [
      { kind: "diode", id: part.id, anode, cathode, model },
    ],
  },
  zener: {
    kind: "zener",
    label: "Zener diode",
    prefix: "D",
    pins: HORIZONTAL_PINS,
    pinNames: ["anode", "cathode"],
    params: [],
    family: "zener",
    summary: modelName,
    toElements: (part, [anode, cathode], { model }) => [
      { kind: "diode", id: part.id, anode, cathode, model },
    ],
  },
  led: {
    kind: "led",
    label: "LED",
    prefix: "LED",
    pins: HORIZONTAL_PINS,
    pinNames: ["anode", "cathode"],
    params: [],
    family: "led",
    summary: modelName,
    toElements: (part, [anode, cathode], { model }) => [
      { kind: "diode", id: part.id, anode, cathode, model },
    ],
  },
  npn: bjtPart("npn", "NPN transistor"),
  pnp: bjtPart("pnp", "PNP transistor"),
  nmos: mosfet("nmos", "N-channel MOSFET"),
  pmos: mosfet("pmos", "P-channel MOSFET"),
  njf: jfetPart("njf", "N-channel JFET"),
  pjf: jfetPart("pjf", "P-channel JFET"),
  opamp: amplifier("opamp", "Op-amp", "U"),
  comparator: amplifier("comparator", "Comparator", "U"),
  regulator: {
    kind: "regulator",
    label: "Voltage regulator",
    prefix: "U",
    pins: [
      [-40, 0],
      [40, 0],
      [0, 40],
    ],
    pinNames: ["in", "out", "gnd"],
    params: [],
    family: "regulator",
    summary: modelName,
    toElements: (part, [input, out, gnd], { model }) => [
      { kind: "regulator", id: part.id, input, out, gnd, model },
    ],
  },
  timer555: {
    kind: "timer555",
    label: "555 timer",
    prefix: "U",
    // Engine order: gnd trig out reset ctrl thr dis vcc (pins 1-8).
    pins: [
      [0, 80],
      [-60, 20],
      [60, -20],
      [-60, -40],
      [60, 20],
      [-60, 0],
      [-60, -20],
      [0, -80],
    ],
    // NE555 DIP-8 order, pin 1 first (TI SLFS022K).
    pinNames: ["gnd", "trig", "out", "reset", "ctrl", "thr", "dis", "vcc"],
    params: [],
    family: "timer555",
    summary: modelName,
    toElements: (part, [gnd, trig, out, reset, ctrl, thr, dis, vcc], { model }) => [
      { kind: "timer555", id: part.id, gnd, trig, out, reset, ctrl, thr, dis, vcc, model },
    ],
  },
  crystal: {
    kind: "crystal",
    label: "Crystal",
    prefix: "Y",
    pins: HORIZONTAL_PINS,
    params: [],
    family: "crystal",
    summary: modelName,
    toElements: (part, [a, b], { model }) => [
      { kind: "crystal", id: part.id, a, b, rm: model.RM, lm: model.LM, cm: model.CM, c0: model.C0 },
    ],
  },
  transformer: {
    kind: "transformer",
    label: "Transformer",
    prefix: "T",
    pins: [
      [-40, -40],
      [-40, 40],
      [40, -40],
      [40, 40],
    ],
    pinNames: ["primary +", "primary −", "secondary +", "secondary −"],
    params: [
      { key: "lp", name: "Primary inductance", unit: "H", default: 10e-3, positive: true },
      { key: "ratio", name: "Turns ratio (sec / pri)", unit: "", default: 1, positive: true },
      { key: "k", name: "Coupling (0–1]", unit: "", default: 0.999, positive: true },
      { key: "rw", name: "Primary winding resistance (0 = auto)", unit: "Ω", default: 0, nonNegative: true },
      {
        key: "rs",
        name: "Secondary winding resistance (0 = auto)",
        unit: "Ω",
        default: 0,
        nonNegative: true,
      },
    ],
    summary: (part) => `1:${formatSI(part.params.ratio)}`,
    toElements: (part, [p1, p2, s1, s2]) => {
      if (part.params.k > 1) throw new Error("coupling must be at most 1");
      // Winding resistance in series with each winding (0: from its inductance,
      // see `WINDING_Q`); it also lets a voltage source drive the primary
      // directly (an ideal inductor is a DC short).
      const [pm, sm] = [`${part.id}.p`, `${part.id}.s`];
      const [lp, ls] = [part.params.lp, part.params.lp * part.params.ratio ** 2];
      return [
        { kind: "resistor", id: `${part.id}.RP`, a: p1, b: pm, ohms: part.params.rw || windingOhms(lp) },
        { kind: "inductor", id: `${part.id}.P`, a: pm, b: p2, henries: lp },
        {
          kind: "resistor",
          id: `${part.id}.RS`,
          a: s1,
          b: sm,
          ohms: (part.params.rs ?? 0) || windingOhms(ls),
        },
        { kind: "inductor", id: `${part.id}.S`, a: sm, b: s2, henries: ls },
        {
          kind: "mutualInductance",
          id: `${part.id}.K`,
          l1: `${part.id}.P`,
          l2: `${part.id}.S`,
          k: part.params.k,
        },
        // Isolation leakage between the windings (a floating secondary would solve without it too).
        { kind: "resistor", id: `${part.id}.ISO`, a: p2, b: s2, ohms: ISOLATION_OHMS },
      ];
    },
    pinCurrents: (part, dev) => {
      const [pri, sec] = [dev[`${part.id}.P`], dev[`${part.id}.S`]];
      return pri && sec ? [...pri, ...sec] : undefined;
    },
  },
  vcvs: controlled("vcvs", "Voltage-controlled voltage source", "E", "Gain", "V/V"),
  vccs: controlled("vccs", "Voltage-controlled current source", "G", "Transconductance", "A/V"),
  bVoltage: behavioral("bVoltage", "Behavioral voltage source"),
  bCurrent: behavioral("bCurrent", "Behavioral current source"),
  subckt: {
    kind: "subckt",
    label: "Subcircuit",
    prefix: "X",
    pins: (part) => subcktPins(part.ports?.length ?? 0),
    params: [],
    summary: (part) => part.model ?? "(none)",
    toElements: (part, nets, { lib }) => {
      const def = lib?.subcircuits.find((d) => d.name === part.model);
      if (!def) throw new Error(`subcircuit "${part.model ?? ""}" is not in the SPICE library`);
      if (def.ports.length !== nets.length) {
        throw new Error(`subcircuit "${def.name}" now has ${def.ports.length} pins; pick it again`);
      }
      return [{ kind: "subcircuit", id: part.id, pins: nets, def }];
    },
    pinCurrents: () => undefined,
  },

  pushButton: {
    kind: "pushButton",
    label: "Push button",
    prefix: "SW",
    pins: HORIZONTAL_PINS,
    params: [],
    interactive: "button",
    summary: () => "push",
    // `pressed` is set only while held on the canvas (never saved).
    toElements: (part, [a, b]) => [
      { kind: "switch", id: part.id, a, b, closed: (part.params.pressed ?? 0) >= 0.5 },
    ],
  },
  switch: {
    kind: "switch",
    label: "Switch",
    prefix: "SW",
    pins: HORIZONTAL_PINS,
    params: [
      {
        key: "closed",
        name: "State",
        unit: "",
        default: 0,
        choices: [
          { value: 0, label: "Open" },
          { value: 1, label: "Closed" },
        ],
      },
    ],
    interactive: "toggle",
    summary: (part) => (part.params.closed >= 0.5 ? "closed" : "open"),
    toElements: (part, [a, b]) => [{ kind: "switch", id: part.id, a, b, closed: part.params.closed >= 0.5 }],
  },
  spdt: {
    kind: "spdt",
    openPins: true,
    label: "Changeover switch (SPDT)",
    prefix: "SW",
    // Engine order: common, NC, NO.
    pins: [
      [-40, 0],
      [40, 20],
      [40, -20],
    ],
    pinNames: ["common", "NC", "NO"],
    params: [
      {
        key: "on",
        name: "Position",
        unit: "",
        default: 0,
        choices: [
          { value: 0, label: "Common → NC" },
          { value: 1, label: "Common → NO" },
        ],
      },
    ],
    interactive: "toggle",
    summary: (part) => (part.params.on >= 0.5 ? "→ NO" : "→ NC"),
    toElements: (part, [com, nc, no]) => [
      { kind: "changeover", id: part.id, com, nc, no, on: part.params.on >= 0.5 },
    ],
  },
  potentiometer: {
    kind: "potentiometer",
    openPins: true,
    label: "Potentiometer",
    prefix: "RV",
    // Engine order: end 1, wiper, end 2.
    pins: [
      [-40, 0],
      [0, -40],
      [40, 0],
    ],
    pinNames: ["end 1", "wiper", "end 2"],
    params: [
      { key: "ohms", name: "Resistance", unit: "Ω", default: 10e3, positive: true },
      {
        key: "position",
        name: "Wiper (0 = end 1 … 1 = end 2)",
        unit: "",
        default: 0.5,
        nonNegative: true,
        max: 1,
      },
    ],
    interactive: "slider",
    summary: (part) => `${formatSI(part.params.ohms, "Ω")} ${Math.round(part.params.position * 100)}%`,
    toElements: (part, [a, wiper, b]) => [
      {
        kind: "potentiometer",
        id: part.id,
        a,
        wiper,
        b,
        ohms: part.params.ohms,
        position: part.params.position,
      },
    ],
  },
  relay: {
    kind: "relay",
    openPins: true,
    label: "Relay",
    prefix: "K",
    // Engine order: coil, coil, common, NC, NO.
    pins: [
      [-20, -40],
      [20, -40],
      [0, 40],
      [-20, 40],
      [20, 40],
    ],
    pinNames: ["coil 1", "coil 2", "common", "NC", "NO"],
    params: [
      { key: "rcoil", name: "Coil resistance", unit: "Ω", default: 70, positive: true },
      { key: "ion", name: "Pull-in current", unit: "A", default: 53e-3, positive: true },
      { key: "ioff", name: "Drop-out current", unit: "A", default: 7e-3, nonNegative: true },
    ],
    summary: (part) => `${formatSI(part.params.rcoil, "Ω")} coil`,
    toElements: (part, [coil1, coil2, com, nc, no]) => {
      if (part.params.ioff >= part.params.ion)
        throw new Error("drop-out current must be below the pull-in current");
      return [
        {
          kind: "relay",
          id: part.id,
          coil1,
          coil2,
          com,
          nc,
          no,
          model: { RCOIL: part.params.rcoil, ION: part.params.ion, IOFF: part.params.ioff },
        },
      ];
    },
  },
  sevenSeg: {
    kind: "sevenSeg",
    openPins: true,
    label: "7-segment display",
    prefix: "DS",
    pins: [...SEGMENTS.map((_, k): Pt => [-60, -80 + 20 * k]), [0, 100]],
    pinNames: [...SEGMENTS, "common"],
    params: [
      {
        key: "anode",
        name: "Type",
        unit: "",
        default: 0,
        choices: [
          { value: 0, label: "Common cathode" },
          { value: 1, label: "Common anode" },
        ],
      },
    ],
    family: "led",
    summary: (part) => (part.params.anode >= 0.5 ? "CA" : "CC"),
    toElements: (part, nets, { model }) => {
      const com = nets[SEGMENTS.length];
      const ca = part.params.anode >= 0.5;
      return SEGMENTS.map((s, k) => ({
        kind: "diode" as const,
        id: `${part.id}.${s}`,
        anode: ca ? com : nets[k],
        cathode: ca ? nets[k] : com,
        model,
      }));
    },
    pinCurrents: (part, dev) => {
      const ca = part.params.anode >= 0.5;
      const segs = SEGMENTS.map((s) => dev[`${part.id}.${s}`]?.[ca ? 1 : 0] ?? 0);
      return [...segs, -segs.reduce((a, b) => a + b, 0)];
    },
  },
  ledMatrix: {
    kind: "ledMatrix",
    openPins: true,
    label: "LED matrix 8×8",
    prefix: "DS",
    pins: [
      ...Array.from({ length: MATRIX }, (_, r): Pt => [-100, -80 + 20 * r]),
      ...Array.from({ length: MATRIX }, (_, c): Pt => [-60 + 20 * c, 100]),
    ],
    pinNames: [
      ...Array.from({ length: MATRIX }, (_, r) => `row ${r + 1} (anodes)`),
      ...Array.from({ length: MATRIX }, (_, c) => `col ${c + 1} (cathodes)`),
    ],
    params: [],
    family: "led",
    summary: () => "rows +",
    toElements: (part, nets, { model }) =>
      Array.from({ length: MATRIX * MATRIX }, (_, k) => {
        const [r, c] = [Math.floor(k / MATRIX), k % MATRIX];
        return {
          kind: "diode" as const,
          id: `${part.id}.r${r + 1}c${c + 1}`,
          anode: nets[r],
          cathode: nets[MATRIX + c],
          model,
        };
      }),
    pinCurrents: (part, dev) => {
      const led = (r: number, c: number) => dev[`${part.id}.r${r + 1}c${c + 1}`] ?? [0, 0];
      const idx = Array.from({ length: MATRIX }, (_, k) => k);
      const rows = idx.map((r) => idx.reduce((sum, c) => sum + led(r, c)[0], 0));
      const cols = idx.map((c) => idx.reduce((sum, r) => sum + led(r, c)[1], 0));
      const each = idx.flatMap((r) => idx.map((c) => led(r, c)[0]));
      return [...rows, ...cols, ...each];
    },
  },
  gate: {
    kind: "gate",
    openPins: true,
    label: "Logic gate",
    prefix: "U",
    pins: (part) => [...GATE_Y[gateInputs(part)].map((y): Pt => [-40, y]), [40, 0]],
    pinNames: (part) => gatePins(gateInputs(part)).map((q) => q.name),
    params: [
      {
        key: "inputs",
        name: "Inputs",
        unit: "",
        default: 2,
        choices: [2, 3, 4].map((n) => ({ value: n, label: `${n}` })),
      },
      VCC,
    ],
    types: GATE_TYPES,
    summary: (part) => gateType(part).toUpperCase(),
    toElements: (part, nets) =>
      logic(part, gateType(part), nets, gateInputs(part) > 1 ? { INPUTS: gateInputs(part) } : {}),
    pinCurrents: bridgeCurrents((part) => gatePins(gateInputs(part))),
  },
  chip: {
    kind: "chip",
    openPins: true,
    label: "Logic IC",
    prefix: "U",
    ...portBox(chipPins),
    params: [VCC],
    types: [chipByName(DEFAULT_CHIP)!, ...CHIPS.filter((c) => c.name !== DEFAULT_CHIP)].map((c) => ({
      name: c.name,
      title: `${c.name} · ${c.title}`,
    })),
    summary: (part) => part.model ?? DEFAULT_CHIP,
    toElements: (part, nets) => {
      const chip = chipByName(part.model ?? DEFAULT_CHIP);
      if (!chip) throw new Error(`unknown chip "${part.model}"`);
      return logic(part, chip.name, nets, {});
    },
  },
  clock: {
    kind: "clock",
    openPins: true,
    label: "Clock",
    prefix: "CLK",
    pins: [[40, 0]],
    pinNames: ["out"],
    params: [
      { key: "freq", name: "Frequency", unit: "Hz", default: 1e3, positive: true },
      { key: "duty", name: "Duty cycle (0–1)", unit: "", default: 0.5, positive: true, max: 0.99 },
      VCC,
    ],
    summary: (part) => formatSI(part.params.freq, "Hz"),
    toElements: (part, nets) =>
      logic(part, "clock", nets, { FREQ: part.params.freq, DUTY: part.params.duty }),
    pinCurrents: (part, dev) => [dev[`${part.id}:CLK`]?.[0] ?? 0],
  },
  adc: {
    kind: "adc",
    openPins: true,
    label: "ADC",
    prefix: "U",
    ...portBox((part) => adcPins(part.params.bits)),
    params: [BITS, VREF, VCC],
    summary: (part) => `${part.params.bits}-bit ADC`,
    toElements: (part, nets) => logic(part, "adc", nets, { BITS: part.params.bits, VREF: part.params.vref }),
  },
  dac: {
    kind: "dac",
    openPins: true,
    label: "DAC",
    prefix: "U",
    ...portBox((part) => dacPins(part.params.bits)),
    params: [BITS, VREF, VCC],
    summary: (part) => `${part.params.bits}-bit DAC`,
    toElements: (part, nets) => logic(part, "dac", nets, { BITS: part.params.bits, VREF: part.params.vref }),
  },
  arduinoUno: arduinoBoard("arduinoUno", "Arduino Uno", "UNO", UNO, true),
  arduinoNano: arduinoBoard("arduinoNano", "Arduino Nano", "NANO", NANO),
  arduinoProMini: arduinoBoard("arduinoProMini", "Arduino Pro Mini", "MINI", PRO_MINI),
  bluePill: stm32Board("bluePill", "STM32 Blue Pill", "BP", BLUE_PILL, 8e6, 64),
  blackPill: stm32Board("blackPill", "STM32 Black Pill", "BKP", BLACK_PILL, 25e6, 256),
  nucleoF446: stm32Board("nucleoF446", "Nucleo-F446RE", "NUC", NUCLEO_F446, 8e6, 512, NUCLEO_PARTS),
  ch32v003evt: stm32Board("ch32v003evt", "CH32V003 EVT board", "EVT", CH32V003_EVT, 24e6, 16, EVT_PARTS),
  nodemcu: espBoard("nodemcu", "NodeMCU (ESP8266)", "NMCU", NODEMCU, [2, 16]),
  d1mini: espBoard("d1mini", "Wemos D1 mini (ESP8266)", "D1M", D1_MINI, [2]),
  // ESP-01: GPIO15 is tied low on the module; no pull-ups on GPIO0/GPIO2 (assumed).
  esp01: espBoard("esp01", "ESP-01 (ESP8266)", "ESP", ESP01, [1], []),
  // ESP-01S: blue LED on GPIO2, pull-ups on GPIO0 and GPIO2 (assumed 10 kΩ).
  esp01s: espBoard("esp01s", "ESP-01S (ESP8266)", "ESPS", ESP01, [2]),
  // GPIO3 (U0RXD) is held high by the USB-UART bridge's idle TX, modelled
  // as a 10 kΩ pull-up (assumed).
  esp32devkit: espBoard("esp32devkit", "ESP32 DevKit V1", "DEVK", ESP32_DEVKIT, [2], [0, 3], ESP32_CHIP),
  stm32f103c8: stm32Chip("stm32f103c8", "STM32F103C8", STM32F103C8_PINS, STM32F103C8_PACKAGE, 8e6, 64),
  py32f002a: stm32Chip(
    "py32f002a",
    "PY32F002A",
    PY32F002A_PINS,
    PY32F002A_PACKAGE,
    8e6,
    20,
    PACKAGE_MODELS.py32,
  ),
  py32f002al15s: stm32Chip(
    "py32f002al15s",
    "PY32F002AL15S",
    PY32F002AL15S_PINS,
    PY32F002AL15S_PACKAGE,
    8e6,
    20,
    PACKAGE_MODELS.py32,
  ),
  ch32v003f4p6: ch32Chip("ch32v003f4p6"),
  ch32v003a4m6: ch32Chip("ch32v003a4m6"),
  ch32v003j4m6: ch32Chip("ch32v003j4m6"),
  esp12f: espModule("esp12f", "ESP-12F", ESP8266_CHIP, ESP8266_PORTS, ESP12F_PACKAGE),
  esp32wroom: espModule("esp32wroom", "ESP32-WROOM-32", ESP32_CHIP, ESP32_PORTS, ESP32_WROOM_PACKAGE),
  atmega328p: {
    kind: "atmega328p",
    firmware: FW_328P,
    label: "ATmega328P",
    prefix: "U",
    ...avrShape,
    params: [MCU_CLOCK, VCC, BOD],
    summary: (part) => (part.text?.trim() ? "ATmega328P" : "ATmega328P · no program"),
    toElements: (part, nets, { open }) => [
      atmega(part, portNets(part, ATMEGA328P_PINS, nets, open), undefined, avrPower(part, nets, open).power),
      ...avrExtras(part, nets, open),
    ],
  },
  // Program memory: 4K and 16K instruction words.
  dspic30f2010: dspic(
    "dspic30f2010",
    "dsPIC30F2010",
    DSPIC30F2010_PINS,
    DSPIC30F2010_PACKAGE,
    dspicFlash(4096),
  ),
  dspic30f4013: dspic(
    "dspic30f4013",
    "dsPIC30F4013",
    DSPIC30F4013_PINS,
    DSPIC30F4013_PACKAGE,
    dspicFlash(16384),
  ),
  picmid,
  stc8g1k08a,
  stm8s003f3p6,
  tlp250,
  darlington,
  uln,
  opto,
  patternGen,
  virtualTerminal,
  max7219,
  tft,
  rtc,
  dcMotor,
  servo,
  stepper,
  glcd,
  oled,
  hub75,
  scr,
  triac,
  diac,
  put,
  igbt,
  ujt,
  tunnel,
  inAmp,
  sampleHold,
  vco,
  ir2104,
  ir2110,
  lm35,
  ntc,
  ldr,
  hcsr04,
  dht,
  solar,
  photodiode,
  pir,
  gasSensor,
  soilProbe,
  fuse,
  buzzer,
  rgbLed,
  ledBar,
  solenoid,
  ssr,
  tl431,
  tristate,
  lcd,
  aswitch: {
    kind: "aswitch",
    openPins: true,
    label: "Analog switch",
    prefix: "U",
    pins: [
      [-40, 0],
      [40, 0],
      [0, 40],
    ],
    pinNames: ["A", "B", "control"],
    params: [{ key: "ron", name: "On resistance", unit: "Ω", default: 100, positive: true }, VCC],
    summary: (part) => formatSI(part.params.ron, "Ω"),
    toElements: (part, nets) => logic(part, "aswitch", nets, { RON: part.params.ron }),
    pinCurrents: bridgeCurrents(() => ASWITCH_PINS),
  },
  dcVoltage: {
    kind: "dcVoltage",
    label: "DC voltage source",
    variants: VOLTAGE_SOURCES,
    prefix: "V",
    pins: VERTICAL_PINS,
    params: [{ key: "volts", name: "Voltage", unit: "V", default: 5 }],
    toElements: (part, [pos, neg]) => [
      { kind: "voltageSource", id: part.id, pos, neg, volts: part.params.volts },
    ],
  },
  // An ideal DC source with a cell symbol: + on the long plate (top pin).
  battery: {
    kind: "battery",
    label: "Battery",
    prefix: "BAT",
    pins: VERTICAL_PINS,
    params: [{ key: "volts", name: "Voltage", unit: "V", default: 9 }],
    toElements: (part, [pos, neg]) => [
      { kind: "voltageSource", id: part.id, pos, neg, volts: part.params.volts },
    ],
  },
  // Supply rail symbol: an ideal DC source from ground (engine node "0") to its pin,
  // so a circuit powered this way needs no ground symbol of its own.
  power: {
    kind: "power",
    label: "Power",
    prefix: "PWR",
    pins: [[0, 0]],
    params: [{ key: "volts", name: "Voltage", unit: "V", default: 5 }],
    grounded: true,
    toElements: (part, [pos]) => [
      { kind: "voltageSource", id: part.id, pos, neg: "0", volts: part.params.volts },
    ],
  },
  funcGen: {
    kind: "funcGen",
    label: "Function generator",
    prefix: "FG",
    pins: VERTICAL_PINS,
    pinNames: ["out", "com"],
    params: [
      {
        key: "wave",
        name: "Waveform",
        unit: "",
        default: 0,
        choices: WAVES.map((w, k) => ({ value: k, label: w[0].toUpperCase() + w.slice(1) })),
      },
      { key: "freq", name: "Frequency", unit: "Hz", default: 1e3, positive: true },
      { key: "amplitude", name: "Amplitude (peak)", unit: "V", default: 1, nonNegative: true },
      { key: "offset", name: "DC offset", unit: "V", default: 0 },
      { key: "duty", name: "Duty / symmetry", unit: "%", default: 50, positive: true, max: 99.9 },
      { key: "phase", name: "Phase", unit: "°", default: 0 },
    ],
    summary: (part) =>
      `${WAVES[part.params.wave] ?? "sine"} ${formatSI(part.params.freq, "Hz")} ${formatSI(part.params.amplitude, "Vp")}`,
    // The engine's function generator: its settings change while running.
    toElements: (part, [pos, neg]) => [
      {
        kind: "functionGenerator",
        id: part.id,
        pos,
        neg,
        wave: WAVES[part.params.wave] ?? "sine",
        freq: part.params.freq,
        amplitude: part.params.amplitude,
        offset: part.params.offset,
        duty: part.params.duty / 100,
        phase: part.params.phase,
      },
    ],
  },
  sineVoltage: {
    kind: "sineVoltage",
    label: "Sine voltage source",
    variants: VOLTAGE_SOURCES,
    prefix: "V",
    pins: VERTICAL_PINS,
    params: [
      { key: "amplitude", name: "Amplitude (peak)", unit: "V", default: 5 },
      { key: "freq", name: "Frequency", unit: "Hz", default: 50, positive: true },
      { key: "offset", name: "DC offset", unit: "V", default: 0 },
      { key: "phase", name: "Phase", unit: "°", default: 0 },
      { key: "delay", name: "Delay", unit: "s", default: 0, nonNegative: true },
      { key: "damping", name: "Damping", unit: "/s", default: 0 },
    ],
    summary: (part) => `${formatSI(part.params.amplitude, "V")} ${formatSI(part.params.freq, "Hz")}`,
    toElements: (part, [pos, neg]) => [
      {
        kind: "voltageSource",
        id: part.id,
        pos,
        neg,
        volts: {
          shape: "sine",
          offset: part.params.offset,
          amplitude: part.params.amplitude,
          freq: part.params.freq,
          delay: part.params.delay,
          damping: part.params.damping,
          phase: part.params.phase,
        },
      },
    ],
  },
  pulseVoltage: {
    kind: "pulseVoltage",
    label: "Pulse voltage source",
    variants: VOLTAGE_SOURCES,
    prefix: "V",
    pins: VERTICAL_PINS,
    params: [
      { key: "v1", name: "Low level", unit: "V", default: 0 },
      { key: "v2", name: "High level", unit: "V", default: 5 },
      { key: "period", name: "Period (0 = once)", unit: "s", default: 1e-3, nonNegative: true },
      { key: "width", name: "Pulse width", unit: "s", default: 0.5e-3, nonNegative: true },
      { key: "rise", name: "Rise time", unit: "s", default: 1e-6, nonNegative: true },
      { key: "fall", name: "Fall time", unit: "s", default: 1e-6, nonNegative: true },
      { key: "delay", name: "Delay", unit: "s", default: 0, nonNegative: true },
    ],
    summary: (part) =>
      `${formatSI(part.params.v1)}/${formatSI(part.params.v2, "V")}` +
      (part.params.period > 0 ? ` ${formatSI(1 / part.params.period, "Hz")}` : ""),
    toElements: (part, [pos, neg]) => [
      {
        kind: "voltageSource",
        id: part.id,
        pos,
        neg,
        volts: {
          shape: "pulse",
          v1: part.params.v1,
          v2: part.params.v2,
          delay: part.params.delay,
          rise: part.params.rise,
          fall: part.params.fall,
          width: part.params.width,
          period: part.params.period,
        },
      },
    ],
  },
  pwlVoltage: {
    kind: "pwlVoltage",
    label: "PWL voltage source",
    variants: VOLTAGE_SOURCES,
    prefix: "V",
    pins: VERTICAL_PINS,
    params: [],
    text: {
      name: "Points (time value, ...)",
      default: "0 0, 1m 5, 2m 5, 3m 0",
      hint: "Pairs like 0 0, 1m 5 with times increasing",
      validate: (t) => {
        const r = parsePwl(t);
        return typeof r === "string" ? r : null;
      },
    },
    summary: () => "PWL",
    toElements: (part, [pos, neg]) => {
      const points = parsePwl(part.text ?? "");
      return [
        {
          kind: "voltageSource",
          id: part.id,
          pos,
          neg,
          volts: { shape: "pwl", points: Array.isArray(points) ? points : [] },
        },
      ];
    },
  },
  dcCurrent: {
    kind: "dcCurrent",
    label: "DC current source",
    prefix: "I",
    pins: VERTICAL_PINS,
    params: [{ key: "amps", name: "Current", unit: "A", default: 1e-3 }],
    // The arrow points up: current is drawn from the bottom pin and delivered to the top pin.
    toElements: (part, [top, bottom]) => [
      { kind: "currentSource", id: part.id, from: bottom, to: top, amps: part.params.amps },
    ],
  },
  ground: {
    kind: "ground",
    label: "Ground",
    prefix: "GND",
    pins: [[0, 0]],
    params: [],
    ground: true,
    toElements: () => [],
  },
  label: {
    kind: "label",
    label: "Net label",
    prefix: "NL",
    pins: [[0, 0]],
    params: [],
    netLabel: true,
    toElements: () => [],
  },
};

/**
 * Parse PWL points written as "t v, t v, ..." (SI prefixes allowed).
 * Returns the points, or an error message.
 */
export function parsePwl(text: string): [number, number][] | string {
  const pairs = text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (pairs.length === 0) return "enter at least one point";
  const points: [number, number][] = [];
  for (const pair of pairs) {
    const parts = pair.split(/\s+/);
    const [t, v] = parts.map(parseSI);
    if (parts.length !== 2 || t === null || v === null) return `"${pair}" is not a time and a value`;
    if (t < 0 || (points.length > 0 && t < points[points.length - 1][0])) {
      return "times must be >= 0 and increasing";
    }
    points.push([t, v]);
  }
  return points;
}

/** Default parameter values for a new part of `kind`. */
export const defaultParams = (kind: PartKind): Record<string, number> =>
  Object.fromEntries(PARTS[kind].params.map((param) => [param.key, param.default]));

/** Palette entry. `kind` is set only for parts that are already implemented. */
export interface CatalogItem {
  name: string;
  kind?: PartKind;
  /** Type (gate, chip) the part is placed with. */
  model?: string;
  /** Extra search terms. */
  keywords?: string;
  /** One-line summary of what the part does (shown in the chip picker). */
  description?: string;
  /** Listed only when searched for: another entry's part has it as a type. */
  searchOnly?: boolean;
  /** Plan phase in which the part arrives, for items not yet available. */
  phase?: number;
}

/**
 * The most used parts, shown first in the palette. Kinds only: the entries themselves come
 * from `CATALOG`, so names and search terms live in one place.
 */
export const COMMON_KINDS: PartKind[] = [
  "resistor",
  "capacitor",
  "led",
  "diode",
  "npn",
  "potentiometer",
  "pushButton",
  "switch",
  "battery",
  "dcVoltage",
  "power",
  "ground",
  "opamp",
  "timer555",
];

/** Palette categories. `keywords` are extra search terms for the whole category. */
export const CATALOG: { category: string; keywords?: string; items: CatalogItem[] }[] = [
  {
    category: "Sources",
    keywords: "supply battery power ac signal generator clock square wave",
    items: [
      { name: "Voltage source", kind: "dcVoltage", keywords: "dc" },
      { name: "Battery", kind: "battery", keywords: "cell" },
      { name: "Power", kind: "power", keywords: "vcc vdd rail supply" },
      { name: "Solar cell / panel", kind: "solar", keywords: "solar pv photovoltaic panel sun" },
      { name: "Sine voltage source", kind: "sineVoltage", keywords: "ac", searchOnly: true },
      { name: "Pulse voltage source", kind: "pulseVoltage", keywords: "square", searchOnly: true },
      { name: "PWL voltage source", kind: "pwlVoltage", keywords: "points", searchOnly: true },
      { name: "DC current", kind: "dcCurrent" },
      { name: "Behavioral voltage (expression)", kind: "bVoltage" },
      { name: "Behavioral current (expression)", kind: "bCurrent" },
      { name: "Voltage-controlled voltage (VCVS)", kind: "vcvs" },
      { name: "Voltage-controlled current (VCCS)", kind: "vccs" },
      { name: "Ground", kind: "ground" },
    ],
  },
  {
    category: "Instruments",
    keywords: "meter measure dmm multimeter",
    items: [
      { name: "Voltmeter", kind: "voltmeter", keywords: "volt voltage" },
      { name: "Ammeter", kind: "ammeter", keywords: "amp current" },
      {
        name: "Virtual terminal",
        kind: "virtualTerminal",
        keywords: "serial monitor uart usart tx rx console com port baud",
        description: "Two pins for the Serial tab: wire TX to a chip's TX and RX to its RX",
      },
      { name: "Pattern generator", kind: "patternGen", keywords: "digital word sequence bits stimulus" },
      { name: "Wattmeter", kind: "wattmeter", keywords: "power watt va power factor energy" },
      { name: "Frequency counter", kind: "freqCounter", keywords: "frequency period duty count timer" },
      { name: "Function generator", kind: "funcGen", keywords: "signal sine square triangle sawtooth wave" },
    ],
  },
  {
    category: "Passive",
    items: [
      { name: "Resistor", kind: "resistor" },
      { name: "Capacitor", kind: "capacitor" },
      { name: "Inductor", kind: "inductor" },
      { name: "Transformer", kind: "transformer" },
      { name: "Crystal", kind: "crystal" },
      {
        name: "Fuse",
        kind: "fuse",
        keywords: "fuse protection overcurrent blow",
        description: "Opens when the current reaches its rating and stays open",
      },
    ],
  },
  {
    category: "Semiconductors",
    keywords: "transistor bjt fet",
    items: [
      { name: "SCR (thyristor)", kind: "scr", keywords: "scr thyristor bt151 c106 2n5060 tyn612" },
      { name: "TRIAC", kind: "triac", keywords: "triac bt136 bta16 mac97 ac dimmer" },
      { name: "DIAC", kind: "diac", keywords: "diac db3 db4 trigger" },
      { name: "IGBT", kind: "igbt", keywords: "igbt fga25n120 fgh40n60 g40n60 irg4bc30 inverter" },
      { name: "PUT (2N6027)", kind: "put", keywords: "put programmable unijunction 2n6027 2n6028" },
      { name: "UJT (2N2646)", kind: "ujt", keywords: "ujt unijunction 2n2646 relaxation" },
      { name: "Tunnel diode", kind: "tunnel", keywords: "tunnel esaki negative resistance" },
      { name: "Diode", kind: "diode" },
      { name: "Zener diode", kind: "zener" },
      { name: "LED", kind: "led" },
      {
        name: "RGB LED",
        kind: "rgbLed",
        keywords: "rgb led colour color common cathode anode",
        description: "Red, green and blue LEDs in one package, common cathode or anode",
      },
      { name: "Photodiode", kind: "photodiode", keywords: "photodiode light bpw34 sensor lux" },
      { name: "NPN transistor", kind: "npn", keywords: presetNames("npn") },
      { name: "PNP transistor", kind: "pnp", keywords: presetNames("pnp") },
      { name: "N-channel MOSFET", kind: "nmos", keywords: presetNames("nmos") },
      { name: "P-channel MOSFET", kind: "pmos", keywords: presetNames("pmos") },
      {
        name: "Darlington transistor",
        kind: "darlington",
        keywords: "tip120 tip122 tip125 tip127 bc517 darlington pair",
      },
      { name: "N-channel JFET", kind: "njf" },
      { name: "P-channel JFET", kind: "pjf" },
    ],
  },
  {
    category: "Analog ICs",
    keywords: "opamp amplifier lm741 lm358 tl072 comparator lm393 regulator 7805 ldo 555 timer",
    items: [
      {
        name: "Instrumentation amplifier",
        kind: "inAmp",
        keywords: "in-amp ina128 ad620 ina333 bridge",
        description: "Instrumentation amplifier, gain set by one resistor",
      },
      {
        name: "Sample and hold (LF398)",
        kind: "sampleHold",
        keywords: "sample hold lf398 s/h track",
        description: "Sample-and-hold amplifier with logic-controlled hold",
      },
      {
        name: "VCO (square)",
        kind: "vco",
        keywords: "vco voltage controlled oscillator 4046",
        description: "Voltage-controlled square-wave oscillator",
      },
      { name: "Op-amp", kind: "opamp", keywords: presetNames("opamp") },
      { name: "Comparator", kind: "comparator", keywords: presetNames("comparator") },
      { name: "Voltage regulator", kind: "regulator", keywords: presetNames("regulator") },
      {
        name: "TL431 shunt reference",
        kind: "tl431",
        keywords: "tl431 voltage reference shunt regulator adjustable zener 2.5v",
        description: "Adjustable shunt voltage reference, 2.495 V",
      },
      { name: "555 timer", kind: "timer555" },
      { name: "Subcircuit (SPICE)", kind: "subckt" },
    ],
  },
  {
    category: "Input & switches",
    keywords: "button key toggle interactive control",
    items: [
      { name: "Push button", kind: "pushButton" },
      { name: "Switch", kind: "switch" },
      { name: "Changeover switch (SPDT)", kind: "spdt" },
      { name: "Potentiometer", kind: "potentiometer", keywords: "variable resistor trimmer knob" },
      { name: "Relay", kind: "relay" },
      {
        name: "Solid-state relay",
        kind: "ssr",
        keywords: "ssr solid state relay optical isolation",
        description: "Optically isolated switch driven by an input LED",
      },
    ],
  },
  {
    category: "Displays",
    keywords: "led indicator",
    items: [
      { name: "7-segment display", kind: "sevenSeg", keywords: "digit seven" },
      { name: "LED matrix 8×8", kind: "ledMatrix", keywords: "dot" },
      { name: "LED bar graph (10)", kind: "ledBar", keywords: "led bar graph level meter vu segment" },
      { name: "Buzzer", kind: "buzzer", keywords: "buzzer beeper piezo sound alarm active passive" },
      {
        name: "Character LCD 16×2",
        kind: "lcd",
        model: "1602",
        keywords: "hd44780 1602 lcd text",
        description: "16 × 2 character LCD module with HD44780 controller",
      },
      {
        name: "Character LCD 20×4",
        kind: "lcd",
        model: "2004",
        keywords: "hd44780 2004 lcd text",
        description: "20 × 4 character LCD module with HD44780 controller",
      },
      {
        name: "Graphic LCD 128×64 KS0108",
        kind: "glcd",
        model: "ks0108",
        keywords: "ks0108 glcd 12864 graphic lcd",
        description: "128 × 64 graphic LCD module, KS0108 controllers, 8-bit parallel bus",
      },
      {
        name: "Graphic LCD 128×64 ST7920",
        kind: "glcd",
        model: "st7920",
        keywords: "st7920 glcd 12864 graphic lcd serial u8g2",
        description: "128 × 64 graphic LCD module, ST7920 controller, serial mode",
      },
      {
        name: "OLED 128×64 SSD1306 (I2C)",
        kind: "oled",
        keywords: "ssd1306 oled 0.96 128x64 i2c display u8g2 adafruit",
        description: "0.96 inch 128 × 64 OLED module, SSD1306 controller on I2C",
      },
      { name: "HUB75 RGB LED panel", kind: "hub75", keywords: "hub75 rgb led matrix panel p4 p3 p5 64x32" },
      {
        name: "MAX7219 LED module",
        kind: "max7219",
        keywords: "max7219 fc-16 dot matrix 7-segment led driver spi",
        description: "MAX7219 serial LED driver on dot-matrix or 7-segment modules",
      },
      {
        name: 'TFT 2.8" ST7789 (SPI)',
        kind: "tft",
        model: "st7789-28",
        keywords: "st7789 tft colour color lcd spi 240x320 3-wire",
        description: "240 × 320 colour TFT module, ST7789 controller on SPI",
      },
      {
        name: 'TFT 2.8" ST7789, 14-pin panel',
        kind: "tft",
        model: "st7789-fpc",
        keywords:
          "st7789 tft colour color lcd spi 240x320 3-wire sdi 9-bit fpc bare feature phone mtk 14 pin",
        description: "Bare 240 × 320 panel of a feature phone, ST7789 on 3-wire SPI, 14-contact flat cable",
      },
      {
        name: 'TFT 2.8" ILI9341 (SPI)',
        kind: "tft",
        model: "ili9341-28",
        keywords: "ili9341 tft colour color lcd spi 240x320",
        description: "240 × 320 colour TFT module, ILI9341 controller on SPI",
      },
      {
        name: 'TFT 2.4" ILI9341 (SPI)',
        kind: "tft",
        model: "ili9341-24",
        keywords: "ili9341 tft colour color lcd spi",
        description: "Colour TFT module, ILI9341 controller on SPI",
      },
      {
        name: 'TFT 3.2" ILI9341 (SPI)',
        kind: "tft",
        model: "ili9341-32",
        keywords: "ili9341 tft colour color lcd spi",
        description: "Colour TFT module, ILI9341 controller on SPI",
      },
      {
        name: 'TFT 1.8" ST7735 (SPI)',
        kind: "tft",
        model: "st7735-18",
        keywords: "st7735 tft colour color lcd spi 128x160",
        description: "128 × 160 colour TFT module, ST7735 controller on SPI",
      },
    ],
  },
  {
    category: "Logic",
    keywords: "digital ttl cmos",
    items: [
      ...GATE_TYPES.map((t) => ({ name: t.title, kind: "gate" as const, model: t.name })),
      {
        name: "Tri-state buffer",
        kind: "tristate",
        keywords: "tri-state tristate three state buffer enable bus 74hc125 high impedance",
        description: "Buffer whose output floats while disabled",
      },
      { name: "Clock", kind: "clock", keywords: "oscillator square" },
      ...CHIPS.map((c) => ({
        name: `${c.name} ${c.title}`,
        kind: "chip" as const,
        model: c.name,
        keywords: c.keywords,
      })),
    ],
  },
  {
    category: "Mixed signal",
    keywords: "converter",
    items: [
      {
        name: "ADC",
        kind: "adc",
        keywords: "analog to digital",
        description: "Analog-to-digital converter, 4 to 12 bits, clocked",
      },
      {
        name: "DAC",
        kind: "dac",
        keywords: "digital to analog",
        description: "Digital-to-analog converter, 4 to 12 bits",
      },
      {
        name: "Analog switch",
        kind: "aswitch",
        keywords: "4066 transmission gate",
        description: "Single analog switch controlled by a logic input",
      },
    ],
  },
  {
    category: "Drivers & optocouplers",
    keywords: "driver isolation opto",
    items: [
      {
        name: "IR2104 half-bridge driver",
        kind: "ir2104",
        keywords: "ir2104 gate driver half bridge bootstrap mosfet igbt",
        description: "Half-bridge gate driver with bootstrap high side and dead time",
      },
      {
        name: "IR2110 high/low-side driver",
        kind: "ir2110",
        keywords: "ir2110 ir2113 gate driver bootstrap high side",
        description: "Independent high-side and low-side gate driver",
      },
      {
        name: "TLP250 gate driver",
        kind: "tlp250",
        keywords: "optocoupler mosfet igbt gate drive isolated",
        description: "Optocoupler with push-pull output for driving MOSFET and IGBT gates",
      },
      {
        name: "ULN2003A (7 channels)",
        kind: "uln",
        model: "ULN2003A",
        keywords: "darlington array relay stepper",
        description: "Seven Darlington sinking drivers with clamp diodes",
      },
      {
        name: "ULN2803A (8 channels)",
        kind: "uln",
        model: "ULN2803A",
        keywords: "darlington array relay stepper",
        description: "Eight Darlington sinking drivers with clamp diodes",
      },
      {
        name: "PC817 optocoupler",
        kind: "opto",
        model: "PC817",
        keywords: "el817 isolation phototransistor",
        description: "Single-channel optocoupler, phototransistor output",
      },
      {
        name: "4N35 optocoupler",
        kind: "opto",
        model: "4N35",
        keywords: "4n25 isolation phototransistor",
        description: "Single-channel optocoupler, phototransistor output",
      },
    ],
  },
  {
    category: "Wiring",
    keywords: "net name connect",
    items: [{ name: "Net label", kind: "label" }],
  },
  {
    category: "Microcontrollers",
    keywords: "mcu cpu arduino avr pic stm32 esp",
    items: [
      {
        name: "Arduino Uno",
        kind: "arduinoUno",
        keywords: "atmega328p board r3",
        description: "ATmega328P board, Uno R3 header layout",
      },
      {
        name: "Arduino Nano",
        kind: "arduinoNano",
        keywords: "atmega328p board",
        description: "Small ATmega328P board for breadboards",
      },
      {
        name: "Arduino Pro Mini",
        kind: "arduinoProMini",
        keywords: "atmega328p board 3.3v 8mhz",
        description: "Minimal ATmega328P board without USB",
      },
      {
        name: "STM32 Blue Pill",
        kind: "bluePill",
        keywords: "stm32f103c8 cortex-m3 arm board",
        description: "STM32F103C8 (Cortex-M3) development board",
      },
      {
        name: "STM32 Black Pill",
        kind: "blackPill",
        keywords: "stm32f401cc cortex-m4 arm weact board",
        description: "STM32F401CC (Cortex-M4) development board",
      },
      {
        name: "Nucleo-F446RE",
        kind: "nucleoF446",
        keywords: "stm32f446re stm32f446ret6 nucleo-64 nucleo64 st cortex-m4 arm board arduino",
        description: "STM32F446RE (Cortex-M4, 180 MHz) Nucleo-64 board",
      },
      {
        name: "CH32V003F4P6 EVT board",
        kind: "ch32v003evt",
        keywords: "ch32 wch ch32v003 ch32v003f4p6 risc-v riscv evaluation development mini board",
        description: "CH32V003F4P6 (RISC-V, 48 MHz) evaluation board",
      },
      {
        name: "NodeMCU (ESP8266)",
        kind: "nodemcu",
        keywords: "esp8266 esp-12e xtensa wifi board amica",
        description: "ESP8266 Wi-Fi development board",
      },
      {
        name: "Wemos D1 mini",
        kind: "d1mini",
        keywords: "esp8266 esp-12f xtensa wifi lolin board",
        description: "Small ESP8266 Wi-Fi development board",
      },
      {
        name: "ESP-01",
        kind: "esp01",
        keywords: "esp8266 esp01 ai-thinker xtensa wifi module",
        description: "ESP8266 Wi-Fi module with an 8-pin header",
      },
      {
        name: "ESP-01S",
        kind: "esp01s",
        keywords: "esp8266 esp01s ai-thinker xtensa wifi module",
        description: "ESP8266 Wi-Fi module with an 8-pin header (S revision)",
      },
      {
        name: "ESP32 DevKit V1",
        kind: "esp32devkit",
        keywords: "esp32 esp-wroom-32 doit devkit xtensa lx6 wifi board",
        description: "ESP32 dual-core Wi-Fi and Bluetooth development board",
      },
      {
        name: "STM32F103C8",
        kind: "stm32f103c8",
        keywords: "stm32 stm32f103 lqfp48 cortex-m3 arm chip",
        description: "32-bit Cortex-M3 microcontroller, LQFP-48 (the Blue Pill's chip)",
      },
      {
        name: "ESP-12F",
        kind: "esp12f",
        keywords: "esp8266 esp-12e esp12 ai-thinker xtensa wifi module chip",
        description: "ESP8266 Wi-Fi module with flash and crystal (NodeMCU's module)",
      },
      {
        name: "ESP32-WROOM-32",
        kind: "esp32wroom",
        keywords: "esp32 wroom esp-wroom-32 xtensa lx6 wifi bluetooth module chip",
        description: "ESP32 Wi-Fi and Bluetooth module with flash and crystal (the DevKit's module)",
      },
      {
        name: "ATmega328P",
        kind: "atmega328p",
        keywords: "avr chip",
        description: "8-bit AVR microcontroller",
      },
      {
        name: "PY32F002A",
        kind: "py32f002a",
        keywords: "py32 puya py32f002 cortex-m0+ m0plus arm 20-pin tssop20 chip",
        description: "32-bit Arm Cortex-M0+ microcontroller: 20 KB flash, 3 KB RAM, 24 MHz",
      },
      {
        name: "PY32F002AL15S",
        kind: "py32f002al15s",
        keywords: "py32 puya py32f002 py32f002al15s6tu cortex-m0+ m0plus arm 8-pin sop8 chip",
        description: "32-bit Arm Cortex-M0+ microcontroller in 8 pins: 20 KB flash, 3 KB RAM, 24 MHz",
      },
      {
        name: "CH32V003F4P6",
        kind: "ch32v003f4p6",
        keywords: "ch32 wch ch32v003 risc-v riscv rv32ec qingke 20-pin tssop20 chip",
        description: "32-bit RISC-V microcontroller in 20 pins: 16 KB flash, 2 KB RAM, 48 MHz",
      },
      {
        name: "CH32V003A4M6",
        kind: "ch32v003a4m6",
        keywords: "ch32 wch ch32v003 risc-v riscv rv32ec qingke 16-pin sop16 chip",
        description: "32-bit RISC-V microcontroller in 16 pins: 16 KB flash, 2 KB RAM, 48 MHz",
      },
      {
        name: "CH32V003J4M6",
        kind: "ch32v003j4m6",
        keywords: "ch32 wch ch32v003 risc-v riscv rv32ec qingke 8-pin sop8 chip",
        description: "32-bit RISC-V microcontroller in 8 pins: 16 KB flash, 2 KB RAM, 48 MHz",
      },
      {
        name: "STC8G1K08A",
        kind: "stc8g1k08a",
        keywords: "stc stc8 stc8g 8051 mcs51 8-pin 1t chip",
        description: "8-bit 8051 microcontroller in 8 pins, one clock per cycle",
      },
      {
        name: "STM8S003F3P6",
        kind: "stm8s003f3p6",
        keywords: "stm8 stm8s stm8s003 stm8s103 st 20-pin tssop20 sdcc chip",
        description: "8-bit STM8 microcontroller in 20 pins: 8 KB flash, 1 KB RAM, 16 MHz",
      },
      {
        name: "dsPIC30F2010",
        kind: "dspic30f2010",
        keywords: "microchip dspic motor pwm",
        description: "16-bit digital signal controller for motor control",
      },
      {
        name: "dsPIC30F4013",
        kind: "dspic30f4013",
        keywords: "microchip dspic",
        description: "16-bit digital signal controller",
      },
      {
        name: "PIC12F629",
        kind: "picmid",
        model: "PIC12F629",
        keywords: "microchip pic 8-pin comparator eeprom",
      },
      { name: "PIC12F675", kind: "picmid", model: "PIC12F675", keywords: "microchip pic 8-pin adc eeprom" },
      {
        name: "PIC12F683",
        kind: "picmid",
        model: "PIC12F683",
        keywords: "microchip pic 8-pin adc pwm ccp eeprom",
      },
      {
        name: "PIC16F84A",
        kind: "picmid",
        model: "PIC16F84A",
        keywords: "microchip pic 18-pin eeprom classic",
      },
      {
        name: "PIC16F628",
        kind: "picmid",
        model: "PIC16F628",
        keywords: "microchip pic 18-pin usart pwm comparator",
      },
      {
        name: "PIC16F628A",
        kind: "picmid",
        model: "PIC16F628A",
        keywords: "microchip pic 18-pin usart pwm comparator",
      },
      {
        name: "PIC16F676",
        kind: "picmid",
        model: "PIC16F676",
        keywords: "microchip pic 14-pin adc comparator",
      },
      { name: "PIC16F72", kind: "picmid", model: "PIC16F72", keywords: "microchip pic 28-pin adc pwm" },
      { name: "PIC16F73", kind: "picmid", model: "PIC16F73", keywords: "microchip pic 28-pin adc pwm usart" },
      {
        name: "PIC16F877A",
        kind: "picmid",
        model: "PIC16F877A",
        keywords: "microchip pic 40-pin adc pwm usart eeprom",
      },
      {
        name: "PIC16F887",
        kind: "picmid",
        model: "PIC16F887",
        keywords: "microchip pic 40-pin adc pwm usart eeprom",
      },
    ],
  },
  {
    category: "Sensors",
    keywords: "sensor temperature light distance humidity",
    items: [
      {
        name: "LM35 temperature sensor",
        kind: "lm35",
        keywords: "lm35 temperature analog",
        description: "Analog temperature sensor, 10 mV per °C",
      },
      { name: "NTC thermistor 10k", kind: "ntc", keywords: "ntc thermistor temperature b3950" },
      { name: "LDR (photoresistor)", kind: "ldr", keywords: "ldr light photoresistor gl5528 cds" },
      {
        name: "PIR motion sensor",
        kind: "pir",
        keywords: "pir motion hc-sr501 infrared presence",
        description: "Passive infrared motion sensor module, digital output",
      },
      {
        name: "Gas sensor (MQ-2)",
        kind: "gasSensor",
        keywords: "gas mq2 mq-2 smoke lpg sensor alarm",
        description: "Gas sensor module, analog output",
      },
      { name: "Soil moisture probe", kind: "soilProbe", keywords: "soil moisture water plant probe" },
      {
        name: "HC-SR04 ultrasonic",
        kind: "hcsr04",
        keywords: "hc-sr04 ultrasonic distance sonar",
        description: "Ultrasonic distance sensor module, trigger and echo pins",
      },
      {
        name: "DHT11 module",
        kind: "dht",
        model: "dht11",
        keywords: "dht11 humidity temperature",
        description: "Temperature and humidity sensor module, single-wire data",
      },
      {
        name: "DHT22 / AM2302 module",
        kind: "dht",
        model: "dht22",
        keywords: "dht22 am2302 humidity temperature",
        description: "Temperature and humidity sensor module, single-wire data",
      },
    ],
  },
  {
    category: "Modules",
    items: [
      {
        name: "RTC DS1307 (I2C)",
        kind: "rtc",
        model: "ds1307",
        keywords: "ds1307 rtc clock time i2c tiny",
        description: "Real-time clock module on I2C",
      },
      {
        name: "RTC DS3231 (I2C)",
        kind: "rtc",
        model: "ds3231",
        keywords: "ds3231 rtc clock time i2c zs-042 alarm",
        description: "Temperature-compensated real-time clock module on I2C",
      },
      { name: "DC motor (130, 3 V)", kind: "dcMotor", model: "130", keywords: "motor dc toy 130" },
      {
        name: "DC gear motor (TT, 6 V)",
        kind: "dcMotor",
        model: "tt",
        keywords: "motor dc gear tt yellow robot",
      },
      { name: "DC motor (RS-385, 12 V)", kind: "dcMotor", model: "rs385", keywords: "motor dc 385" },
      { name: "Servo SG90", kind: "servo", model: "sg90", keywords: "servo sg90 pwm angle" },
      { name: "Servo MG996R", kind: "servo", model: "mg996r", keywords: "servo mg996r pwm angle metal" },
      { name: "Stepper 28BYJ-48", kind: "stepper", keywords: "stepper 28byj-48 uln2003 unipolar" },
      { name: "Solenoid", kind: "solenoid", keywords: "solenoid plunger actuator coil push pull kicker" },
    ],
  },
];
