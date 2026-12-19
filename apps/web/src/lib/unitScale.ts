/**
 * Value + unit fields: a number in one box, its scale (kΩ, µs ...) in a list beside it.
 * Pure conversion between a value and the pair; parsing of prefixed text is `parseSI`'s.
 */
import { parseSI } from "./units";

/** One entry of a unit list: its label ("kΩ") and power of ten (3). */
export interface Scale {
  label: string;
  exp: number;
}

const PREFIX_EXP: Record<string, number> = { G: 9, M: 6, k: 3, "": 0, m: -3, µ: -6, n: -9, p: -12 };

/** Prefixes offered per base unit, smallest first: the ranges parts and settings really use. */
const OFFERED: Record<string, string[]> = {
  Ω: ["", "k", "M"],
  F: ["p", "n", "µ", "m"],
  H: ["n", "µ", "m", ""],
  V: ["µ", "m", "", "k"],
  A: ["n", "µ", "m", ""],
  W: ["µ", "m", "", "k"],
  Hz: ["", "k", "M", "G"],
  s: ["n", "µ", "m", ""],
};

/** The unit list for `unit`, or null when values in it are not scaled (%, °, plain numbers). */
export function scalesFor(unit: string): Scale[] | null {
  const prefixes = OFFERED[unit];
  return prefixes ? prefixes.map((p) => ({ label: `${p}${unit}`, exp: PREFIX_EXP[p] })) : null;
}

/** The scale `value` reads best in: the largest one it reaches, else the smallest; zero uses the base unit. */
export function pickScale(value: number, scales: Scale[]): Scale {
  const abs = Math.abs(value);
  if (abs === 0 || !Number.isFinite(abs)) return scales.find((s) => s.exp === 0) ?? scales[0];
  return [...scales].reverse().find((s) => abs >= 10 ** s.exp * 0.9995) ?? scales[0];
}

/** `value` as the number shown next to `scale`, with up to `digits` significant digits. */
export function scaledText(value: number, scale: Scale, digits = 4): string {
  return String(Number((value / 10 ** scale.exp).toPrecision(digits)));
}

const BARE = /^\s*([-+]?(?:\d+\.?\d*|\.\d+))(?:[eE]([-+]?\d+))?\s*$/;

/** True if `text` is a plain number, so it is read in the selected scale. */
export const isBare = (text: string) => BARE.test(text);

/**
 * The value typed in a field showing `scale`: a plain number is in that scale ("4.7" next to
 * kΩ is 4700); text with its own prefix or unit ("4.7k", "10 mA") is read as written.
 * Null if it is not a number.
 */
export function readScaled(text: string, scale: Scale): number | null {
  const m = BARE.exec(text);
  // Shift the exponent instead of multiplying, so "4.7" in nF is exactly 4.7e-9.
  if (m) return Number(`${m[1]}e${Number(m[2] ?? 0) + scale.exp}`);
  return parseSI(text);
}
