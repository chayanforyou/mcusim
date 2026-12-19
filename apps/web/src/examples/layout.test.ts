/**
 * Example layouts keep every text readable: no part's id or value, and no
 * text note (the example's title included), overlaps another text, a wire,
 * a net-label flag or another part's drawing (pin rings and leads included).
 * Text extents are the `GLYPH` estimate of `outline.tsx`, not measured from a
 * rendered page; touching is allowed (`SLACK`).
 */
import { describe, expect, it } from "vitest";
import type { Schematic } from "@/editor/model";
import { textBox as noteBox } from "@/editor/notes";
import { crosses, hits, inkOf, shapeHits, shrink, type Shape } from "@/parts/ink";
import type { Box } from "@/parts/outline";
import { designatorAt, designatorBoxes } from "@/parts/symbols";
import { EXAMPLES } from "./index";

const SLACK = 0.5;

interface Item {
  name: string;
  /** The part it belongs to (its own drawing is checked by `labels.test.ts`). */
  owner?: string;
  box: Box;
}

/** Overlaps between texts and anything else drawn in `s`, as readable strings. */
export function layoutClashes(s: Schematic): string[] {
  const texts: Item[] = [
    ...s.parts.flatMap((p) => {
      const d = designatorAt(p);
      return d
        ? designatorBoxes(p, d).map((box, k) => ({
            name: `${p.id}${k ? ` line ${k + 1}` : ""}`,
            owner: p.id,
            box,
          }))
        : [];
    }),
    ...(s.notes ?? []).flatMap((n) => {
      if (n.kind !== "text") return [];
      const [[x0, y0], [x1, y1]] = noteBox(n);
      return [{ name: `note "${n.text.split("\n")[0]}"`, box: [x0, y0, x1, y1] as Box }];
    }),
  ];
  const ink = new Map<string, Shape[]>(s.parts.map((p) => [p.id, inkOf(p)]));
  const out = new Set<string>();
  for (const [i, t] of texts.entries()) {
    const box = shrink(t.box, SLACK);
    for (const u of texts.slice(i + 1)) {
      if (u.owner && u.owner === t.owner) continue;
      if (hits(box, u.box)) out.add(`${t.name} / ${u.name}`);
    }
    for (const w of s.wires) if (crosses(w.a, w.b, box)) out.add(`${t.name} / wire ${w.id}`);
    for (const [id, shapes] of ink) {
      if (id === t.owner) continue;
      if (shapes.some((sh) => shapeHits(sh, box))) out.add(`${t.name} / ${id}`);
    }
  }
  return [...out];
}

describe.each(EXAMPLES.map((e) => [e.id, e] as const))("example %s", (_, e) => {
  it("keeps every text clear of other texts, wires and drawings", () => {
    expect(layoutClashes(e.build())).toEqual([]);
  });
});
