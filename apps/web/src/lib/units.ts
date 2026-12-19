/** SI-prefix formatting and parsing for engineering values ("4.7k", "10m"). */

const PREFIXES: [number, string][] = [
  [1e12, "T"],
  [1e9, "G"],
  [1e6, "M"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "µ"],
  [1e-9, "n"],
  [1e-12, "p"],
  [1e-15, "f"],
];

/** Format `value` with an SI prefix and `unit`, using up to `digits` significant digits. */
export function formatSI(value: number, unit = "", digits = 4): string {
  if (!Number.isFinite(value)) return `${value} ${unit}`.trim();
  if (value === 0) return `0 ${unit}`.trim();
  const abs = Math.abs(value);
  // Below the smallest prefix (e.g. LED saturation currents): plain exponent.
  if (abs < 1e-15 * 0.9995) return `${Number(value.toPrecision(digits)).toExponential()} ${unit}`.trim();
  const [scale, prefix] = PREFIXES.find(([s]) => abs >= s * 0.9995)!;
  const n = Number((value / scale).toPrecision(digits));
  return `${n} ${prefix}${unit}`.trim();
}

/** Powers of ten of the prefixes `parseSI` accepts. */
const PARSE_EXP: Record<string, number> = {
  T: 12,
  G: 9,
  M: 6,
  meg: 6,
  k: 3,
  K: 3,
  "": 0,
  m: -3,
  u: -6,
  µ: -6,
  n: -9,
  p: -12,
  f: -15,
};

/** Parse "4.7k", "10 mA", "1e3", "2meg". Returns `null` if not a number. */
export function parseSI(text: string): number | null {
  const m =
    /^\s*([-+]?(?:\d+\.?\d*|\.\d+))(?:[eE]([-+]?\d+))?\s*(meg|Meg|MEG|[TGMkKmuµnpf]?)[a-zA-ZΩ%°/]*\s*$/.exec(
      text,
    );
  if (!m) return null;
  // Shift the decimal exponent instead of multiplying, so "4.7n" is exactly 4.7e-9.
  const exp = Number(m[2] ?? 0) + PARSE_EXP[m[3].length === 3 ? "meg" : m[3]];
  return Number(`${m[1]}e${exp}`);
}

/**
 * The value to commit from an SI text field, or null if there is nothing to commit.
 * `shown` is the text the field held on focus: it is rounded, so text the user did not
 * change (spacing aside) keeps `value` as it is; changed text is parsed exactly.
 */
export function editedValue(shown: string, text: string, value: number): number | null {
  const bare = (t: string) => t.replace(/\s+/g, "");
  if (bare(text) === bare(shown)) return null;
  const v = parseSI(text);
  return v === null || v === value ? null : v;
}
