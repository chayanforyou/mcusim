/**
 * Probes as shown: the engine element a current is read from, a net's title, and where the
 * markers go on the canvas. Signals go by scope key: `v:<net>` for a voltage, `i:<part id>` for
 * a current (`probeRefs.ts` makes them from the document).
 */
import type { Box } from "@/parts/outline";
import { flagExtent } from "@/parts/netFlag";
import { PARTS, pinNamesOf } from "@/parts/registry";
import { designatorAt, designatorBoxes } from "@/parts/symbols";
import { key as keyOf, type Pt } from "./geometry";
import type { Part, Schematic } from "./model";
import { pinPositions, type Connectivity } from "./netlist";
import { textBox } from "./notes";

/** Id of the engine element whose current is `part`'s, as a current probe reads it. */
export function currentElement(part: Part): string {
  const suffix = PARTS[part.kind].currentElement;
  return suffix ? `${part.id}:${suffix}` : part.id;
}

/** `traces` with the buffer column to read where it is not named by the trace's key. */
export const traceColumns = <T extends { key: string; col?: string }>(traces: T[], parts: Part[]): T[] =>
  traces.map((t) => {
    const part = t.key.startsWith("i:") ? parts.find((p) => p.id === t.key.slice(2)) : undefined;
    const col = part && `i:${currentElement(part)}`;
    return col && col !== t.key ? { ...t, col } : t;
  });

/** What to call `net` in a list: its label's name, or for an unnamed net also the first pin on it. */
export function netTitle(s: Schematic, nets: Record<string, string[]>, net: string): string {
  if (!/^N\d+$/.test(net)) return net;
  for (const p of s.parts) {
    const k = nets[p.id]?.indexOf(net) ?? -1;
    if (k >= 0) return `${p.id}.${pinNamesOf(p)?.[k] ?? k + 1} (${net})`;
  }
  return net;
}

/**
 * A probe's marker on the canvas: a scope channel (round, letter A to D, in the channel's
 * colour), a logic channel (square, its number, in the logic colour) or a serial pin (diamond, RX or TX).
 */
export interface ProbeMarker {
  kind: "scope" | "logic" | "serial";
  /** Scope key (`v:<net>`, `i:<id>`), or the logic channel's or serial pin's net. */
  probe: string;
  /** "A" to "D", "0" to "15", or "RX" or "TX". */
  label: string;
  /** Scope channel index (colour), or logic channel or serial pin index. */
  slot: number;
  at: Pt;
}

/** Half the width of a marker at 100 % (world units). */
export const MARKER = 8;

/** The box around `pts`. */
const extent = (pts: Pt[]): Box => {
  const [xs, ys] = [pts.map((q) => q[0]), pts.map((q) => q[1])];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

/** Boxes of the texts drawn in `s`: part ids and values, net labels (flag and name) and text notes. */
export function textBoxes(s: Schematic): Box[] {
  return [
    ...s.parts.flatMap((p) => {
      const d = designatorAt(p);
      return d ? designatorBoxes(p, d) : [];
    }),
    ...s.parts.flatMap((p) => (p.kind === "label" ? [extent(flagExtent(p))] : [])),
    ...(s.notes ?? []).flatMap((n): Box[] => {
      if (n.kind !== "text") return [];
      const [[x0, y0], [x1, y1]] = textBox(n);
      return [[x0, y0, x1, y1]];
    }),
  ];
}

/** A marker's box at `scale` times its 100 % size (2 at 50 % zoom, where it stops shrinking). */
export const markerBox = ([x, y]: Pt, scale = 1): Box => {
  const r = MARKER * scale;
  return [x - r, y - r, x + r, y + r];
};
const hits = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * Where to put a probe's marker: along the net's longest wire (its middle, else a quarter from
 * either end), else on one of its pins; a current probe on its part's pins. The first spot with
 * room around it, to the markers already placed and to every text, wins; else one that just
 * clears the texts, else the first one free of markers, else the first.
 */
function anchor(s: Schematic, conn: Connectivity, probe: string, texts: Box[], taken: Pt[]): Pt | null {
  let spots: Pt[];
  if (probe.startsWith("i:")) {
    const part = s.parts.find((p) => p.id === probe.slice(2));
    spots = part ? pinPositions(part) : [];
  } else {
    const net = probe.startsWith("v:") ? probe.slice(2) : probe;
    const wires = s.wires
      .filter((w) => conn.netAt.get(keyOf(w.a)) === net)
      .map((w) => ({ w, len: Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) }))
      .sort((a, b) => b.len - a.len);
    const along = (a: Pt, b: Pt, t: number): Pt => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    spots = [
      ...wires.flatMap(({ w }) => [0.5, 0.25, 0.75].map((t) => along(w.a, w.b, t))),
      ...s.parts
        .filter((p) => p.kind !== "label" && p.kind !== "ground")
        .flatMap((p) => pinPositions(p).filter((_, k) => conn.nets[p.id]?.[k] === net)),
    ];
  }
  const apart = (d: number) =>
    spots.filter((q) => !taken.some((t) => Math.hypot(t[0] - q[0], t[1] - q[1]) < d));
  const roomy = apart(4 * MARKER + 4);
  const free = roomy.length ? roomy : apart(2.5 * MARKER);
  const clear = (scale: number) => (q: Pt) => !texts.some((b) => hits(markerBox(q, scale), b));
  return free.find(clear(2)) ?? free.find(clear(1)) ?? free[0] ?? spots[0] ?? null;
}

/** Markers for the scope's traces (by channel), the logic analyzer's nets (by index) and the serial pins. */
export function probeMarkers(
  s: Schematic,
  conn: Connectivity,
  scope: { key: string; slot: number }[],
  logic: string[],
  channels: readonly string[],
  serial: { rx: string | null; tx: string | null } = { rx: null, tx: null },
): ProbeMarker[] {
  const texts = textBoxes(s);
  const taken: Pt[] = [];
  const place = (m: Omit<ProbeMarker, "at">): ProbeMarker[] => {
    const at = anchor(s, conn, m.probe, texts, taken);
    if (!at) return [];
    taken.push(at);
    return [{ ...m, at }];
  };
  return [
    ...[...scope]
      .sort((a, b) => a.slot - b.slot)
      .flatMap((t) => place({ kind: "scope", probe: t.key, label: channels[t.slot] ?? "", slot: t.slot })),
    ...logic.flatMap((net, k) => place({ kind: "logic", probe: net, label: String(k), slot: k })),
    ...(["rx", "tx"] as const).flatMap((pin, slot) => {
      const probe = serial[pin];
      return probe ? place({ kind: "serial", probe, label: pin.toUpperCase(), slot }) : [];
    }),
  ];
}
