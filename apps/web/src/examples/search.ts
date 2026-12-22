/** Search and filters over the examples library: every word of the query must match somewhere. */
import type { Schematic } from "@/editor/model";
import { PARTS } from "@/parts/registry";
import type { Category, Example, Level } from "./types";

/** Built schematics, so search, part counts and thumbnails build each example once. */
const built = new WeakMap<Example, Schematic>();

/** The example's schematic, built on first use. Treat it as read-only: it is shared. */
export function schematicOf(example: Example): Schematic {
  let s = built.get(example);
  if (!s) {
    s = example.build();
    built.set(example, s);
  }
  return s;
}

/** Components in the example: ground symbols and net labels are not counted. */
export function partCount(example: Example): number {
  return schematicOf(example).parts.filter((part) => part.kind !== "ground" && part.kind !== "label").length;
}

/** Lower-case text an example is found by. */
const haystacks = new WeakMap<Example, string>();

/**
 * Build the example's search text (and its schematic) now, so a later search
 * does not have to: the dialog calls this for each example in idle time.
 */
export function prepareSearch(example: Example): void {
  haystack(example);
}

function haystack(example: Example): string {
  let text = haystacks.get(example);
  if (text === undefined) {
    const parts = schematicOf(example)
      .parts.filter((part) => part.kind !== "ground" && part.kind !== "label")
      .flatMap((part) => [part.kind, PARTS[part.kind].label, part.model ?? ""]);
    text = [
      example.title,
      example.description,
      example.category,
      example.keywords,
      example.level,
      ...example.tags,
      ...new Set(parts),
    ]
      .join(" ")
      .toLowerCase();
    haystacks.set(example, text);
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
  return examples.filter((example) => {
    const text = haystack(example);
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
    (example) =>
      (f.level === "all" || example.level === f.level) &&
      (f.category === "all" || example.category === f.category),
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
  for (const c of categories) counts[c] = pool.filter((example) => example.category === c).length;
  return counts;
}
