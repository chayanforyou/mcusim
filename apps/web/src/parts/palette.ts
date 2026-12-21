/** Palette contents and the remembered open/closed state of its categories. Pure. */
import { CATALOG, COMMON_KINDS, type CatalogItem } from "./registry";

export interface PaletteGroup {
  category: string;
  keywords?: string;
  items: CatalogItem[];
}

export const COMMON = "Common";

/** The common parts, as their own catalog entries (the plain variant, without a preset model). */
export function commonGroup(): PaletteGroup {
  const all = CATALOG.flatMap((g) => g.items);
  const items = COMMON_KINDS.flatMap((k) => all.find((i) => i.kind === k && !i.model) ?? []);
  return { category: COMMON, items };
}

/** Entries that can be placed (planned ones are listed but have no kind yet). */
export const placeableIn = (items: CatalogItem[]) => items.filter((i) => i.kind).length;

/** The catalog as it is listed: without the entries that only a search brings up. */
const LISTED: PaletteGroup[] = CATALOG.map((g) => ({ ...g, items: g.items.filter((i) => !i.searchOnly) }));

/** Number of parts that can be placed (each listed entry once). */
export const placeableCount = () => LISTED.reduce((n, g) => n + placeableIn(g.items), 0);

/** Whether `query` finds `i` of group `g`; a search-only entry must be asked for by its own name. */
const matches = (i: CatalogItem, g: PaletteGroup, query: string) =>
  i.searchOnly
    ? [i.name, ...(i.keywords ?? "").split(" ")].some((w) => w.toLowerCase().startsWith(query))
    : `${i.name} ${g.category} ${g.keywords ?? ""} ${i.keywords ?? ""}`.toLowerCase().includes(query);

/**
 * Groups shown for `query` (already trimmed and lower-cased). With no query the common group
 * leads the catalog; while searching it is left out, so no part is listed twice.
 */
export function paletteGroups(query: string): PaletteGroup[] {
  if (!query) return [commonGroup(), ...LISTED];
  return CATALOG.map((g) => ({ ...g, items: g.items.filter((i) => matches(i, g, query)) })).filter(
    (g) => g.items.length > 0,
  );
}

/** Categories the user opened (true) or closed (false); the rest follow `openByDefault`. */
export type OpenState = Record<string, boolean>;

export const OPEN_STATE_KEY = "mcusim-palette-open";

/** Only the common parts start open: the full catalog is long. */
export const openByDefault = (category: string) => category === COMMON;

export const isOpen = (s: OpenState, category: string) => s[category] ?? openByDefault(category);

/** Saved state, keeping only well-formed entries; anything else reads as no choices made. */
export function parseOpenState(raw: string | null): OpenState {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([, b]) => typeof b === "boolean"));
  } catch {
    return {};
  }
}
