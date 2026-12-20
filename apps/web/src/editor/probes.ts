/**
 * The probes a document opens with (`Schematic.probes`, `Schematic.logic`) name pins and net
 * labels rather than nets, so they survive edits that renumber the automatic net names. Here
 * they become the scope's signal keys: `v:<net>` for a voltage, `i:<part id>` for a current.
 */
import type { Box } from "@/parts/outline";
import { netFlag } from "@/parts/netFlag";
import { pinNamesOf } from "@/parts/registry";
import { designatorAt, designatorBoxes } from "@/parts/symbols";
import { key as keyOf, type Pt } from "./geometry";
import type { Schematic } from "./model";
import { isGroundName, pinPositions, type Connectivity } from "./netlist";
import { textBox } from "./notes";

/**
 * Scope keys for `refs` on the document `s` whose pins are on `nets` (`Connectivity.nets`):
 * "U1.out" or "R1.2" is the net on that pin, a bare name is that net, "i:R1" is R1's current.
 * References to missing parts, pins or nets, and to ground, are dropped; duplicates once.
 */
export function probeKeys(s: Schematic, nets: Record<string, string[]>, refs: string[] = []): string[] {
  const known = new Set(Object.values(nets).flat());
  const keys = refs.flatMap((ref): string[] => {
    if (ref.startsWith("i:")) return s.parts.some((p) => p.id === ref.slice(2)) ? [ref] : [];
    const dot = ref.indexOf(".");
    let net: string | undefined = ref;
    if (dot > 0) {
      const part = s.parts.find((p) => p.id === ref.slice(0, dot));
      const pin = ref.slice(dot + 1);
      const k = /^\d+$/.test(pin) ? Number(pin) - 1 : part ? (pinNamesOf(part)?.indexOf(pin) ?? -1) : -1;
      net = part ? nets[part.id]?.[k] : undefined;
    }
    return net && known.has(net) && !isGroundName(net) ? [`v:${net}`] : [];
  });
  return [...new Set(keys)];
}

/**
 * A probe's marker on the canvas: a scope channel (round, letter A to D, in the channel's
 * colour) or a logic channel (square, its number, in the logic colour).
 */
export interface ProbeMarker {
  kind: "scope" | "logic";
  /** Scope key (`v:<net>`, `i:<id>`) or logic net. */
  probe: string;
  /** "A" to "D", or "0" to "15". */
  label: string;
  /** Scope channel index (colour), or logic channel index. */
  slot: number;
  at: Pt;
}

/** Half the width of a marker at 100 % (world units). */
export const MARKER = 8;

/** Boxes of the texts drawn in `s`: part ids and values, net-label names and text notes. */
export function textBoxes(s: Schematic): Box[] {
  return [
    ...s.parts.flatMap((p) => {
      const d = designatorAt(p);
      return d ? designatorBoxes(p, d) : [];
    }),
    ...s.parts.flatMap((p) => (p.kind === "label" ? [netFlag(p).text.box] : [])),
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
 * either end), else on one of its pins; a current probe on its part's pins. The first spot
 * clear of the markers already placed (at their 50 % zoom size) and of every text at 50 % zoom
 * wins, else one clear of texts at 100 %, else the first one free of markers, else the first.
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
  const free = spots.filter((q) => !taken.some((t) => Math.hypot(t[0] - q[0], t[1] - q[1]) < 4 * MARKER + 4));
  const clear = (scale: number) => (q: Pt) => !texts.some((b) => hits(markerBox(q, scale), b));
  return free.find(clear(2)) ?? free.find(clear(1)) ?? free[0] ?? spots[0] ?? null;
}

/** Markers for the scope's traces (by channel) and the logic analyzer's nets (by index). */
export function probeMarkers(
  s: Schematic,
  conn: Connectivity,
  scope: { key: string; slot: number }[],
  logic: string[],
  channels: readonly string[],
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
  ];
}
