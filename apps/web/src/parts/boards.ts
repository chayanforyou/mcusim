/**
 * Microcontroller boards (Arduino-compatible ATmega328P boards, STM32 Blue
 * Pill, Black Pill and Nucleo-F446RE, ESP8266 NodeMCU, D1 mini, ESP-01 and ESP-01S, ESP32
 * DevKit): header pins at
 * their real positions.
 *
 * Positions are given in mils (0.001") from the board's bottom-left corner,
 * as in the boards' published drawings, and converted to canvas units at
 * true scale: the 0.1" header pitch is one grid step (20 units). A pin that
 * sits off the 0.1" grid on the real board is moved onto it (noted below).
 * Each header pad gets a lead out of the board's nearest edge (`leadsOut`):
 * the part's pin is the lead's outer end.
 */
import type { Pt } from "@/editor/geometry";
import { PIN } from "./outline";

/**
 * What a header pin carries: a port pin (`D0`–`D13`, `A0`–`A7`), `AREF`,
 * the board's supply rail `VCC` (5V pin), `3V3`, `GND`, or a pin that is
 * not modelled (`VIN`, `RESET`, `NC`).
 */
export type Signal = string;
/** A header pin's printed name and what it carries. */
type Named = [name: string, signal: Signal];

export interface BoardPin {
  name: string;
  signal: Signal;
  /** The part's pin: the end of the pad's lead outside the board (the pad itself if it has none). */
  at: Pt;
  /** The header pad on the board, when a lead takes the pin out of the board. */
  pad?: Pt;
}

export interface Board {
  /** Engine chip: the ATmega328P DIP or TQFP package (with ADC6, ADC7), or an STM32. */
  chip: string;
  /** Board size, mils. */
  width: number;
  height: number;
  /** Canvas position of the board's bottom-left corner, as (ox, oy): x = mils/5 − ox, y = oy − mils/5. */
  origin: Pt;
  pins: BoardPin[];
}

/** Mils → canvas units for a board whose origin sits at (ox, oy) units. */
const mils =
  (ox: number, oy: number) =>
  (x: number, y: number): Pt => [x / 5 - ox, oy - y / 5];

const range = (n: number) => Array.from({ length: n }, (_, k) => k);

/** Where a pad's lead leaves the board; null keeps the pin on its pad. */
export type Exit = "up" | "down" | "left" | "right" | null;
const GRID = 20;

/**
 * Bring every header pad out of the board: a straight lead from the pad
 * through the edge `exit` picks (default: the nearer of the top and bottom
 * edges), ending `PIN.lead` past the outline, rounded outward onto the grid
 * (the outlines are not all on it, so a lead's outside part is 20–30 units).
 */
function leadsOut(
  board: Board,
  exit: (pad: Pt) => Exit = ([, y]) => (y < board.origin[1] - board.height / 10 ? "up" : "down"),
): Board {
  const [ox, oy] = board.origin;
  const [x0, y0, x1, y1] = [-ox, oy - board.height / 5, board.width / 5 - ox, oy];
  const out = (edge: number, dir: 1 | -1) =>
    (dir > 0 ? Math.ceil : Math.floor)((edge + dir * PIN.lead) / GRID) * GRID;
  const end = ([x, y]: Pt, e: Exit): Pt | null => {
    switch (e) {
      case "up":
        return [x, out(y0, -1)];
      case "down":
        return [x, out(y1, 1)];
      case "left":
        return [out(x0, -1), y];
      case "right":
        return [out(x1, 1), y];
      default:
        return null;
    }
  };
  return {
    ...board,
    pins: board.pins.map((q) => {
      const at = end(q.at, exit(q.at));
      return at ? { ...q, at, pad: q.at } : q;
    }),
  };
}

// ---------------------------------------------------------------- Uno R3
// Header order checked against Arduino's A000066 full pinout.
// 2.7" × 2.1". The 10-pin header (SCL…D8) really starts 0.06" off the grid
// (D8 at 1.74", 0.16" from D7); it is drawn at 1.70" so pins stay on the grid.
const unoPoint = mils(280, 200);
const UNO_TOP = 2000;
const UNO_BOTTOM = 100;
export const UNO: Board = leadsOut({
  chip: "atmega328p",
  origin: [280, 200],
  width: 2700,
  height: 2100,
  // The first 24 pins keep the order of earlier versions of the part.
  pins: [
    ...range(8).map((k) => ({ name: `D${k}`, signal: `D${k}`, at: unoPoint(2600 - 100 * k, UNO_TOP) })),
    ...range(6).map((k) => ({
      name: `D${k + 8}`,
      signal: `D${k + 8}`,
      at: unoPoint(1700 - 100 * k, UNO_TOP),
    })),
    ...range(6).map((k) => ({ name: `A${k}`, signal: `A${k}`, at: unoPoint(1900 + 100 * k, UNO_BOTTOM) })),
    { name: "AREF", signal: "AREF", at: unoPoint(1000, UNO_TOP) },
    { name: "5V", signal: "VCC", at: unoPoint(1400, UNO_BOTTOM) },
    { name: "GND", signal: "GND", at: unoPoint(1100, UNO_TOP) },
    { name: "GND", signal: "GND", at: unoPoint(1500, UNO_BOTTOM) },
    { name: "IOREF", signal: "VCC", at: unoPoint(1100, UNO_BOTTOM) },
    { name: "RESET", signal: "RESET", at: unoPoint(1200, UNO_BOTTOM) },
    { name: "3.3V", signal: "3V3", at: unoPoint(1300, UNO_BOTTOM) },
    { name: "VIN", signal: "VIN", at: unoPoint(1700, UNO_BOTTOM) },
    { name: "GND", signal: "GND", at: unoPoint(1600, UNO_BOTTOM) },
    { name: "SCL", signal: "A5", at: unoPoint(800, UNO_TOP) },
    { name: "SDA", signal: "A4", at: unoPoint(900, UNO_TOP) },
  ],
});

// ---------------------------------------------------------------- Nano
// 1.7" × 0.73", USB at the left; two 15-pin rows 0.6" apart (top view).
// Header order checked against Arduino's Nano full pinout (2021-06-30).
const nano = mils(170, 73);
const NANO_TOP = 665;
const NANO_BOTTOM = 65;
const NANO_TOP_ROW = [
  "D12",
  "D11",
  "D10",
  "D9",
  "D8",
  "D7",
  "D6",
  "D5",
  "D4",
  "D3",
  "D2",
  "GND",
  "RESET",
  "D0",
  "D1",
];
const NANO_BOTTOM_ROW = [
  "D13",
  "3V3",
  "AREF",
  "A0",
  "A1",
  "A2",
  "A3",
  "A4",
  "A5",
  "A6",
  "A7",
  "VCC",
  "RESET",
  "GND",
  "VIN",
];
const nanoName = (s: string) => ({ VCC: "5V", "3V3": "3V3", RESET: "RST", D0: "RX0", D1: "TX1" })[s] ?? s;
export const NANO: Board = leadsOut({
  chip: "atmega328p-au",
  origin: [170, 73],
  width: 1700,
  height: 730,
  pins: [
    ...NANO_TOP_ROW.map((s, k) => [s, k, NANO_TOP] as const),
    ...NANO_BOTTOM_ROW.map((s, k) => [s, k, NANO_BOTTOM] as const),
  ]
    .map(([signal, k, y]) => ({ name: nanoName(signal), signal, at: nano(150 + 100 * k, y) }))
    .sort((a, b) => order(a.signal) - order(b.signal)),
});

// ---------------------------------------------------------------- Pro Mini
// 1.3" × 0.7", FTDI header at the left; two 12-pin rows 0.6" apart. A4–A7
// are the inner holes (positions approximate). Drawn 0.1" longer, with the
// FTDI header 0.05" lower, so its labels fit and its pins stay on the grid.
// Header order checked against SparkFun DEV-11113's graphical datasheet
// (ProMini16MHzv2) and schematic (v14). GRN is DTR (0.1 µF to RESET on the
// board), modelled NC.
const mini = mils(170, 70);
const MINI_TOP = 650;
const MINI_BOTTOM = 50;
const MINI_TOP_ROW = ["VIN", "GND", "RESET", "VCC", "A3", "A2", "A1", "A0", "D13", "D12", "D11", "D10"];
const MINI_BOTTOM_ROW = ["D1", "D0", "RESET", "GND", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9"];
const miniName = (s: string) => ({ VIN: "RAW", RESET: "RST", D0: "RXI", D1: "TXO" })[s] ?? s;
const FTDI = [
  ["GND", "BLK"],
  ["GND", "GND"],
  ["VCC", "VCC"],
  ["D0", "RXI"],
  ["D1", "TXO"],
  ["NC", "GRN"],
] as const;
// The FTDI column leaves by the left edge. A4–A7 keep their inner pads: both
// rows' leads fill the top and bottom edges above and below them, and the
// left edge has one free place, so no clean single-bend route exists.
const MINI_INNER = mini(650, 450)[1];
export const PRO_MINI: Board = leadsOut(
  {
    chip: "atmega328p-au",
    origin: [170, 70],
    width: 1400,
    height: 700,
    pins: [
      ...[
        ...MINI_TOP_ROW.map((s, k) => ({ name: miniName(s), signal: s, at: mini(250 + 100 * k, MINI_TOP) })),
        ...MINI_BOTTOM_ROW.map((s, k) => ({
          name: miniName(s),
          signal: s,
          at: mini(250 + 100 * k, MINI_BOTTOM),
        })),
        ...["A4", "A5", "A6", "A7"].map((s, k) => ({ name: s, signal: s, at: mini(650 + 100 * k, 450) })),
      ].sort((a, b) => order(a.signal) - order(b.signal)),
      ...FTDI.map(([signal, name], k) => ({ name, signal, at: mini(50, 50 + 100 * k) })),
    ],
  },
  ([x, y]) => (x === mini(50, 0)[0] ? "left" : y === MINI_INNER ? null : y < 0 ? "up" : "down"),
);

/** Pin order on the part: D0–D13, A0–A7, AREF, supplies, the rest. */
function order(s: Signal): number {
  const m = /^([DA])(\d+)$/.exec(s);
  if (m) return (m[1] === "D" ? 0 : 20) + Number(m[2]);
  return 40 + ["AREF", "VCC", "3V3", "VIN", "GND", "RESET", "NC"].indexOf(s);
}

/**
 * The engine pin of the ATmega328P that `signal` is wired to, as an index
 * into the engine's pin order (PB0–7, PC0–5, PD0–7, AREF, ADC6, ADC7).
 */
export function mcuPin(signal: Signal): number | null {
  const m = /^([DA])(\d+)$/.exec(signal);
  if (m) {
    const k = Number(m[2]);
    if (m[1] === "D") return k < 8 ? 14 + k : k - 8;
    return k < 6 ? 8 + k : 23 + (k - 6);
  }
  return signal === "AREF" ? 22 : null;
}

/** Engine pin names in order (for messages and currents). */
export const MCU_PIN_NAMES = [
  ...range(8).map((k) => `PB${k}`),
  ...range(6).map((k) => `PC${k}`),
  ...range(8).map((k) => `PD${k}`),
  "AREF",
  "ADC6",
  "ADC7",
];

// ---------------------------------------------------------------- STM32 boards
// Header order: stm32-base.org Blue Pill header lists and board photo
// (de-facto, no maker documentation), WeAct STM32F4x1 pinout diagram (Black
// Pill). Two 20-pin rows 0.6" apart, both with pin 1 (VBAT, 3.3) at the
// 4-pin SWD header, which sits at the end away from the USB connector;
// PILL_TOP_ROW lists that row from pin 20 (B12, USB end). Drawn 2.2" × 0.9" (Blue Pill 53 × 22.9 mm, Black Pill
// 53 × 20.9 mm) so the SWD header sits on the 0.1" grid at the edge.
const pill = mils(230, 90);
const PILL_TOP = 750;
const PILL_BOTTOM = 150;
/** Silkscreen name of a signal: "PB12" → "B12". */
const pillName = (s: string) =>
  ({ "3V3": "3.3", GND: "G", VBAT: "VB", RESET: "R", PA13: "DIO", PA14: "CLK" })[s] ?? s.replace(/^P/, "");
function pillBoard(chip: string, top: string[], bottom: string[]): Board {
  const row = (signals: string[], y: number, mirror = false) =>
    signals.map((signal, k) => ({
      name: pillName(signal),
      signal,
      at: pill(250 + 100 * (mirror ? signals.length - 1 - k : k), y),
    }));
  // The SWD header leaves by the left edge.
  return leadsOut(
    {
      chip,
      origin: [230, 90],
      width: 2200,
      height: 900,
      pins: [
        ...row(top, PILL_TOP, true),
        ...row(bottom, PILL_BOTTOM),
        ...["3V3", "PA13", "PA14", "GND"].map((signal, k) => ({
          name: pillName(signal),
          signal,
          at: pill(50, 550 - 100 * k),
        })),
      ],
    },
    ([x, y]) => (x === pill(50, 0)[0] ? "left" : y < 0 ? "up" : "down"),
  );
}
const PILL_TOP_ROW = [
  "PB12",
  "PB13",
  "PB14",
  "PB15",
  "PA8",
  "PA9",
  "PA10",
  "PA11",
  "PA12",
  "PA15",
  "PB3",
  "PB4",
  "PB5",
  "PB6",
  "PB7",
  "PB8",
  "PB9",
  "5V",
  "GND",
  "3V3",
];
/** STM32F103C8 "Blue Pill": 8 MHz crystal, LED on PC13 (to 3.3 V). */
export const BLUE_PILL = pillBoard("STM32F103C8", PILL_TOP_ROW, [
  "VBAT",
  "PC13",
  "PC14",
  "PC15",
  "PA0",
  "PA1",
  "PA2",
  "PA3",
  "PA4",
  "PA5",
  "PA6",
  "PA7",
  "PB0",
  "PB1",
  "PB10",
  "PB11",
  "RESET",
  "3V3",
  "GND",
  "GND",
]);
/** STM32F401CC "Black Pill" (WeAct): 25 MHz crystal, LED on PC13 (to 3.3 V). */
export const BLACK_PILL = pillBoard("STM32F401CC", PILL_TOP_ROW, [
  "VBAT",
  "PC13",
  "PC14",
  "PC15",
  "RESET",
  "PA0",
  "PA1",
  "PA2",
  "PA3",
  "PA4",
  "PA5",
  "PA6",
  "PA7",
  "PB0",
  "PB1",
  "PB2",
  "PB10",
  "3V3",
  "GND",
  "5V",
]);

// ---------------------------------------------------------------- Nucleo-64
/**
 * NUCLEO-F446RE (ST's MB1136), after UM1724 Rev 17 figure 3; signals from
 * its table 19. By the owner's choice only the target part with its four
 * ARDUINO connectors: neither the ST-LINK part above the break-off slots
 * nor the ST morpho headers at the sides (so the pins found there alone,
 * such as PC13 or PC2, have no terminal), which makes it 2.16" × 2.26". The
 * right-hand connectors are moved onto the 0.1" grid of the others (D8–D15
 * by 0.04"). As shipped, D0 and D1 go to the ST-LINK's serial port (solder
 * bridges SB13, SB14) and not to the connector (SB62, SB63 open); here they
 * are on the connector.
 */
const nucleo = mils(226, 238);
/** Height (mils from the bottom edge) of connector row `k`, 0 to 18. */
const nucleoRow = (k: number) => 1990 - 100 * k;
/** The left connectors, from row 4: CN6 (power), a gap, CN8 (analog). */
const NUCLEO_LEFT: (Named | null)[] = [
  ["NC", "NC"],
  ["IOREF", "3V3"],
  ["RESET", "RESET"],
  ["3V3", "3V3"],
  ["5V", "5V"],
  ["GND", "GND"],
  ["GND", "GND"],
  ["VIN", "VIN"],
  null,
  ["A0", "PA0"],
  ["A1", "PA1"],
  ["A2", "PA4"],
  ["A3", "PB0"],
  ["A4", "PC1"],
  ["A5", "PC0"],
];
/** The right connectors, from row 0: CN5, a gap, CN9. */
const NUCLEO_RIGHT: (Named | null)[] = [
  ["D15", "PB8"],
  ["D14", "PB9"],
  ["AREF", "NC"],
  ["GND", "GND"],
  ["D13", "PA5"],
  ["D12", "PA6"],
  ["D11", "PA7"],
  ["D10", "PB6"],
  ["D9", "PC7"],
  ["D8", "PA9"],
  null,
  ["D7", "PA8"],
  ["D6", "PB10"],
  ["D5", "PB4"],
  ["D4", "PB5"],
  ["D3", "PB3"],
  ["D2", "PA10"],
  ["D1", "PA2"],
  ["D0", "PA3"],
];
export const NUCLEO_F446: Board = leadsOut(
  {
    chip: "STM32F446RE",
    origin: [226, 238],
    width: 2160,
    height: 2260,
    pins: (
      [
        [NUCLEO_LEFT, 130, 4],
        [NUCLEO_RIGHT, 2030, 0],
      ] as const
    ).flatMap(([list, x, row]) =>
      list.flatMap((q, k) => (q ? [{ name: q[0], signal: q[1], at: nucleo(x, nucleoRow(row + k)) }] : [])),
    ),
  },
  ([x]) => (x < 0 ? "left" : "right"),
);

// ---------------------------------------------------------------- CH32V003 EVT
/**
 * WCH's CH32V003F4P6 evaluation board (CH32V003F4P6-R0-1v1): USB at the
 * top, headers P1 and P2 (2 × 7) at the sides, the free LEDs' header P4
 * above P2. Pins read off the board's photo and its schematic (openwch
 * GitHub, SCHPCB). Not to scale: the headers' rows are drawn 0.2" apart and
 * their inner columns half a row lower, so that every pin gets its own
 * lead. The board carries PA1 and PA2 to the 24 MHz crystal and leaves R5
 * and R4, which would join them to P1, empty; here P1 has them. NRST is
 * PD7, the chip's reset input as it leaves the factory.
 */
const evtPoint = mils(200, 230);
/** Rows of a header from the top: outer (even) and inner pins, "name" or "name=signal". */
const evtHeader = (outer: number, inner: number, pins: string) =>
  pins.split(" ").map((pin, k) => {
    const [name, signal = name] = pin.split("=");
    return { name, signal, at: evtPoint(k % 2 ? inner : outer, 1650 - 100 * k) };
  });
export const CH32V003_EVT: Board = leadsOut(
  {
    chip: "CH32V003F4P6",
    origin: [200, 230],
    width: 2000,
    height: 2350,
    pins: [
      ...evtHeader(250, 350, "VCC=3V3 VCC=3V3 PD4 PD5 PD6 NRST=RESET PA1 PA2 PD0 PC0 GND GND GND GND"),
      // P2's odd pins are the inner ones, on the left.
      ...evtHeader(1750, 1650, "VCC=3V3 VCC=3V3 GND GND PD1 PD3 PC7 PD2 PC5 PC6 PC3 PC4 PC1 PC2"),
      { name: "LED1", signal: "LED1", at: evtPoint(1650, 1750) },
      { name: "LED2", signal: "LED2", at: evtPoint(1750, 1850) },
    ],
  },
  ([x]) => (x < 0 ? "left" : "right"),
);

/**
 * PY32F002A engine pins: the TSSOP-20 port pins in package order (pins 2–19;
 * pin 5 is PB6, pin 10 PF2), as the `stm32` crate lists them.
 */
export const PY32F002A_PIN_NAMES =
  "PA13 PA14 PB3 PB6 PA6 PA5 PF0 PF1 PF2 PA0 PA1 PA2 PA3 PA4 PA7 PB0 PB2 PB1".split(" ");

/** PY32F002AL15S (SOP-8) engine pins: the first pad of package pins 2–7. */
export const PY32F002AL15S_PIN_NAMES = "PA4 PA3 PA14 PA13 PA2 PA1".split(" ");

/**
 * CH32V003 engine pins, by package: the port pins in package order, as the
 * `stm32` crate lists them. PD7 is not among them (it is NRST); two pins of
 * the SOP-8 carry several port pins at once.
 */
const CH32V003_PIN_NAMES: Record<string, string[]> = {
  CH32V003F4P6: "PD4 PD5 PD6 PA1 PA2 PD0 PC0 PC1 PC2 PC3 PC4 PC5 PC6 PC7 PD1 PD2 PD3".split(" "),
  CH32V003A4M6: "PC1 PC2 PC3 PC4 PC6 PC7 PD1 PD4 PD5 PD6 PA1 PA2 PC0".split(" "),
  CH32V003J4M6: "PD6/PA1 PA2 PC1 PC2 PC4 PD4/PD5/PD1".split(" "),
};

/** STM32 engine pins in order: PA0–15, PB0–15 (no PB11 on the F4s), PC13–15 (F446RE: PC0–15, PD2, PH0, PH1); the PY32s' and CH32s' own lists. */
export function stm32PinNames(chip: string): string[] {
  const ch32 = CH32V003_PIN_NAMES[chip.toUpperCase()];
  if (ch32) return ch32;
  if (/^PY32F002AL15S/i.test(chip)) return PY32F002AL15S_PIN_NAMES;
  if (/^PY32/i.test(chip)) return PY32F002A_PIN_NAMES;
  const f4 = chip.toUpperCase().startsWith("STM32F4");
  return [
    ...range(16).map((k) => `PA${k}`),
    ...range(16)
      .filter((k) => !f4 || k !== 11)
      .map((k) => `PB${k}`),
    ...(/^STM32F446/i.test(chip)
      ? [...range(16).map((k) => `PC${k}`), "PD2", "PH0", "PH1"]
      : [13, 14, 15].map((k) => `PC${k}`)),
  ];
}

// ---------------------------------------------------------------- ESP8266 boards
// Drawn with the USB connector on the left and the ESP-12 antenna on the
// right; rows 0.9" apart. Pin rows checked against the nodemcu-devkit-v1.0
// NODEMCU_DEVKIT_V1.0_PINMAP and the wemos.cc D1 mini v4.0.0 pin diagram. Signals: `GPIOn` reach the chip, A0
// its ADC input (through the board's divider, see registry.ts); EN, RST,
// VIN and the flash pins (NC) are not modelled.
function espBoard(
  origin: Pt,
  width: number,
  x0: number,
  top: Named[],
  bottom: Named[],
  chip = "ESP8266",
): Board {
  const at = mils(origin[0], origin[1]);
  const row = (pins: Named[], y: number) =>
    pins.map(([name, signal], k) => ({ name, signal, at: at(x0 + 100 * k, y) }));
  return leadsOut({ chip, origin, width, height: 1000, pins: [...row(top, 950), ...row(bottom, 50)] });
}
/** NodeMCU v2 (Amica, ESP-12E): 1.9" × 1.0", 15-pin rows; LEDs on GPIO2 and GPIO16. */
export const NODEMCU = espBoard(
  [190, 110],
  1900,
  250,
  [
    ["VIN", "VIN"],
    ["G", "GND"],
    ["RST", "RST"],
    ["EN", "EN"],
    ["3V", "3V3"],
    ["G", "GND"],
    ["CLK", "NC"],
    ["SD0", "NC"],
    ["CMD", "NC"],
    ["SD1", "NC"],
    ["SD2", "NC"],
    ["SD3", "NC"],
    ["RSV", "NC"],
    ["RSV", "NC"],
    ["A0", "A0"],
  ],
  [
    ["3V", "3V3"],
    ["G", "GND"],
    ["TX", "GPIO1"],
    ["RX", "GPIO3"],
    ["D8", "GPIO15"],
    ["D7", "GPIO13"],
    ["D6", "GPIO12"],
    ["D5", "GPIO14"],
    ["G", "GND"],
    ["3V", "3V3"],
    ["D4", "GPIO2"],
    ["D3", "GPIO0"],
    ["D2", "GPIO4"],
    ["D1", "GPIO5"],
    ["D0", "GPIO16"],
  ],
);
/** Wemos D1 mini: 34.2 × 25.6 mm (drawn 1.35" × 1.0"), 8-pin rows; LED on GPIO2. */
export const D1_MINI = espBoard(
  [140, 110],
  1350,
  200,
  [
    ["3V3", "3V3"],
    ["D8", "GPIO15"],
    ["D7", "GPIO13"],
    ["D6", "GPIO12"],
    ["D5", "GPIO14"],
    ["D0", "GPIO16"],
    ["A0", "A0"],
    ["RST", "RST"],
  ],
  [
    ["5V", "5V"],
    ["G", "GND"],
    ["D4", "GPIO2"],
    ["D3", "GPIO0"],
    ["D2", "GPIO4"],
    ["D1", "GPIO5"],
    ["RX", "GPIO3"],
    ["TX", "GPIO1"],
  ],
);

/**
 * ESP-01 (AI-Thinker) and ESP-01S: 24.8 × 14.3 mm, drawn portrait 0.6" × 1.0"
 * with the antenna at the top. The owner's choice, not the real module: the
 * real board has a 2×4 header (GND GPIO2 GPIO0 RX / TX CH_PD RST VCC;
 * Ai-Thinker ESP-01 V1.2, ESP-01S specification V1.1 §4); this part exposes
 * six terminals in one row along the bottom edge, one step apart:
 * GPIO0 GPIO1 TX RX GPIO2 GPIO3. GPIO1 and TX are one chip pin (U0TXD),
 * RX and GPIO3 another (U0RXD). VCC, GND, CH_PD and RST are not terminals:
 * the module runs from its supply setting, always enabled.
 */
export const ESP01: Board = (() => {
  // Pins one shared lead (20, `PIN.lead`) below the bottom edge.
  const at = mils(10, -20);
  const row: Named[] = [
    ["GPIO0", "GPIO0"],
    ["GPIO1", "GPIO1"],
    ["TX", "GPIO1"],
    ["RX", "GPIO3"],
    ["GPIO2", "GPIO2"],
    ["GPIO3", "GPIO3"],
  ];
  return {
    chip: "ESP8266",
    origin: [10, -20],
    width: 600,
    height: 1000,
    pins: row.map(([name, signal], k) => ({ name, signal, at: at(50 + 100 * k, -100) })),
  };
})();

/** ESP8266 engine pins in order: GPIO0–GPIO16, A0 (TOUT, the ADC input). */
export const ESP8266_PINS = [...range(17).map((k) => `GPIO${k}`), "A0"];

// ---------------------------------------------------------------- ESP32 boards
/**
 * ESP32 DevKit V1 (DOIT, 30 pins, ESP-WROOM-32): about 52 × 28 mm (drawn
 * 2.05" × 1.0", rows 0.9" apart; assumed: recalled, not measured), drawn
 * USB left and antenna right. The row along the top is the left header of
 * the usual antenna-up drawing (VIN…EN), the bottom row the right header
 * (3V3…D23). Blue LED on GPIO2 (to ground); BOOT button on GPIO0. Header
 * order de-facto: Random Nerd Tutorials' and Last Minute Engineers' 30-pin
 * pinouts agree (DOIT publishes none); not the 38-pin Espressif DevKitC.
 */
export const ESP32_DEVKIT = espBoard(
  [210, 110],
  2050,
  250,
  [
    ["VIN", "VIN"],
    ["GND", "GND"],
    ["D13", "GPIO13"],
    ["D12", "GPIO12"],
    ["D14", "GPIO14"],
    ["D27", "GPIO27"],
    ["D26", "GPIO26"],
    ["D25", "GPIO25"],
    ["D33", "GPIO33"],
    ["D32", "GPIO32"],
    ["D35", "GPIO35"],
    ["D34", "GPIO34"],
    ["VN", "GPIO39"],
    ["VP", "GPIO36"],
    ["EN", "EN"],
  ],
  [
    ["3V3", "3V3"],
    ["GND", "GND"],
    ["D15", "GPIO15"],
    ["D2", "GPIO2"],
    ["D4", "GPIO4"],
    ["RX2", "GPIO16"],
    ["TX2", "GPIO17"],
    ["D5", "GPIO5"],
    ["D18", "GPIO18"],
    ["D19", "GPIO19"],
    ["D21", "GPIO21"],
    ["RX0", "GPIO3"],
    ["TX0", "GPIO1"],
    ["D22", "GPIO22"],
    ["D23", "GPIO23"],
  ],
  "ESP32",
);
/** ESP32 engine pins in order: GPIO0–39 (pin n is GPIOn). */
export const ESP32_PINS = range(40).map((k) => `GPIO${k}`);
