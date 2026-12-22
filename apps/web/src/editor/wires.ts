/**
 * Wire clean-up, run after edits that create or move wires.
 *
 * 1. Collinear wires that overlap or touch are merged, so a line is never
 *    drawn twice. A merged line is still cut where something else connects
 *    (a pin, another wire's end, a wire passing through), so connectivity
 *    never changes.
 * 2. Dead-end stubs left behind by a drag are removed: a wire whose end sits
 *    on a point the drag touched and connects to nothing else. One that
 *    something joins along the way is only shortened to that point.
 */
import { samePoint, pointKey, onSegmentInterior, type Pt } from "./geometry";
import type { Wire } from "./model";
import { nextId } from "./ids";

type Seg = readonly [Pt, Pt];

/** Line a segment lies on: `h:<y>` or `v:<x>`. Undefined for zero-length or diagonal ones. */
function lineOf([a, b]: Seg): string | undefined {
  if (samePoint(a, b)) return undefined;
  if (a[1] === b[1]) return `h:${a[1]}`;
  if (a[0] === b[0]) return `v:${a[0]}`;
  return undefined;
}

function mergeCollinear(segs: Seg[], pins: Pt[]): Seg[] {
  const groups = new Map<string, Seg[]>();
  const other: Seg[] = [];
  for (const s of segs) {
    const line = lineOf(s);
    if (line) groups.set(line, [...(groups.get(line) ?? []), s]);
    else if (!samePoint(s[0], s[1])) other.push(s);
  }
  const pinKeys = new Set(pins.map(pointKey));
  const out: Seg[] = [...other];
  for (const [line, group] of groups) {
    const horizontal = line.startsWith("h");
    const c = Number(line.slice(2));
    const pos = (p: Pt) => (horizontal ? p[0] : p[1]);
    const at = (t: number): Pt => (horizontal ? [t, c] : [c, t]);
    const rest = segs.filter((s) => lineOf(s) !== line);
    // A point on this line where something outside the group connects.
    const anchored = (p: Pt) =>
      pinKeys.has(pointKey(p)) ||
      rest.some(([a, b]) => samePoint(a, p) || samePoint(b, p) || onSegmentInterior(p, a, b));

    const spans = group
      .map(([a, b]) => [Math.min(pos(a), pos(b)), Math.max(pos(a), pos(b))] as [number, number])
      .sort((x, y) => x[0] - y[0]);
    const ends = new Set(group.flatMap(([a, b]) => [pos(a), pos(b)]));
    const merged: [number, number][] = [];
    for (const s of spans) {
      const last = merged[merged.length - 1];
      if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
      else merged.push([...s]);
    }
    for (const [lo, hi] of merged) {
      const cuts = [...ends].filter((t) => t > lo && t < hi && anchored(at(t))).sort((x, y) => x - y);
      const stops = [lo, ...cuts, hi];
      for (let i = 1; i < stops.length; i++) out.push([at(stops[i - 1]), at(stops[i])]);
    }
  }
  return out;
}

/** Remove dead-end wires whose free end is in `touched` (repeats, as removals free more ends). */
function pruneStubs(segs: Seg[], pins: Pt[], touched: Set<string>): Seg[] {
  const pinKeys = new Set(pins.map(pointKey));
  let live = [...segs];
  const free = (p: Pt, self: Seg) =>
    !pinKeys.has(pointKey(p)) &&
    !live.some(
      (s) => s !== self && (samePoint(s[0], p) || samePoint(s[1], p) || onSegmentInterior(p, s[0], s[1])),
    );
  for (let changed = true; changed;) {
    changed = false;
    for (const s of live) {
      const end = [0, 1].find((i) => touched.has(pointKey(s[i])) && free(s[i], s));
      if (end === undefined) continue;
      // Keep the part of it up to the nearest pin or wire end on it (a label, a T-junction).
      const [tip, kept] = [s[end], s[1 - end]];
      const far = (p: Pt) => Math.abs(p[0] - tip[0]) + Math.abs(p[1] - tip[1]);
      const on = [...pins, ...live.flat()]
        .filter((p) => onSegmentInterior(p, s[0], s[1]))
        .sort((p, q) => far(p) - far(q))[0];
      live = live.flatMap((x) => (x !== s ? [x] : on ? [(end === 0 ? [on, kept] : [kept, on]) as Seg] : []));
      changed = true;
      break;
    }
  }
  return live;
}

/**
 * Clean `wires`, keeping the ids of unchanged wires. `touched` holds point keys
 * a drag moved; stubs ending there are pruned.
 */
export function cleanWires(wires: Wire[], pins: Pt[], touched = new Set<string>()): Wire[] {
  const segs = pruneStubs(
    mergeCollinear(
      wires.map((wire) => [wire.a, wire.b] as Seg),
      pins,
    ),
    pins,
    touched,
  );
  const same = (wire: Wire, [a, b]: Seg) =>
    (samePoint(wire.a, a) && samePoint(wire.b, b)) || (samePoint(wire.a, b) && samePoint(wire.b, a));
  const unused = new Set(wires.map((wire) => wire.id));
  const exact = segs.map((s) => wires.find((wire) => unused.has(wire.id) && same(wire, s)));
  exact.forEach((w) => w && unused.delete(w.id));
  const spare = [...unused];
  const taken = wires.map((wire) => wire.id);
  return segs.map((s, i) => {
    const kept = exact[i];
    if (kept) return kept;
    const id = spare.shift() ?? nextId("w", taken);
    taken.push(id);
    return { id, a: s[0], b: s[1] };
  });
}
