/**
 * Connectivity: turn a drawn schematic into an engine netlist.
 *
 * Points that are electrically the same are merged with union-find:
 * - both ends of a wire;
 * - a pin or wire end lying on another wire (a T-junction);
 * - all ground pins (net `gnd`), and labels the engine reads as ground (`GND`, `0`);
 * - all net labels with the same text.
 * Wires that merely cross are not connected.
 */
import type { ImportedLibrary, Netlist } from "@/engine/protocol";
import { resolveModel } from "@/parts/models";
import { modelOverrides, PARTS, pinOffsets } from "@/parts/registry";
import { add, key, onSegmentInterior, type Pt } from "./geometry";
import { orient } from "./orient";
import type { Part, Schematic, Wire } from "./model";
import { pinOf } from "./pinRef";

export const GROUND_NET = "gnd";

/** True if the engine treats a node of this name as ground (`is_ground` in engine-core's netlist.rs). */
export const isGroundName = (name: string) => name === "0" || name.toLowerCase() === GROUND_NET;

/** World positions of a part's pins. */
export function pinPositions(p: Part): Pt[] {
  return pinOffsets(p).map((off) => add(p.at, orient(p, off)));
}

export interface Connectivity {
  netlist: Netlist;
  /** Net name per part pin: `nets[partId][pinIndex]`. */
  nets: Record<string, string[]>;
  /** Net name for any connected grid point (`key(pt)`). */
  netAt: Map<string, string>;
  /** Points where three or more connections meet (drawn as dots). */
  junctions: Pt[];
  /** Per part, whether each pin touches nothing else (no wire, no other pin): drawn with an end ring. */
  loose: Record<string, boolean[]>;
  warnings: string[];
}

class UnionFind {
  private parent = new Map<string, string>();
  find(a: string): string {
    let p = this.parent.get(a) ?? a;
    if (p !== a) {
      p = this.find(p);
      this.parent.set(a, p);
    }
    return p;
  }
  union(a: string, b: string) {
    const [ra, rb] = [this.find(a), this.find(b)];
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

/** Sorted `[coordinate, key]` lists, so the points in an open interval are found by binary search. */
type Line = [number, string][];

function* inOpenInterval(line: Line | undefined, lo: number, hi: number): Generator<string> {
  if (!line) return;
  let [i, j] = [0, line.length];
  while (i < j) {
    const m = (i + j) >> 1;
    if (line[m][0] <= lo) i = m + 1;
    else j = m;
  }
  for (; i < line.length && line[i][0] < hi; i++) yield line[i][1];
}

/**
 * Every `[point key, wire]` pair where the point lies on the wire's interior.
 * Points are indexed by row and column, so a horizontal or vertical wire costs a
 * binary search; only a diagonal wire (possible in a hand-edited file) tests every point.
 */
function* pointsOnWires(wires: readonly Wire[], points: Map<string, Pt>): Generator<[string, Wire]> {
  const rows = new Map<number, Line>();
  const cols = new Map<number, Line>();
  const push = (index: Map<number, Line>, at: number, v: number, k: string) => {
    const line = index.get(at);
    if (line) line.push([v, k]);
    else index.set(at, [[v, k]]);
  };
  for (const [k, [x, y]] of points) {
    push(rows, y, x, k);
    push(cols, x, y, k);
  }
  for (const index of [rows, cols]) for (const line of index.values()) line.sort((p, q) => p[0] - q[0]);

  for (const w of wires) {
    const [[ax, ay], [bx, by]] = [w.a, w.b];
    if (ay === by && ax !== bx) {
      for (const k of inOpenInterval(rows.get(ay), Math.min(ax, bx), Math.max(ax, bx))) yield [k, w];
    } else if (ax === bx && ay !== by) {
      for (const k of inOpenInterval(cols.get(ax), Math.min(ay, by), Math.max(ay, by))) yield [k, w];
    } else if (ax !== bx) {
      for (const [k, p] of points) if (onSegmentInterior(p, w.a, w.b)) yield [k, w];
    }
  }
}

/** `lib` is the document's imported SPICE library (models and subcircuits), if any. */
export function connectivity(s: Schematic, lib: ImportedLibrary | null = null): Connectivity {
  const uf = new UnionFind();
  const degree = new Map<string, number>();
  const points = new Map<string, Pt>();
  const touch = (p: Pt, n = 1) => {
    const k = key(p);
    points.set(k, p);
    degree.set(k, (degree.get(k) ?? 0) + n);
    uf.find(k);
  };

  const pins = new Map(s.parts.map((p) => [p.id, pinPositions(p)]));
  for (const pts of pins.values()) pts.forEach((p) => touch(p));
  for (const w of s.wires) {
    touch(w.a);
    touch(w.b);
    uf.union(key(w.a), key(w.b));
  }
  // T-junctions: any known point on a wire's interior joins that wire.
  for (const [k, w] of pointsOnWires(s.wires, points)) {
    uf.union(k, key(w.a));
    degree.set(k, (degree.get(k) ?? 0) + 2);
  }

  // Grounds and same-named labels join; remember names per root.
  const GROUND = "\u0000gnd";
  const named = new Map<string, Set<string>>();
  // A part may have no pins yet (a subcircuit before it has ports): skip it.
  const firstPin = (p: Part) => pins.get(p.id)?.[0];
  let hasGround = false;
  for (const p of s.parts) {
    const def = PARTS[p.kind];
    const pin = firstPin(p);
    if (!pin) continue;
    const k = key(pin);
    const text = def.netLabel ? p.text?.trim() : undefined;
    if (def.ground || (text && isGroundName(text))) {
      uf.union(k, GROUND);
      hasGround = true;
    }
    if (text) uf.union(k, `\u0000label:${text}`);
  }
  for (const p of s.parts) {
    const text = p.text?.trim();
    const pin = firstPin(p);
    if (PARTS[p.kind].netLabel && text && pin) {
      const root = uf.find(key(pin));
      named.set(root, (named.get(root) ?? new Set()).add(text));
    }
  }

  const warnings: string[] = [];
  const groundRoot = uf.find(GROUND);
  const rootName = new Map<string, string>();
  const labelTexts = new Set([...named.values()].flatMap((set) => [...set]));
  let auto = 0;
  const autoName = () => {
    let n;
    do n = `N${++auto}`;
    while (labelTexts.has(n));
    return n;
  };
  const nameOf = (root: string) => {
    let n = rootName.get(root);
    if (n) return n;
    if (hasGround && root === groundRoot) n = GROUND_NET;
    else {
      const names = [...(named.get(root) ?? [])].sort();
      if (names.length > 1) warnings.push(`Net labels ${names.join(", ")} are on the same net`);
      n = names[0] ?? autoName();
    }
    rootName.set(root, n);
    return n;
  };

  // Name nets in part order so automatic names are stable while editing.
  const nets: Record<string, string[]> = {};
  const elements = [];
  const pinCount = new Map<string, number>();
  for (const p of s.parts) {
    const ks = pins.get(p.id)!.map(key);
    ks.forEach((k) => {
      const r = uf.find(k);
      pinCount.set(r, (pinCount.get(r) ?? 0) + 1);
    });
    nets[p.id] = ks.map((k) => nameOf(uf.find(k)));
  }
  // A part with an open pin is reported and left out: it would leave a
  // floating node. Parts whose pins may stay open (unused IC pins) are kept; one of those pins
  // that a serial probe reads or sends on is in use, as if wired.
  const serialPins = new Set(
    (s.serial ?? []).flatMap((l) => {
      const at = [l.at, l.sendTo].flatMap((ref) => (ref && pinOf(s.parts, ref)) || []);
      return at.map(({ part, pin }) => `${part.id}.${pin}`);
    }),
  );
  const wired = new Set(s.wires.map((w) => uf.find(key(w.a))));
  for (const p of s.parts) {
    const def = PARTS[p.kind];
    const open = pins.get(p.id)!.flatMap((pt, i) => {
      const r = uf.find(key(pt));
      return pinCount.get(r) === 1 && !wired.has(r) && !named.has(r) ? [i + 1] : [];
    });
    if (def.ground || def.netLabel || def.openPins || open.length === 0) {
      try {
        let model = {};
        if (def.family) {
          const m = resolveModel(def.family, p.model, modelOverrides(p), lib);
          if (!m) throw new Error(`model "${p.model}" not found (import its SPICE library)`);
          model = m.params;
        }
        const unconnected = open.map((n) => n - 1).filter((k) => !serialPins.has(`${p.id}.${k}`));
        elements.push(...def.toElements(p, nets[p.id], { model, lib, open: unconnected }));
      } catch (e) {
        warnings.push(`${p.id}: ${e instanceof Error ? e.message : String(e)} (left out of the simulation)`);
      }
      continue;
    }
    const which = open.length === 1 ? `pin ${open[0]} is` : `pins ${open.join(", ")} are`;
    warnings.push(`${p.id} ${which} not connected (left out of the simulation)`);
  }
  const grounded = s.parts.some((p) => PARTS[p.kind].grounded);
  if (elements.length > 0 && !hasGround && !grounded) warnings.push("No ground: add a ground symbol");

  const netAt = new Map<string, string>();
  for (const k of points.keys()) netAt.set(k, nameOf(uf.find(k)));
  const junctions = [...degree].filter(([, d]) => d >= 3).map(([k]) => points.get(k)!);

  const loose = Object.fromEntries(
    [...pins].map(([id, pts]) => [id, pts.map((pt) => degree.get(key(pt)) === 1)]),
  );

  return { netlist: { elements }, nets, netAt, junctions, loose, warnings };
}
