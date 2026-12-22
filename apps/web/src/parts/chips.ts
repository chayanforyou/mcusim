/**
 * Digital chips placed as boxes (the "chip" part), mirroring the engine's
 * library in `engine-core/src/digital/library.rs`: same names, same pin
 * order. `chips.test.ts` checks every entry against the engine.
 */
import type { Pt } from "@/editor/geometry";
import {
  ESP32_PINS,
  ESP8266_PINS,
  PY32F002A_PIN_NAMES,
  PY32F002AL15S_PIN_NAMES,
  stm32PinNames,
} from "./boards";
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

/**
 * STC8G1K08A SOP-8 / DIP-8 pinout, checked pin by pin against the STC8G
 * manual's pin diagram and pin table. Each pin's main function first; the
 * further ones are a peripheral's alternative pins ("SCL_2").
 */
export const STC8G1K08A_DIP = [
  "P5.4/ADC4/RST/INT2/T0/T1CLKO/MOSI/CCP2/RXD_3/SCL_2/MCLKO",
  "VCC",
  "P5.5/ADC5/INT3/T1/T0CLKO/SS/ECI/TXD_3/SDA_2/CCP2_3",
  "GND",
  "P3.0/RXD/ADC0/INT4",
  "P3.1/TXD/ADC1/CCP0_2/ECI_3",
  "P3.2/SCL/ADC2/INT0/SCLK/CCP0/RXD_2",
  "P3.3/SDA/ADC3/INT1/MISO/CCP1/TXD_2",
];

/**
 * STM8S003F3P6 TSSOP-20, pin 1 first, checked pin by pin against the pin
 * diagram and table 6 of ST's datasheet DS7147 Rev 10. The most used function
 * first; "_2" marks those an option byte moves to the pin.
 */
export const STM8S003_TSSOP20 = [
  "PD4/TIM2_CH1/BEEP/UART1_CK",
  "PD5/UART1_TX/AIN5",
  "PD6/UART1_RX/AIN6",
  "NRST",
  "PA1/OSCIN",
  "PA2/OSCOUT",
  "VSS",
  "VCAP",
  "VDD",
  "PA3/TIM2_CH3/SPI_NSS_2",
  "PB5/I2C_SDA/TIM1_BKIN_2",
  "PB4/I2C_SCL/ADC_ETR_2",
  "PC3/TIM1_CH3/TLI_2/TIM1_CH1N_2",
  "PC4/TIM1_CH4/CLK_CCO/AIN2/TIM1_CH2N_2",
  "PC5/SPI_SCK/TIM2_CH1_2",
  "PC6/SPI_MOSI/TIM1_CH1_2",
  "PC7/SPI_MISO/TIM1_CH2_2",
  "PD1/SWIM",
  "PD2/AIN3/TIM2_CH3_2",
  "PD3/AIN4/TIM2_CH2/ADC_ETR",
];

/** Engine pins as box pins, in the engine's order. */
const ioPins = (names: string[]): ChipPin[] => names.map((name) => ({ name, kind: "io" }));
/** Box text of a package pin: its last function (the pad name printed on a module, "IO16"). */
const lastFunction = (fns: string[]) => fns[fns.length - 1];

/** STC8G1K08A port pins (engine order). */
export const STC8G1K08A_PINS = ioPins(["P3.0", "P3.1", "P3.2", "P3.3", "P5.4", "P5.5"]);
export const STC8G1K08A_PACKAGE = packagePins(STC8G1K08A_DIP, STC8G1K08A_PINS, portAndFunction);

/** STM8S003F3P6 port pins (engine order). */
export const STM8S003_PINS = ioPins(
  "PD4 PD5 PD6 PA1 PA2 PA3 PB5 PB4 PC3 PC4 PC5 PC6 PC7 PD1 PD2 PD3".split(" "),
);
export const STM8S003_PACKAGE = packagePins(STM8S003_TSSOP20, STM8S003_PINS, portAndFunction);

/**
 * PY32F002A TSSOP-20 (PY32F002AF15P), pin 1 first: the pin names from the
 * datasheet's pin diagram (Rev 0.1), then the ADC channel (Arduino-PY32
 * PeripheralPins.c; assumed to match the datasheet) and the alternate
 * functions of the datasheet's AF table. Pin 5 is PB6 and PF4-BOOT0, pin 10
 * PF2 or NRST (an option byte): the engine models PB6 and PF2.
 */
export const PY32F002A_TSSOP20 = [
  "VSS",
  "PA13/SWDIO/USART1_RX/SPI1_MISO/TIM1_CH2/MCO",
  "PA14/SWCLK/USART1_TX/MCO",
  "PB3/SPI1_SCK/TIM1_CH2/USART1_RTS",
  "PB6/PF4/BOOT0/USART1_TX/TIM1_CH3/I2C_SCL/LPTIM_ETR",
  "PA6/ADC_IN6/SPI1_MISO/TIM1_BKIN/COMP1_OUT/USART1_CK",
  "PA5/ADC_IN5/SPI1_SCK/LPTIM1_ETR/MCO",
  "PF0/OSCIN/USART1_RX/I2C_SDA",
  "PF1/OSCOUT/USART1_TX/SPI1_NSS/I2C_SCL",
  "PF2/NRST/MCO",
  "PA0/ADC_IN0/USART1_CTS/COMP1_OUT/SPI1_MISO/TIM1_CH3/TIM1_CH1N",
  "PA1/ADC_IN1/SPI1_SCK/USART1_RTS/SPI1_MOSI/TIM1_CH4/TIM1_CH2N/MCO",
  "PA2/ADC_IN2/SPI1_MOSI/USART1_TX/COMP2_OUT/SPI1_SCK/I2C_SDA",
  "PA3/ADC_IN3/USART1_RX/SPI1_MOSI/I2C_SCL/TIM1_CH1",
  "PA4/ADC_IN4/SPI1_NSS/USART1_CK",
  "PA7/ADC_IN7/SPI1_MOSI/TIM1_CH1N/COMP2_OUT/USART1_TX/SPI1_MISO/I2C_SDA",
  "PB0/ADC_IN8/SPI1_NSS/TIM1_CH2N/COMP1_OUT",
  "PB2/USART1_RX",
  "PB1/ADC_IN9/TIM1_CH3N",
  "VCC",
];
/** PY32F002A port pins (engine order). */
export const PY32F002A_PINS = ioPins(PY32F002A_PIN_NAMES);
/** Box text: the datasheet's pin name ("PA13-SWD", "PB6/PF4-BOOT0"). */
const PY32_LABEL: Record<string, string> = {
  PA13: "PA13-SWD",
  PA14: "PA14-SWC",
  PB6: "PB6/PF4-BOOT0",
  PF0: "PF0-OSCIN",
  PF1: "PF1-OSCOUT",
  PF2: "PF2-NRST",
};
export const PY32F002A_PACKAGE = packagePins(
  PY32F002A_TSSOP20,
  PY32F002A_PINS,
  ([name]) => PY32_LABEL[name] ?? name,
);

/**
 * PY32F002AL15S SOP-8 (PY32F002AL15S6TU), pin 1 first, checked against the
 * datasheet's pin diagram and table 3-2 (Rev 0.1 and Rev 0.2). Pins 2, 4
 * and 6 bond two pads each (PA4/PA10, PA14/PB3, PA2/PF2-NRST): the engine
 * models the first pad only, so a program must use PA4, PA14 and PA2.
 */
export const PY32F002AL15S_SOP8 = [
  "VCC",
  "PA4/PA10/ADC_IN4/SPI1_NSS/USART1_CK/USART1_RX/TIM1_CH3/I2C_SDA/I2C_SCL",
  "PA3/ADC_IN3/USART1_RX/SPI1_MOSI/I2C_SCL/TIM1_CH1",
  "PA14/SWCLK/PB3/USART1_TX/SPI1_SCK/TIM1_CH2/USART1_RTS/MCO",
  "PA13/SWDIO/USART1_RX/SPI1_MISO/TIM1_CH2/MCO",
  "PA2/PF2/NRST/ADC_IN2/SPI1_MOSI/USART1_TX/COMP2_OUT/SPI1_SCK/I2C_SDA/MCO",
  "PA1/ADC_IN1/SPI1_SCK/USART1_RTS/SPI1_MOSI/TIM1_CH4/TIM1_CH2N/MCO",
  "GND",
];
/** PY32F002AL15S port pins (engine order). */
export const PY32F002AL15S_PINS = ioPins(PY32F002AL15S_PIN_NAMES);
/** Box text: the datasheet's pin name ("PA14-SWC/PB3"). */
const PY32_SOP8_LABEL: Record<string, string> = {
  PA4: "PA4/PA10",
  PA14: "PA14-SWC/PB3",
  PA13: "PA13-SWD",
  PA2: "PA2/PF2-NRST",
};
export const PY32F002AL15S_PACKAGE = packagePins(
  PY32F002AL15S_SOP8,
  PY32F002AL15S_PINS,
  ([name]) => PY32_SOP8_LABEL[name] ?? name,
);

/** What each port pin of the CH32V003 does (datasheet V1.8, table 2-1; "_1" to "_3" by remapping). */
const CH32V003_FUNCTIONS: Record<string, string> = {
  PA1: "ADC_IN1/TIM1_CH2/OPA_N0/OSCI",
  PA2: "ADC_IN0/TIM1_CH2N/OPA_P0/OSCO",
  PC0: "TIM2_CH3/SPI1_NSS_1/USART1_TX_3/TIM1_CH3_1",
  PC1: "I2C1_SDA/SPI1_NSS/TIM2_CH4_1/TIM2_CH1_2/USART1_RX_3",
  PC2: "I2C1_SCL/USART1_RTS/TIM1_BKIN/TIM2_CH2_1",
  PC3: "TIM1_CH3/TIM1_CH1N_1/USART1_CTS_1",
  PC4: "ADC_IN2/TIM1_CH4/MCO/TIM1_CH2N_1/TIM1_CH1_3",
  PC5: "SPI1_SCK/TIM1_ETR/TIM2_CH1_1/I2C1_SCL_2/USART1_CK_3/TIM1_CH3_3",
  PC6: "SPI1_MOSI/TIM1_CH1_1/USART1_CTS_2/I2C1_SDA_2/TIM1_CH3N_3",
  PC7: "SPI1_MISO/TIM1_CH2_1/USART1_RTS_2/TIM2_CH2_3",
  PD0: "TIM1_CH1N/OPA_N1/I2C1_SDA_1/USART1_TX_1",
  PD1: "SWIO/TIM1_CH3N/I2C1_SCL_1/USART1_RX_1",
  PD2: "ADC_IN3/TIM1_CH1/TIM2_CH3_1/TIM1_CH2N_3",
  PD3: "ADC_IN4/TIM2_CH2/USART1_CTS/TIM1_CH4_1",
  PD4: "ADC_IN7/USART1_CK/TIM2_CH1/OPA_OUT/TIM1_CH4_3",
  PD5: "ADC_IN5/USART1_TX/TIM2_CH4_3/USART1_RX_2",
  PD6: "ADC_IN6/USART1_RX/TIM2_CH3_3/USART1_TX_2",
};
/** A CH32V003 package, pin 1 first: "PD6+PA1" is a pin with two port pins. */
const ch32v003 = (pins: string) =>
  pins.split(" ").map((pin) => {
    const pads = pin.split("+");
    // PD7 is the reset input as the chip leaves the factory (option byte RST_MODE).
    if (pin === "NRST") return "NRST/PD7";
    return [...pads, ...pads.flatMap((p) => CH32V003_FUNCTIONS[p] ?? [])].join("/");
  });
/**
 * CH32V003 pinouts, checked pin by pin against the datasheet's pin diagrams
 * and table 2-1 (V1.8): F4P6 TSSOP-20, A4M6 SOP-16, J4M6 SOP-8.
 */
export const CH32V003 = {
  ch32v003f4p6: ch32v003("PD4 PD5 PD6 NRST PA1 PA2 VSS PD0 VDD PC0 PC1 PC2 PC3 PC4 PC5 PC6 PC7 PD1 PD2 PD3"),
  ch32v003a4m6: ch32v003("PC1 PC2 PC3 PC4 PC6 PC7 PD1 PD4 PD5 PD6 NRST PA1 PA2 VSS VDD PC0"),
  ch32v003j4m6: ch32v003("PD6+PA1 VSS PA2 VDD PC1 PC2 PC4 PD4+PD5+PD1"),
};
export type Ch32Kind = keyof typeof CH32V003;
/** Port pins (engine order) and package of a CH32V003 as box pins. */
export const ch32Pins = (kind: Ch32Kind) => CH32_BOXES[kind];
const ch32Box = (kind: Ch32Kind) => {
  const ports = ioPins(stm32PinNames(kind));
  const label = (fns: string[], port?: ChipPin) => (fns[0] === "NRST" ? "PD7-NRST" : (port?.name ?? fns[0]));
  return { ports, pkg: packagePins(CH32V003[kind], ports, label) };
};
const CH32_BOXES: Record<Ch32Kind, { ports: ChipPin[]; pkg: ChipPin[] }> = {
  ch32v003f4p6: ch32Box("ch32v003f4p6"),
  ch32v003a4m6: ch32Box("ch32v003a4m6"),
  ch32v003j4m6: ch32Box("ch32v003j4m6"),
};

/** STM32F103C8 port pins (engine order, `stm32PinNames`). */
export const STM32F103C8_PINS = ioPins(stm32PinNames("STM32F103C8"));
/**
 * STM32F103C8 LQFP-48, pin 1 first (assumed, from memory of ST DS5319's
 * LQFP48 pinout; not checked against the datasheet). Drawn as a two-sided
 * box. Port pins by name; the rest (VBAT, OSC_IN / OSC_OUT, which are PD0 /
 * PD1 with no engine pin, NRST, VSSA, VDDA, VSS, VDD, BOOT0) are not
 * connected (`mcuPackage.ts`).
 */
export const STM32F103C8_PACKAGE = packagePins(
  [
    "VBAT",
    ...[13, 14, 15].map((k) => `PC${k}`),
    "OSC_IN/PD0",
    "OSC_OUT/PD1",
    "NRST",
    "VSSA",
    "VDDA",
    ...range(8, (k) => `PA${k}`),
    "PB0",
    "PB1",
    "PB2/BOOT1",
    "PB10",
    "PB11",
    "VSS",
    "VDD",
    ...range(4, (k) => `PB${k + 12}`),
    ...range(6, (k) => `PA${k + 8}`),
    "VSS",
    "VDD",
    "PA14",
    "PA15",
    ...range(5, (k) => `PB${k + 3}`),
    "BOOT0",
    "PB8",
    "PB9",
    "VSS",
    "VDD",
  ],
  STM32F103C8_PINS,
  ([name]) => name,
);

/** ESP8266 engine pins: GPIO0–GPIO16, A0 (TOUT). */
export const ESP8266_PORTS = ioPins(ESP8266_PINS);
/**
 * ESP-12F (Ai-Thinker) module pads, pad 1 first: 8 down the left, 6 along
 * the bottom, 8 up the right (assumed, from memory of the ESP-12F
 * specification; not checked against it). Drawn as a two-sided box, 11 a
 * side. Pads show the module's names ("IO16"); the ADC pad is the chip's A0
 * (TOUT, 0–1 V). The flash pads (GPIO6–GPIO11) are named as on the NodeMCU
 * header (CMD SD0 SD2 SD3 SD1 CLK) and, like RST, EN (CH_PD), VCC and GND,
 * are not port pins.
 */
export const ESP12F_PACKAGE = packagePins(
  [
    "RST",
    "A0/ADC",
    "CH_PD/EN",
    ...[16, 14, 12, 13].map((k) => `GPIO${k}/IO${k}`),
    "VCC",
    "CMD",
    "SD0",
    "SD2",
    "SD3",
    "SD1",
    "CLK",
    "GND",
    ...[15, 2, 0, 4, 5].map((k) => `GPIO${k}/IO${k}`),
    "GPIO3/RXD",
    "GPIO1/TXD",
  ],
  ESP8266_PORTS,
  lastFunction,
);

/** ESP32 engine pins: GPIO0–GPIO39. */
export const ESP32_PORTS = ioPins(ESP32_PINS);
/**
 * ESP32-WROOM-32 module pads 1–38, pad 1 first: 14 down the left, 10 along
 * the bottom, 14 up the right; the exposed ground pad (39) is left out
 * (assumed, from memory of Espressif's ESP32-WROOM-32 datasheet; not checked
 * against it). Drawn as a two-sided box, 19 a side. Pads show the module's
 * names (SENSOR_VP / VN as on the DevKit, "VP" / "VN"). EN (CHIP_PU, the
 * chip's reset as on the DevKit), 3V3, GND, NC and the flash pads
 * (GPIO6–GPIO11: SD2 SD3 CMD CLK SD0 SD1) are not port pins.
 */
export const ESP32_WROOM_PACKAGE = packagePins(
  [
    "GND",
    "3V3",
    "EN",
    "GPIO36/VP",
    "GPIO39/VN",
    ...[34, 35, 32, 33, 25, 26, 27, 14, 12].map((k) => `GPIO${k}/IO${k}`),
    "GND",
    "GPIO13/IO13",
    "SD2",
    "SD3",
    "CMD",
    "CLK",
    "SD0",
    "SD1",
    ...[15, 2, 0, 4, 16, 17, 5, 18, 19].map((k) => `GPIO${k}/IO${k}`),
    "NC",
    "GPIO21/IO21",
    "GPIO3/RXD0",
    "GPIO1/TXD0",
    "GPIO22/IO22",
    "GPIO23/IO23",
    "GND",
  ],
  ESP32_PORTS,
  lastFunction,
);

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
export const boxText = (pin: ChipPin) => pin.label ?? pin.name.slice(0, 5);

/**
 * Pin x of a DIP package drawn as a box with leads `PIN.lead` long: `BOX_X`,
 * or wider by a grid step per side (the body grows 40 at a time, so pins stay
 * on the grid) until every row's two names, left and right, fit at
 * `PIN.name` with `PIN.gap` at each edge and between them.
 */
export function dipX(pins: ChipPin[]): number {
  const n = pins.length;
  const widest = Math.max(
    ...pins.slice(0, n / 2).map((pin, k) => boxText(pin).length + boxText(pins[n - 1 - k]).length),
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
  list.forEach((pin, i) => {
    const isLeft =
      pin.side === "left" ||
      (pin.side === undefined && pin.kind === "in") ||
      pin.kind === "analogIn" ||
      (pin.kind === "switch" && !seen.has(pin.name.replace(/[AB]$/, "")));
    if (pin.kind === "switch") seen.add(pin.name.replace(/[AB]$/, ""));
    (isLeft ? left : right).push(i);
  });
  const out: Pt[] = new Array(list.length);
  const place = (side: number[], x: number) =>
    side.forEach((pin, k) => (out[pin] = [x, rowY(k, side.length)]));
  place(left, -BOX_X);
  place(right, BOX_X);
  return out;
}
