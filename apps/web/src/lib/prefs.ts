/** On/off UI preferences kept in localStorage (side panels shown, canvas overlays). Pure parsing. */

export type Flags<K extends string> = Record<K, boolean>;

/** Saved flags over `defaults`: unknown keys and non-boolean values are ignored, bad JSON gives the defaults. */
export function parseFlags<K extends string>(raw: string | null, defaults: Flags<K>): Flags<K> {
  let v: unknown = null;
  try {
    v = raw ? JSON.parse(raw) : null;
  } catch {
    // Corrupt entry: fall back to the defaults.
  }
  const out = { ...defaults };
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const k of Object.keys(defaults) as K[]) {
    const x = (v as Record<string, unknown>)[k];
    if (typeof x === "boolean") out[k] = x;
  }
  return out;
}
