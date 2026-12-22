/**
 * The chip picker's index: every IC, module controller and microcontroller
 * the registry can place, derived from `CATALOG`, `PARTS`, the model presets
 * and the device tables (no second list of chips), plus its search.
 */
import type { Part } from "@/editor/model";
import {
  BLACK_PILL,
  CH32V003_EVT,
  NUCLEO_F446,
  BLUE_PILL,
  D1_MINI,
  ESP01,
  ESP32_DEVKIT,
  NANO,
  MCU_PIN_NAMES,
  mcuPin,
  NODEMCU,
  PRO_MINI,
  UNO,
  type Board,
} from "./boards";
import {
  CH32V003,
  type Ch32Kind,
  PY32F002A_TSSOP20,
  PY32F002AL15S_SOP8,
  STC8G1K08A_DIP,
  STM8S003_TSSOP20,
} from "./chips";
import { PRESETS, type ModelFamily } from "./models";
import { PIC_DEVICES } from "./picDevices";
import {
  CATALOG,
  PARTS,
  defaultParams,
  firmwareInfo,
  pinNamesOf,
  type PartKind,
  type Placing,
} from "./registry";

/** Picker groups, in display order. */
export const CHIP_FAMILIES = [
  "Logic 74xx",
  "Logic 40xx",
  "Logic (generic)",
  "Analog",
  "Mixed signal",
  "Drivers",
  "Displays & modules",
  "Sensors",
  "AVR",
  "PIC",
  "dsPIC",
  "STC",
  "STM8",
  "STM32",
  "PY32",
  "CH32",
  "ESP",
] as const;
export type ChipFamily = (typeof CHIP_FAMILIES)[number];

export interface ChipPinRow {
  number: number;
  name: string;
  /** Other functions of the pin, where the registry knows them. */
  functions: string[];
}

export interface ChipEntry {
  /** Unique: kind and model. */
  id: string;
  /** Type number or name. */
  name: string;
  family: ChipFamily;
  description: string;
  placing: Placing;
  /**
   * "package": real package pins (pin 1 first), numbered; "symbol": the
   * placed symbol's pins in order, without numbers (they are not package pins).
   */
  pinSource: "package" | "symbol";
  /** The document and package a "package" list follows, where it is not the MCU's own. */
  pinDoc?: string;
  pins: ChipPinRow[];
  /** Microcontrollers: memory and chip facts ("Flash: 32 KB"). */
  facts: string[];
  /** Microcontrollers: peripherals the pin functions show. */
  peripherals: string[];
  keywords: string;
  /** Normalised type numbers it answers to, best first; `alt` from keywords. */
  aliases: string[];
  alt: string[];
}

/** Families of the catalog's chip kinds (other kinds are not chips, or come from presets below). */
const KIND_FAMILY: Partial<Record<PartKind, ChipFamily>> = {
  gate: "Logic (generic)",
  inAmp: "Analog",
  sampleHold: "Analog",
  vco: "Analog",
  tl431: "Analog",
  tristate: "Logic (generic)",
  adc: "Mixed signal",
  dac: "Mixed signal",
  aswitch: "Mixed signal",
  ir2104: "Drivers",
  ir2110: "Drivers",
  tlp250: "Drivers",
  uln: "Drivers",
  opto: "Drivers",
  ssr: "Drivers",
  lcd: "Displays & modules",
  glcd: "Displays & modules",
  oled: "Displays & modules",
  tft: "Displays & modules",
  max7219: "Displays & modules",
  rtc: "Displays & modules",
  lm35: "Sensors",
  dht: "Sensors",
  hcsr04: "Sensors",
  pir: "Sensors",
  gasSensor: "Sensors",
  arduinoUno: "AVR",
  arduinoNano: "AVR",
  arduinoProMini: "AVR",
  atmega328p: "AVR",
  picmid: "PIC",
  dspic30f2010: "dsPIC",
  stc8g1k08a: "STC",
  stm8s003f3p6: "STM8",
  py32f002a: "PY32",
  py32f002al15s: "PY32",
  ch32v003f4p6: "CH32",
  ch32v003a4m6: "CH32",
  ch32v003j4m6: "CH32",
  dspic30f4013: "dsPIC",
  bluePill: "STM32",
  blackPill: "STM32",
  nucleoF446: "STM32",
  ch32v003evt: "CH32",
  nodemcu: "ESP",
  d1mini: "ESP",
  esp01: "ESP",
  esp01s: "ESP",
  esp32devkit: "ESP",
  stm32f103c8: "STM32",
  esp12f: "ESP",
  esp32wroom: "ESP",
};

/** IC model families: one entry per preset. */
const PRESET_KINDS: [PartKind, ModelFamily][] = [
  ["opamp", "opamp"],
  ["comparator", "comparator"],
  ["regulator", "regulator"],
  ["timer555", "timer555"],
];

/** Boards whose header pins carry another signal name (SCL is A5, D1 is GPIO5). */
const BOARDS: Partial<Record<PartKind, Board>> = {
  arduinoUno: UNO,
  arduinoNano: NANO,
  arduinoProMini: PRO_MINI,
  bluePill: BLUE_PILL,
  blackPill: BLACK_PILL,
  nucleoF446: NUCLEO_F446,
  ch32v003evt: CH32V003_EVT,
  nodemcu: NODEMCU,
  d1mini: D1_MINI,
  esp01: ESP01,
  esp01s: ESP01,
  esp32devkit: ESP32_DEVKIT,
};

/**
 * A microcontroller's pin in words: on a board by its header name and the chip's own, "D1 (PD1)", on
 * a bare chip with its number, "PD1, pin 3". `k`: pin index of the part.
 */
export function mcuPinTitle(part: Part, k: number): string {
  const name = pinNamesOf(part)?.[k]?.trim() ?? `pin ${k + 1}`;
  const board = BOARDS[part.kind];
  if (board) {
    const wired = board.pins[k]?.signal;
    // The Arduinos' header names are not the ATmega328P's.
    const pin = wired && /^atmega328p/i.test(board.chip) ? mcuPin(wired) : null;
    const signal = pin === null ? wired : MCU_PIN_NAMES[pin];
    return signal && signal !== name ? `${name} (${signal})` : name;
  }
  // Older files draw some chips by port, not by package pin.
  return part.pinout === "ports" ? name : `${name}, pin ${k + 1}`;
}

/** Lower case, letters and digits only: "74HC-595 N" → "74hc595n". */
export const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Type-number forms a chip answers to: "74HC595" → 74hc595, 74595, hc595, 595. */
export function typeAliases(name: string): string[] {
  const n = normalize(name);
  const out = [n];
  const ttl = /^74([a-z]*)(\d+)$/.exec(n);
  if (ttl) out.push(`74${ttl[2]}`, ...(ttl[1] ? [`${ttl[1]}${ttl[2]}`] : []), ttl[2]);
  const cmos = /^cd(4\d{3,})$/.exec(n);
  if (cmos) out.push(cmos[1]);
  return [...new Set(out)].filter((a) => a.length >= 2);
}

/** A new part of the entry's kind and model, as placing it would make. */
export const previewPart = (e: { placing: Placing }): Part => ({
  id: "U1",
  kind: e.placing.kind,
  at: [0, 0],
  rot: 0,
  params: defaultParams(e.placing.kind),
  model: e.placing.model,
});

/** Peripherals shown by pin names and functions. */
const PERIPHERALS: [string, RegExp][] = [
  // AN pins may feed an ADC or only comparators (PIC16F628): named for what the pin shows.
  ["Analog inputs", /^(AI?N\d+|A\d+|ADC\d+|ADC_IN\d+)$/],
  ["CCP / PWM", /^(CCP\d|P1[A-D]|TIM\d+_CH\dN?)$/],
  ["UART", /^(TX\d?|RX\d?|U\d?TXD?|U\d?RXD?|TXD|RXD|US?ART\d_(TX|RX))$/],
  ["I2C", /^(I2C\d?_)?(SDA|SCL)$/],
  ["SPI", /^(SPI\d?_)?(SCK|SDI|SDO|MOSI|MISO)$/],
  ["Comparator", /^(C\d?IN\d?[+-]?|CIN[+-])$/],
  ["Timer clock input", /^T\dCKI$/],
  ["External interrupt", /^INT\d?$/],
];

function peripheralsOf(pins: ChipPinRow[]): string[] {
  const names = pins.flatMap((q) => [q.name, ...q.functions]);
  return PERIPHERALS.flatMap(([label, re]) => {
    const n = new Set(names.filter((s) => re.test(s))).size;
    return n ? [label === "Analog inputs" ? `${label} (${n})` : label] : [];
  });
}

const bytes = (b: number) => (b >= 1 << 20 ? `${b / (1 << 20)} MB` : `${b / 1024} KB`);

/** Symbol pins of the part, with the board's signal where it differs from the header name. */
function symbolPins(part: Part): ChipPinRow[] {
  const board = BOARDS[part.kind];
  return (pinNamesOf(part) ?? []).map((name, k) => {
    const signal = board?.pins[k]?.signal;
    return { number: k + 1, name: name.trim(), functions: signal && signal !== name ? [signal] : [] };
  });
}

/**
 * Parts whose symbol pins are, in order, pin 1… of one dominant package, as
 * checked against the maker's datasheet (pinouts.test.ts).
 */
const PACKAGE_ORDER: Partial<Record<PartKind, string>> = {
  timer555: "TI SLFS022K, DIP-8",
  ir2104: "Infineon/IR PD60046-O, DIP-8",
  lm35: "TI SNIS159H, TO-92",
};

/** Package pins from their "/"-joined functions, pin 1 first. */
const packageRows = (pkg: string[]): ChipPinRow[] =>
  pkg.map((text, k) => {
    const [name, ...functions] = text.split("/");
    return { number: k + 1, name, functions };
  });

interface Seed {
  name: string;
  family: ChipFamily;
  description: string;
  placing: Placing;
  keywords?: string;
}

function entry({ name, family, description, placing, keywords = "" }: Seed): ChipEntry {
  const part = previewPart({ placing });
  const def = PARTS[placing.kind];
  const facts: string[] = [];
  let pins = symbolPins(part);
  // Microcontrollers are drawn as their package: the symbol's pins are the package's.
  const pinDoc = PACKAGE_ORDER[placing.kind];
  let pinSource: ChipEntry["pinSource"] = def.portsLayout || pinDoc ? "package" : "symbol";
  let mcu = "";
  if (placing.kind === "picmid") {
    const d = PIC_DEVICES.find((x) => x.name === placing.model)!;
    pins = packageRows(d.package);
    pinSource = "package";
    facts.push(`Program memory: ${d.words / 1024}K words (14-bit)`);
    if (d.eeprom) facts.push(`Data EEPROM: ${d.eeprom} bytes`);
  } else if (def.firmware) {
    if (placing.kind === "stc8g1k08a") pins = packageRows(STC8G1K08A_DIP);
    if (placing.kind === "stm8s003f3p6") pins = packageRows(STM8S003_TSSOP20);
    if (placing.kind === "py32f002a") pins = packageRows(PY32F002A_TSSOP20);
    if (placing.kind === "py32f002al15s") pins = packageRows(PY32F002AL15S_SOP8);
    if (placing.kind in CH32V003) pins = packageRows(CH32V003[placing.kind as Ch32Kind]);
    // A loaded program's summary names the MCU on the board ("STM32F103C8").
    mcu = def.summary?.({ ...part, text: "-" }) ?? "";
    if (mcu && mcu !== name) facts.push(`MCU: ${mcu}`);
    const fw = firmwareInfo(def, part)!;
    facts.push(`Flash: ${bytes(fw.flash * (fw.scale ?? 1))}`);
  }
  const alt = keywords
    .split(/\s+/)
    .filter((w) => /\d/.test(w) && /[a-z]/i.test(w))
    .map(normalize);
  return {
    id: `${placing.kind}:${placing.model ?? ""}`,
    name,
    family,
    description,
    placing,
    pinSource,
    ...(pinDoc ? { pinDoc } : {}),
    pins,
    facts,
    peripherals: def.firmware ? peripheralsOf(pins) : [],
    keywords,
    aliases: [...new Set([...typeAliases(name), ...(placing.model ? [normalize(placing.model)] : [])])],
    alt: [...new Set([...(mcu ? [normalize(mcu)] : []), ...alt])],
  };
}

const logicFamily = (name: string): ChipFamily =>
  name.startsWith("74") ? "Logic 74xx" : /^CD4/.test(name) ? "Logic 40xx" : "Logic (generic)";

function build(): ChipEntry[] {
  const seeds: Seed[] = [];
  for (const item of CATALOG.flatMap((g) => g.items)) {
    if (!item.kind) continue;
    if (item.kind === "chip") {
      // Logic chips: "74HC00 Quad 2-input NAND" → name and description.
      const model = item.model!;
      const title = item.name.slice(model.length + 1);
      // Generic blocks ("dff") are named by what they are.
      const name = /\d/.test(model) ? model : title;
      seeds.push({
        name,
        family: logicFamily(model),
        description: name === model ? title : "Generic logic block",
        placing: { kind: "chip", model },
        keywords: item.keywords,
      });
      continue;
    }
    const family = KIND_FAMILY[item.kind];
    if (!family) continue;
    const pic = item.kind === "picmid" && PIC_DEVICES.find((d) => d.name === item.model);
    seeds.push({
      name: item.name,
      family,
      description:
        item.description ??
        (pic
          ? `PIC microcontroller, ${pic.package.length} pins, ${pic.words / 1024}K words program memory`
          : PARTS[item.kind].label),
      placing: { kind: item.kind, model: item.model },
      keywords: item.keywords,
    });
  }
  // Types a part offers that no catalog item places (EL817, 4N25 ...).
  const seen = new Set(seeds.map((s) => `${s.placing.kind}:${s.placing.model ?? ""}`));
  for (const [kind, family] of Object.entries(KIND_FAMILY) as [PartKind, ChipFamily][]) {
    for (const t of PARTS[kind].types ?? []) {
      if (kind === "gate" || seen.has(`${kind}:${t.name}`)) continue;
      seeds.push({
        name: t.name,
        family,
        description: `${PARTS[kind].label}: ${t.title}`,
        placing: { kind, model: t.name },
      });
    }
  }
  for (const [kind, fam] of PRESET_KINDS) {
    for (const p of PRESETS[fam]) {
      seeds.push({
        name: p.name,
        family: "Analog",
        description: p.note ? `${PARTS[kind].label}, ${p.note}` : PARTS[kind].label,
        placing: { kind, model: p.name },
      });
    }
  }
  return seeds.map(entry);
}

/** Every chip the picker offers. */
export const CHIP_INDEX: ChipEntry[] = build();

export interface ChipFilter {
  /** Only these families (empty or absent: all). */
  families?: readonly ChipFamily[];
  minPins?: number;
  maxPins?: number;
}

/** Strip a trailing package / grade suffix: "74hc595n" → "74hc595", "atmega328pu" stays. */
const withoutSuffix = (q: string) => q.replace(/(\d)[a-z]{1,2}$/, "$1");
/** Strip a maker prefix before a logic number: "sn74hc595" → "74hc595", "hef4011" → "4011". */
const withoutMaker = (q: string) =>
  q.replace(/^(sn|mm|dm|hd)(?=74[a-z]*\d)/, "").replace(/^(hef|mc1?|tc)(?=4\d{3})/, "");

function typeScore(q: string, e: ChipEntry): number {
  const forms: [string, number][] = [
    [q, 100],
    [withoutSuffix(q), 90],
    [withoutMaker(withoutSuffix(q)), 90],
  ];
  let best = 0;
  const lists: [string[], number][] = [
    [e.aliases, 1],
    [e.alt, 0.8],
  ];
  for (const [list, weight] of lists) {
    for (const a of list) {
      for (const [f, exact] of forms) {
        const s = a === f ? exact : a.startsWith(f) ? 70 : f.length >= 3 && a.includes(f) ? 50 : 0;
        best = Math.max(best, s * weight);
      }
    }
  }
  return best;
}

function textScore(words: string[], e: ChipEntry): number {
  const head = `${e.name} ${e.description}`.toLowerCase();
  const hay =
    `${head} ${e.family} ${e.keywords} ${e.peripherals.join(" ")} ${e.facts.join(" ")}`.toLowerCase();
  // "opamp" finds "Op-amp" and "op amp" finds "op-amp".
  const found = (s: string) => (w: string) => s.includes(w) || normalize(s).includes(normalize(w) || w);
  if (!words.every(found(hay))) return 0;
  return words.every(found(head)) ? 40 : 30;
}

/**
 * Entries matching `query` (a type number or words about the function) and
 * `filter`, best first: exact type numbers, then prefixes, then text matches.
 */
export function searchChips(query: string, filter: ChipFilter = {}, index = CHIP_INDEX): ChipEntry[] {
  const { families = [], minPins = 0, maxPins = Infinity } = filter;
  const pool = index.filter(
    (e) =>
      (families.length === 0 || families.includes(e.family)) &&
      e.pins.length >= minPins &&
      e.pins.length <= maxPins,
  );
  const words = query
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (words.length === 0) return pool;
  const q = normalize(query);
  return pool
    .map((e, k) => ({ e, k, s: Math.max(typeScore(q, e), textScore(words, e)) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || a.k - b.k)
    .map((r) => r.e);
}
