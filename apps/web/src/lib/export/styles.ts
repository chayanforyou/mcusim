/**
 * Style inlining for a standalone SVG. On the page, colours and fonts come from CSS
 * variables and Tailwind classes that do not exist in the exported file, so each element
 * gets its computed values written into a `style` attribute instead.
 */

export type StyleMap = Record<string, string>;

/** Inherited properties: written only where they differ from the parent, which keeps the file small. */
export const INHERITED = [
  "color",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "paint-order",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
  "visibility",
] as const;

/** Properties that do not inherit, with the initial value that need not be written. */
export const NOT_INHERITED: Readonly<Record<string, string>> = { opacity: "1", filter: "none" };

/** Every property read from the page; presentation attributes of the same names are dropped. */
export const STYLE_PROPS: readonly string[] = [...INHERITED, ...Object.keys(NOT_INHERITED)];

/**
 * The `style` attribute value for an element with computed style `own` whose parent has
 * `parent` (null for the root, which writes every inherited property).
 */
export function inlineStyle(own: StyleMap, parent: StyleMap | null): string {
  const decls: string[] = [];
  for (const p of INHERITED) {
    const v = own[p];
    if (v && (!parent || parent[p] !== v)) decls.push(`${p}:${v}`);
  }
  for (const [p, initial] of Object.entries(NOT_INHERITED)) {
    const v = own[p];
    if (v && v !== initial) decls.push(`${p}:${v}`);
  }
  return decls.join(";");
}
