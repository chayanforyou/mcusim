/**
 * Pattern generator: plays 8-bit words on D0–D7 at a step rate, with a step
 * clock on CLK (engine chip `pattern`). The words are the part's text: hex
 * bytes or binary (`b0101`), separated by spaces, commas or lines.
 */
import { boxPins, type ChipPin } from "./chips";
import type { PartDef } from "./registry";

export const PATTERN_PINS: ChipPin[] = [
  ...Array.from({ length: 8 }, (_, k): ChipPin => ({ name: `D${k}`, kind: "out" })),
  { name: "CLK", kind: "out" },
];

/** Most words (as the engine). */
export const MAX_WORDS = 4096;

/** Words from pattern text, or what is wrong with it (the engine's rules). */
export function parsePattern(text: string): number[] | string {
  const words: number[] = [];
  for (const line of text.split("\n")) {
    for (const token of line.split("#")[0].split(/[\s,]+/)) {
      if (!token) continue;
      const t = token.toLowerCase();
      // One or two hex digits are a hex byte ("0B", "B1"); binary needs its prefix and more digits.
      const shortHex = /^[0-9a-f]{1,2}$/.test(t);
      const bin = shortHex ? null : t.startsWith("0b") ? t.slice(2) : t.startsWith("b") ? t.slice(1) : null;
      const digits = bin ?? (t.startsWith("0x") ? t.slice(2) : t);
      const ok = bin !== null ? /^[01]{1,8}$/.test(digits) : /^[0-9a-f]{1,2}$/.test(digits);
      if (!ok) return `'${token}' is not a byte (hex like 3C, or binary like b00111100)`;
      words.push(parseInt(digits, bin !== null ? 2 : 16));
    }
  }
  if (words.length === 0) return "the pattern has no words";
  if (words.length > MAX_WORDS) return `the pattern has more than ${MAX_WORDS} words`;
  return words;
}

/** Words as pattern text, eight per line. */
export function formatPattern(words: number[]): string {
  const hex = words.map((w) => w.toString(16).toUpperCase().padStart(2, "0"));
  const lines: string[] = [];
  for (let k = 0; k < hex.length; k += 8) lines.push(hex.slice(k, k + 8).join(" "));
  return lines.join("\n");
}

export const patternGen: PartDef = {
  kind: "patternGen",
  label: "Pattern generator",
  prefix: "PG",
  openPins: true,
  // Outputs referenced to circuit ground, as a bench instrument's.
  grounded: true,
  pins: boxPins(PATTERN_PINS),
  pinNames: PATTERN_PINS.map((q) => q.name),
  params: [
    { key: "rate", name: "Step rate", unit: "Hz", default: 1e3, positive: true },
    {
      key: "loop",
      name: "At the end",
      unit: "",
      default: 1,
      choices: [
        { value: 1, label: "Loop" },
        { value: 0, label: "Hold the last word" },
      ],
    },
    { key: "vcc", name: "Logic high", unit: "V", default: 5, positive: true },
  ],
  text: {
    name: "Pattern (bytes)",
    default: "01 02 04 08 10 20 40 80",
    hint: "Hex like 3C or binary like b00111100, separated by spaces or lines; # comments",
    validate: (t) => {
      const r = parsePattern(t);
      return typeof r === "string" ? r : null;
    },
  },
  summary: (part) => {
    const r = parsePattern(part.text ?? "");
    return typeof r === "string" ? "pattern" : `${r.length} words`;
  },
  toElements: (part, nets) => [
    {
      kind: "logic",
      id: part.id,
      chip: "pattern",
      pins: nets,
      model: { RATE: part.params.rate, LOOP: part.params.loop, VCC: part.params.vcc },
      firmware: part.text ?? "",
    },
  ],
  pinCurrents: (part, dev) => PATTERN_PINS.map((q) => dev[`${part.id}:${q.name}`]?.[0] ?? 0),
};
