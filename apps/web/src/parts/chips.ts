/**
 * Digital chips placed as boxes (the "chip" part), mirroring the engine's
 * library in `engine-core/src/digital/library.rs`: same names, same pin
 * order. `chips.test.ts` checks every entry against the engine.
 */
import type { Pt } from "@/editor/geometry";
import { GLYPH, PIN } from "./outline";

export type ChipPinKind = "in" | "out" | "analogIn" | "analogOut" | "switch" | "io";

export interface ChipPin {
  name: string;
  kind: ChipPinKind;
  /** Box side, if not the default for its kind. */
  side?: "left" | "right";
  /** Text on the box, if not the name ("PD2 D2"). */
  label?: string;
  /** A package pin the engine model has no pin for (supply, reset, oscillator): not connected. */
  nc?: boolean;
}

export interface ChipInfo {
  /** Engine library name. */
  name: string;
  title: string;
  /** Extra palette search terms. */
  keywords?: string;
  pins: ChipPin[];
}

const pins = (kind: ChipPinKind, names: string[]): ChipPin[] => names.map((name) => ({ name, kind }));
const range = (n: number, f: (k: number) => string) => Array.from({ length: n }, (_, k) => f(k));
const letter = (k: number) => String.fromCharCode(65 + k);

/** Unit `u` (from 1) of a multi-gate chip: inputs `uA`, `uB`, ..., output `uY`. */
function gates(width: number, units: number): ChipPin[] {
  return range(units, (u) => `${u + 1}`).flatMap((u) => [
    ...pins(
      "in",
      range(width, (k) => `${u}${letter(k)}`),
    ),
    { name: `${u}Y`, kind: "out" as const },
  ]);
}

/** Flip-flops: per unit the inputs `names`, then Q and ~Q (prefixed by the unit number if several). */
function flipFlops(names: string[], units: number): ChipPin[] {
  return range(units, (u) => (units === 1 ? "" : `${u + 1}`)).flatMap((u) => [
    ...pins(
      "in",
      names.map((n) => u + n),
    ),
    ...pins("out", [`${u}Q`, `${u}~Q`]),
  ]);
}

/** Generic gate pins: inputs `A`, `B`, ..., output `Y`. */
export function gatePins(inputs: number): ChipPin[] {
  return [...pins("in", range(inputs, letter)), { name: "Y", kind: "out" }];
}

export const adcPins = (bits: number): ChipPin[] => [
  { name: "VIN", kind: "analogIn" },
  { name: "CLK", kind: "in" },
  ...pins(
    "out",
    range(bits, (k) => `D${k}`),
  ),
];

export const dacPins = (bits: number): ChipPin[] => [
  ...pins(
    "in",
    range(bits, (k) => `D${k}`),
  ),
  { name: "OUT", kind: "analogOut" },
];

export const ASWITCH_PINS: ChipPin[] = [
  { name: "A", kind: "switch" },
  { name: "B", kind: "switch" },
  { name: "CTRL", kind: "in" },
];

const quadSwitch: ChipPin[] = range(4, (u) => `${u + 1}`).flatMap((u) => [
  { name: `${u}A`, kind: "switch" as const },
  { name: `${u}B`, kind: "switch" as const },
  { name: `${u}C`, kind: "in" as const },
]);

/** Chips placed with the "chip" part. */
export const CHIPS: ChipInfo[] = [
  { name: "dff", title: "D flip-flop", keywords: "latch register", pins: flipFlops(["D", "CLK"], 1) },
  { name: "jkff", title: "JK flip-flop", keywords: "toggle", pins: flipFlops(["J", "K", "CLK"], 1) },
  { name: "74HC00", title: "Quad 2-input NAND", pins: gates(2, 4) },
  { name: "74HC02", title: "Quad 2-input NOR", pins: gates(2, 4) },
  { name: "74HC04", title: "Hex inverter", keywords: "not", pins: gates(1, 6) },
  { name: "74HC08", title: "Quad 2-input AND", pins: gates(2, 4) },
  { name: "74HC14", title: "Hex Schmitt-trigger inverter", keywords: "not", pins: gates(1, 6) },
  { name: "74HC32", title: "Quad 2-input OR", pins: gates(2, 4) },
  { name: "74HC86", title: "Quad 2-input XOR", pins: gates(2, 4) },
  { name: "74HC74", title: "Dual D flip-flop", pins: flipFlops(["~CLR", "D", "CLK", "~PRE"], 2) },
  {
    name: "74HC138",
    title: "3-to-8 decoder",
    keywords: "demultiplexer",
    pins: [
      ...pins("in", ["A0", "A1", "A2", "~E1", "~E2", "E3"]),
      ...pins(
        "out",
        range(8, (k) => `~Y${k}`),
      ),
    ],
  },
  {
    name: "74HC161",
    title: "4-bit binary counter",
    pins: [
      ...pins("in", ["~CLR", "CLK", ...range(4, (k) => `D${k}`), "ENP", "ENT", "~LOAD"]),
      ...pins("out", [...range(4, (k) => `Q${k}`), "RCO"]),
    ],
  },
  {
    name: "74HC595",
    title: "8-bit shift register",
    keywords: "serial parallel latch",
    pins: [
      ...pins("in", ["SER", "SRCLK", "~SRCLR", "RCLK", "~OE"]),
      ...pins("out", ["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH", "QH'"]),
    ],
  },
  { name: "CD4001", title: "Quad 2-input NOR", pins: gates(2, 4) },
  { name: "CD4011", title: "Quad 2-input NAND", pins: gates(2, 4) },
  { name: "CD4013", title: "Dual D flip-flop", pins: flipFlops(["D", "CLK", "S", "R"], 2) },
  {
    name: "CD4017",
    title: "Decade counter",
    keywords: "johnson led chaser",
    pins: [...pins("in", ["CLK", "INH", "RST"]), ...pins("out", [...range(10, (k) => `Q${k}`), "CO"])],
  },
  {
    name: "CD4040",
    title: "12-bit ripple counter",
    keywords: "divider",
    pins: [
      ...pins("in", ["CLK", "RST"]),
      ...pins(
        "out",
        range(12, (k) => `Q${k + 1}`),
      ),
    ],
  },
  { name: "CD4066", title: "Quad analog switch", keywords: "bilateral", pins: quadSwitch },
  { name: "CD4069", title: "Hex inverter", keywords: "not", pins: gates(1, 6) },
  { name: "CD4070", title: "Quad 2-input XOR", pins: gates(2, 4) },
  { name: "CD4071", title: "Quad 2-input OR", pins: gates(2, 4) },
  { name: "CD4081", title: "Quad 2-input AND", pins: gates(2, 4) },
  {
    name: "CD4511",
    title: "BCD to 7-segment decoder",
    keywords: "display driver",
    pins: [
      ...pins("in", ["A", "B", "C", "D", "~LT", "~BI", "LE"]),
      ...pins("out", ["a", "b", "c", "d", "e", "f", "g"]),
    ],
  },
];

export const chipByName = (name: string | undefined) => CHIPS.find((c) => c.name === name);

/**
 * ATmega328P pins as the engine's `atmega328p` has them (supply pins are
 * parameters): ports B and C down the left of the box, port D and AREF
 * down the right.
 */
export const ATMEGA328P_PINS: ChipPin[] = [
  ...range(8, (k) => `PB${k}`).map((name) => ({ name, kind: "io" as const, side: "left" as const })),
  ...range(6, (k) => `PC${k}`).map((name) => ({ name, kind: "io" as const, side: "left" as const })),
  ...range(8, (k) => `PD${k}`).map((name) => ({ name, kind: "io" as const, side: "right" as const })),
  { name: "AREF", kind: "analogIn", side: "right" },
];

/**
 * DIP-28 package pin numbers of the ATmega328P's port pins (legacy port-only box).
 * Checked pin by pin against the PDIP diagram of Atmel 8161CS and 8271DS
 * (read from university mirrors: Microchip's download refused the fetch).
 */
export const ATMEGA328P_DIP: Record<string, number> = {
  ...Object.fromEntries([14, 15, 16, 17, 18, 19, 9, 10].map((n, k) => [`PB${k}`, n])),
  ...Object.fromEntries([23, 24, 25, 26, 27, 28].map((n, k) => [`PC${k}`, n])),
  ...Object.fromEntries([2, 3, 4, 5, 6, 11, 12, 13].map((n, k) => [`PD${k}`, n])),
  AREF: 21,
};

/**
 * Package pins from the package's pin list (pin 1 first, functions joined by
 * "/"): a pin that has one of `ports` among its functions is that port pin,
 * any other is not connected and named by its first function. `label` gives
 * the text on the box.
 */
export function packagePins(
  pkg: string[],
  ports: ChipPin[],
  label: (fns: string[], port?: ChipPin) => string,
): ChipPin[] {
  return pkg.map((text) => {
    const fns = text.split("/");
    const port = ports.find((q) => fns.includes(q.name.split("/")[0]));
    return port
      ? { name: port.name, kind: port.kind, label: label(fns, port) }
      : { name: fns[0], kind: "io", nc: true, label: label(fns) };
  });
}

/** ATmega328P DIP-28 (same pinout as `ATMEGA328P_DIP`), port pins with their Arduino names. */
export const ATMEGA328P_PACKAGE = packagePins(
  [
    "RESET/PC6",
    ...range(5, (k) => `PD${k}`),
    "VCC",
    "GND",
    "PB6/XT1",
    "PB7/XT2",
    ...range(3, (k) => `PD${k + 5}`),
    ...range(6, (k) => `PB${k}`),
    "AVCC",
    "AREF",
    "GND",
    ...range(6, (k) => `PC${k}`),
  ],
  ATMEGA328P_PINS,
  ([name, alt]) => {
    const [port, bit] = [name.slice(0, 2), Number(name.slice(2))];
    const arduino = { PD: `D${bit}`, PB: bit < 6 ? `D${bit + 8}` : alt, PC: `A${bit}` }[port];
    return name === "RESET" ? "RST" : arduino ? `${name} ${arduino}` : name;
  },
);

/**
 * dsPIC30F2010 SPDIP-28 and dsPIC30F4013 PDIP-40 pinouts, checked pin by pin
 * against the datasheets' pin diagrams: DS70118J (dsPIC30F2010, 28-pin SDIP)
 * and DS70138G (dsPIC30F3014/4013, 40-pin PDIP). Functions are abridged to
 * the port and one main function.
 */
const DSPIC30F2010_DIP = [
  "MCLR",
  "RB0/AN0",
  "RB1/AN1",
  "RB2/AN2",
  "RB3/AN3",
  "RB4/AN4",
  "RB5/AN5",
  "VSS",
  "OSC1",
  "RC15/OSC2",
  "RC13/U1ATX",
  "RC14/U1ARX",
  "VDD",
  "RD1/INT2",
  "RD0/INT1",
  "RE8/INT0",
  "RF3/SCL",
  "RF2/SDA",
  "VSS",
  "VDD",
  "RE5/PWM3H",
  "RE4/PWM3L",
  "RE3/PWM2H",
  "RE2/PWM2L",
  "RE1/PWM1H",
  "RE0/PWM1L",
  "AVSS",
  "AVDD",
];
const DSPIC30F4013_DIP = [
  "MCLR",
  ...range(9, (k) => `RB${k}/AN${k}`),
  "VDD",
  "VSS",
  "OSC1",
  "RC15/OSC2",
  "RC13/U1ATX",
  "RC14/U1ARX",
  "RA11/INT0",
  "RD9/INT2",
  "RD3/OC4",
  "VSS",
  "VDD",
  "RD2/OC3",
  "RD8/INT1",
  "RF6/SCK1",
  "RF3/U1TX",
  "RF2/U1RX",
  "RF5/U2TX",
  "RF4/U2RX",
  "RF1/C1TX",
  "RF0/C1RX",
  "VSS",
  "VDD",
  "RD1/OC2",
  "RD0/OC1",
  ...range(4, (k) => `RB${12 - k}/AN${12 - k}`),
  "AVSS",
  "AVDD",
];

/** dsPIC port pins (engine order: ports in order, bits ascending); RBn is ANn. */
const dspicPins = (ports: [string, number[]][]): ChipPin[] =>
  ports.flatMap(([port, bits]) =>
    bits.map((b) => ({
      name: `R${port}${b}`,
      kind: "io" as const,
      side: port === "B" ? ("left" as const) : ("right" as const),
    })),
  );
const bits = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k);

/** dsPIC30F2010 port pins (RE0–RE5 are PWM1L/H–PWM3L/H). */
export const DSPIC30F2010_PINS = dspicPins([
  ["B", bits(0, 5)],
  ["C", [13, 14, 15]],
  ["D", [0, 1]],
  ["E", [...bits(0, 5), 8]],
  ["F", [2, 3]],
]);

/** dsPIC30F4013 port pins. */
export const DSPIC30F4013_PINS = dspicPins([
  ["A", [11]],
  ["B", bits(0, 12)],
  ["C", [13, 14, 15]],
  ["D", [...bits(0, 3), 8, 9]],
  ["F", bits(0, 6)],
]);

/** Box text of a package pin: port and main function ("RB0 AN0"). */
const portAndFunction = (fns: string[]) => fns.slice(0, 2).join(" ");
export const DSPIC30F2010_PACKAGE = packagePins(DSPIC30F2010_DIP, DSPIC30F2010_PINS, portAndFunction);
export const DSPIC30F4013_PACKAGE = packagePins(DSPIC30F4013_DIP, DSPIC30F4013_PINS, portAndFunction);

/** Pin spacing of chip boxes, and the x of their pin ends. */
export const BOX_PITCH = 20;
export const BOX_X = 60;

/** Row of the `k`-th of `n` pins on one side, centred on the origin like `boxPins`. */
const rowY = (k: number, n: number) => (k - Math.floor((n - 1) / 2)) * BOX_PITCH;

/**
 * DIP layout of an `n`-pin package: pin 1 at the top left, counter-clockwise
 * (down the left side, then up the right), pins at ±`x`. Returns each pin's offset.
 */
export function dipPins(n: number, x = BOX_X): Pt[] {
  const half = n / 2;
  return Array.from({ length: n }, (_, k): Pt =>
    k < half ? [-x, rowY(k, half)] : [x, rowY(n - 1 - k, half)],
  );
}

/** Text a chip box shows for a pin. */
export const boxText = (p: ChipPin) => p.label ?? p.name.slice(0, 5);

/**
 * Pin x of a DIP package drawn as a box with leads `PIN.lead` long: `BOX_X`,
 * or wider by a grid step per side (the body grows 40 at a time, so pins stay
 * on the grid) until every row's two names, left and right, fit at
 * `PIN.name` with `PIN.gap` at each edge and between them.
 */
export function dipX(pins: ChipPin[]): number {
  const n = pins.length;
  const widest = Math.max(
    ...pins.slice(0, n / 2).map((p, k) => boxText(p).length + boxText(pins[n - 1 - k]).length),
  );
  const need = widest * GLYPH.advance * PIN.name + 3 * PIN.gap;
  let x = BOX_X;
  while (2 * (x - PIN.lead) < need) x += BOX_PITCH;
  return x;
}

/**
 * Box layout: inputs (and the first end of each switch) down the left side,
 * outputs (and the other end) down the right. Returns each pin's offset.
 */
export function boxPins(list: ChipPin[]): Pt[] {
  const seen = new Set<string>();
  const left: number[] = [];
  const right: number[] = [];
  list.forEach((p, i) => {
    const isLeft =
      p.side === "left" ||
      (p.side === undefined && p.kind === "in") ||
      p.kind === "analogIn" ||
      (p.kind === "switch" && !seen.has(p.name.replace(/[AB]$/, "")));
    if (p.kind === "switch") seen.add(p.name.replace(/[AB]$/, ""));
    (isLeft ? left : right).push(i);
  });
  const out: Pt[] = new Array(list.length);
  const place = (side: number[], x: number) =>
    side.forEach((pin, k) => (out[pin] = [x, rowY(k, side.length)]));
  place(left, -BOX_X);
  place(right, BOX_X);
  return out;
}
