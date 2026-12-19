/** Search and filters over the examples library: every word of the query must match somewhere. */
import type { Schematic } from "@/editor/model";
import { PARTS } from "@/parts/registry";
import type { Category, Example, Level } from "./types";

/** Built schematics, so search, part counts and thumbnails build each example once. */
const built = new WeakMap<Example, Schematic>();

/** The example's schematic, built on first use. Treat it as read-only: it is shared. */
export function schematicOf(e: Example): Schematic {
  let s = built.get(e);
  if (!s) {
    s = e.build();
    built.set(e, s);
  }
  return s;
}

/** Components in the example: ground symbols and net labels are not counted. */
export function partCount(e: Example): number {
  return schematicOf(e).parts.filter((p) => p.kind !== "ground" && p.kind !== "label").length;
}

/** Lower-case text an example is found by. */
const haystacks = new WeakMap<Example, string>();

/**
 * Build the example's search text (and its schematic) now, so a later search
 * does not have to: the dialog calls this for each example in idle time.
 */
export function prepareSearch(e: Example): void {
  haystack(e);
}

function haystack(e: Example): string {
  let text = haystacks.get(e);
  if (text === undefined) {
    const parts = schematicOf(e)
      .parts.filter((p) => p.kind !== "ground" && p.kind !== "label")
      .flatMap((p) => [p.kind, PARTS[p.kind].label, p.model ?? ""]);
    text = [e.title, e.description, e.category, e.keywords, e.level, ...e.tags, ...new Set(parts)]
      .join(" ")
      .toLowerCase();
    haystacks.set(e, text);
  }
  return text;
}

/**
 * Examples matching every word of `query` (case-insensitive), in library order.
 * An empty query builds nothing, so opening the dialog stays cheap.
 */
export function searchExamples(examples: readonly Example[], query: string): Example[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...examples];
  return examples.filter((e) => {
    const text = haystack(e);
    return words.every((w) => text.includes(w));
  });
}

/** What the dialog's filters are set to; "all" switches a filter off. */
export interface ExampleFilter {
  level: Level | "all";
  category: Category | "all";
  query: string;
}

/** Examples passing every filter at once (level AND category AND search), in library order. */
export function filterExamples(examples: readonly Example[], f: ExampleFilter): Example[] {
  return searchExamples(examples, f.query).filter(
    (e) => (f.level === "all" || e.level === f.level) && (f.category === "all" || e.category === f.category),
  );
}

/**
 * How many examples each category chip would show, given the other filters
 * (level and search) as they are: the chosen category does not narrow the counts.
 */
export function categoryCounts(
  examples: readonly Example[],
  f: ExampleFilter,
  categories: readonly Category[],
): Record<Category | "all", number> {
  const pool = filterExamples(examples, { ...f, category: "all" });
  const counts = { all: pool.length } as Record<Category | "all", number>;
  for (const c of categories) counts[c] = pool.filter((e) => e.category === c).length;
  return counts;
}
