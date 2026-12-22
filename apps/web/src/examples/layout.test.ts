/**
 * Example layouts keep every text readable: no part's id or value, no net label's
 * name and no text note (the example's title included) overlaps another text, a wire,
 * a net-label flag or another part's drawing (pin rings and leads included).
 * Net-label flags stand off the wires, and probe markers off the flags.
 * Text extents are the `GLYPH` estimate of `outline.tsx`, not measured from a
 * rendered page; touching is allowed (`SLACK`).
 */
import { describe, expect, it } from "vitest";
import { samePoint, onSegmentInterior } from "@/editor/geometry";
import type { Schematic } from "@/editor/model";
import { textBox as noteBox } from "@/editor/notes";
import { crosses, hits, inkOf, shapeHits, shrink, type Shape } from "@/parts/ink";
import type { Box } from "@/parts/outline";
import { netFlag } from "@/parts/netFlag";
import { designatorAt, designatorBoxes } from "@/parts/symbols";
import { connectivity, pinPositions } from "@/editor/netlist";
import { probeKeys } from "@/editor/probeRefs";
import { markerBox, probeMarkers } from "@/editor/probes";
import { CHANNELS, MAX_TRACES } from "@/components/scope/Scope";
import { EXAMPLES } from "./index";
import { TITLE } from "./title";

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
    // A net label's name, outside its flag.
    ...s.parts.flatMap((p) =>
      p.kind === "label" ? [{ name: `${p.id} "${p.text}"`, owner: p.id, box: netFlag(p).text.box }] : [],
    ),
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
  // Probe markers (as the document opens) stay clear of every text and of each other.
  const markers = openingMarkers(s).map((m) => ({ name: `marker ${m.label}`, box: markerBox(m.at) }));
  for (const [i, m] of markers.entries()) {
    for (const t of [...texts, ...markers.slice(i + 1)])
      if (hits(m.box, t.box)) out.add(`${m.name} / ${t.name}`);
  }
  return [...out];
}

/** Net-label flags that sit on a wire (not at its free end), or that a wire, part or probe marker touches. */
export function flagClashes(s: Schematic): string[] {
  const markers = openingMarkers(s).map((m) => ({ name: `marker ${m.label}`, box: markerBox(m.at) }));
  const ink = s.parts.map((q) => [q.id, inkOf(q)] as const);
  return s.parts
    .filter((p) => p.kind === "label")
    .flatMap((p) => {
      const name = `${p.id} "${p.text}"`;
      // The flag without its tip, which meets the wire.
      const pts = netFlag(p).outline.slice(1);
      const [xs, ys] = [pts.map((q) => q[0]), pts.map((q) => q[1])];
      const box = shrink([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], SLACK);
      const ends = s.wires.filter((w) => samePoint(p.at, w.a) || samePoint(p.at, w.b));
      const through = s.wires.some((w) => onSegmentInterior(p.at, w.a, w.b));
      return [
        ...(through || ends.length > 1 ? [`${name} on a wire`] : []),
        ...s.wires.filter((w) => crosses(w.a, w.b, box)).map((w) => `${name} / wire ${w.id}`),
        ...ink
          .filter(([id, shapes]) => id !== p.id && shapes.some((sh) => shapeHits(sh, box)))
          .map(([id]) => `${name} / ${id}`),
        ...markers.filter((m) => hits(m.box, box)).map((m) => `${name} / ${m.name}`),
      ];
    });
}

/** The scope and logic markers a document shows when it opens (`Workbench`). */
export function openingMarkers(s: Schematic) {
  const conn = connectivity(s);
  const scope = probeKeys(s, conn.nets, s.probes).slice(0, MAX_TRACES);
  const logic = probeKeys(s, conn.nets, s.logic).map((k) => k.slice(2));
  return probeMarkers(
    s,
    conn,
    scope.map((key, slot) => ({ key, slot })),
    logic,
    CHANNELS,
  );
}

describe.each(EXAMPLES.map((e) => [e.id, e] as const))("example %s", (_, e) => {
  it("keeps every text clear of other texts, wires and drawings", () => {
    expect(layoutClashes(e.build())).toEqual([]);
  });
  it("keeps net-label flags off wires, parts and probe markers", () => {
    expect(flagClashes(e.build())).toEqual([]);
  });
});

/**
 * The house schematic style: supplies reach their pins by wires (no supply net labels, unless
 * the example says why in `supplyLabels`), the title is a large note above the circuit and one
 * or two caption lines sit under it, all left-aligned with the circuit.
 */
const SUPPLY = /^(vcc|vdd|vee|vss|v\+|v-)$/i;

describe.each(EXAMPLES.map((e) => [e.id, e] as const))("style %s", (_id, e) => {
  const s = e.build();
  const notes = (s.notes ?? []).filter((n) => n.kind === "text");
  const title = notes.find((n) => n.id === "title")!;
  const caption = notes.filter((n) => n.id.startsWith("caption"));

  it("takes its supply by wires, not by net labels", () => {
    const labels = s.parts.filter((p) => p.kind === "label" && SUPPLY.test(p.text ?? "")).map((p) => p.text);
    if (!e.supplyLabels) expect(labels).toEqual([]);
  });

  it("has a title of size 24 and one or two caption lines under the circuit, left-aligned", () => {
    expect(title.size).toBe(24);
    expect(TITLE.size).toBe(24);
    expect(caption.length).toBeGreaterThanOrEqual(1);
    expect(caption.length).toBeLessThanOrEqual(2);
    const bottom = Math.max(
      ...s.parts.flatMap(pinPositions).map((q) => q[1]),
      ...s.wires.flatMap((w) => [w.a[1], w.b[1]]),
    );
    for (const n of caption) {
      expect(n.kind === "text" && n.at[1]).toBeGreaterThan(bottom);
      expect(n.kind === "text" && n.at[0]).toBe(title.kind === "text" && title.at[0]);
    }
  });
});
