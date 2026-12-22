/**
 * A wire as the user sees it: the run of straight pieces between two connections (pins,
 * junctions or open ends), and moving its pieces, corners and ends by their handles.
 */
import { addPoints, samePoint, pointKey, onSegmentInterior, type Pt } from "./geometry";
import type { Schematic, Selection, Wire } from "./model";
import { connectivity, pinPositions } from "./netlist";
import { nextId } from "./ids";
import { routeClear, type Seg } from "./router";
import { cleanWires } from "./wires";

export interface WireRun {
  /** Its wires, the one asked for first. */
  ids: string[];
  /** Its corners in order, ends included. */
  points: Pt[];
}

/** A corner or end of a run (index into `points`), or the piece from point `index` to the next. */
export interface RunHandle {
  kind: "point" | "piece";
  index: number;
}

const onSegment = (p: Pt, [a, b]: Seg) => samePoint(p, a) || samePoint(p, b) || onSegmentInterior(p, a, b);
const pieces = (points: Pt[]): Seg[] => points.slice(1).map((p, i): Seg => [points[i], p]);

/** `points` without repeats and points on a straight line (also where the line doubles back). */
function simplify(points: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of points) {
    if (out.length && samePoint(out[out.length - 1], p)) continue;
    const [a, b] = out.slice(-2);
    if (b && ((a[0] === b[0] && b[0] === p[0]) || (a[1] === b[1] && b[1] === p[1]))) out.pop();
    if (!out.length || !samePoint(out[out.length - 1], p)) out.push(p);
  }
  return out;
}

/** The run wire `id` belongs to: followed through every joint of just two wires. */
export function wireRun(schematic: Schematic, id: string): WireRun | undefined {
  const first = schematic.wires.find((wire) => wire.id === id);
  if (!first) return undefined;
  const pins = new Set(schematic.parts.flatMap(pinPositions).map(pointKey));
  const ends = new Map<string, Wire[]>();
  for (const wire of schematic.wires)
    for (const p of [wire.a, wire.b]) ends.set(pointKey(p), [...(ends.get(pointKey(p)) ?? []), wire]);

  const ids = [id];
  /** Points beyond `at`, walking away from `from`. */
  const walk = (from: Wire, at: Pt): Pt[] => {
    const met = ends.get(pointKey(at))!;
    const next = met.find((wire) => wire !== from);
    const joint =
      met.length > 2 ||
      pins.has(pointKey(at)) ||
      schematic.wires.some((wire) => onSegmentInterior(at, wire.a, wire.b));
    if (!next || joint || ids.includes(next.id)) return [];
    ids.push(next.id);
    const far = samePoint(next.a, at) ? next.b : next.a;
    return [far, ...walk(next, far)];
  };
  const after = walk(first, first.b);
  const before = walk(first, first.a);
  return { ids, points: simplify([...before.reverse(), first.a, first.b, ...after]) };
}

/** The run `sel` consists of, if it is exactly one. */
export function selectedRun(schematic: Schematic, sel: Selection): WireRun | undefined {
  if (sel.parts.length || sel.notes?.length || !sel.wires.length) return undefined;
  const run = wireRun(schematic, sel.wires[0]);
  return run?.ids.length === sel.wires.length && run.ids.every((id) => sel.wires.includes(id))
    ? run
    : undefined;
}

/** Every handle of a run with its place: its points, then the middles of its pieces. */
export function runHandles({ points }: WireRun): { handle: RunHandle; at: Pt }[] {
  return [
    ...points.map((at, index) => ({ handle: { kind: "point" as const, index }, at })),
    ...pieces(points).map(([a, b], index) => ({
      handle: { kind: "piece" as const, index },
      at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Pt,
    })),
  ];
}

/** True if the parts' pins are joined the same way in both (net names may differ). */
function sameWiring(a: Schematic, b: Schematic): boolean {
  const [na, nb] = [connectivity(a).nets, connectivity(b).nets];
  const [there, back] = [new Map<string, string>(), new Map<string, string>()];
  return a.parts.every((part) =>
    na[part.id].every((n, i) => {
      const m = nb[part.id][i];
      if (!there.has(n) && !back.has(m)) {
        there.set(n, m);
        back.set(m, n);
      }
      return there.get(n) === m && back.get(m) === n;
    }),
  );
}

/** The run's points with `handle` moved by `delta`; both ends stay unless an end is what moves. */
function movedPoints(points: Pt[], handle: RunHandle, delta: Pt): Pt[] {
  const last = points.length - 1;
  // A piece only moves sideways; the pieces at a moved point both do.
  const shifts = pieces(points).map(([a, b], i): Pt => {
    const moves = handle.kind === "piece" ? i === handle.index : i === handle.index || i === handle.index - 1;
    if (!moves) return [0, 0];
    return a[1] === b[1] ? [0, delta[1]] : [delta[0], 0];
  });
  const isMoved = (i: number) => handle.kind === "point" && handle.index === i;
  const inner = points.map((p, i): Pt =>
    addPoints(addPoints(p, shifts[i - 1] ?? [0, 0]), shifts[i] ?? [0, 0]),
  );
  const head = isMoved(0) ? [addPoints(points[0], delta)] : [points[0]];
  const tail = isMoved(last) ? [addPoints(points[last], delta)] : [points[last]];
  return simplify([...head, ...inner, ...tail]);
}

/** The document after a handle was moved, and a point on what was moved. */
export interface Reshaped {
  schematic: Schematic;
  at: Pt;
}

/**
 * Move `handle` of `run` by `delta`. What joins the run along the way stays connected. Null if
 * the move would join another net or cut one; only a dragged end may change connections.
 */
export function reshapeRun(s: Schematic, run: WireRun, handle: RunHandle, delta: Pt): Reshaped | null {
  const { points } = run;
  if (pieces(points).some(([a, b]) => a[0] !== b[0] && a[1] !== b[1])) return null;
  const path = pieces(movedPoints(points, handle, delta));
  if (path.length === 0) return null;

  const taken = s.wires.map((wire) => wire.id);
  const spare = [...run.ids];
  const wire = ([a, b]: Seg): Wire => {
    const id = spare.shift() ?? nextId("w", taken);
    taken.push(id);
    return { id, a, b };
  };
  const others = s.wires.filter((wire) => !run.ids.includes(wire.id));
  const pins = s.parts.flatMap(pinPositions);
  const wires = [...others, ...path.map(wire)];

  // Pins and wire ends that sat on the run get a wire to where it runs now.
  const { netAt } = connectivity(s);
  const net = netAt.get(pointKey(points[0]));
  const foreign = others
    .filter((wire) => netAt.get(pointKey(wire.a)) !== net)
    .map((wire): Seg => [wire.a, wire.b]);
  const obstacles = {
    points: [...pins.filter((p) => netAt.get(pointKey(p)) !== net), ...foreign.flat()],
    wires: foreign,
    bodies: [],
  };
  const joints = new Map(
    [...pins, ...others.flatMap((wire) => [wire.a, wire.b])].map((p) => [pointKey(p), p]),
  );
  for (const p of joints.values()) {
    if (!pieces(points).some(([a, b]) => onSegmentInterior(p, a, b)) || path.some((l) => onSegment(p, l)))
      continue;
    const legs = routeClear(p, nearest(p, path), obstacles);
    if (!legs) return null;
    wires.push(...legs.map(wire));
  }

  const schematic = { ...s, wires: cleanWires(wires, pins) };
  const isEnd = handle.kind === "point" && (handle.index === 0 || handle.index === points.length - 1);
  if (!isEnd && !sameWiring(s, schematic)) return null;
  const [a, b] = pieces(points)[Math.min(handle.index, points.length - 2)];
  const from: Pt = handle.kind === "point" ? points[handle.index] : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  return { schematic, at: nearest(addPoints(from, delta), path) };
}

/** The point on the orthogonal `path` closest to `p`. */
function nearest(p: Pt, path: Seg[]): Pt {
  const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b));
  const on = path.map(([a, b]): Pt => [clamp(p[0], a[0], b[0]), clamp(p[1], a[1], b[1])]);
  const far = (q: Pt) => Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]);
  return on.reduce((best, q) => (far(q) < far(best) ? q : best));
}

/** The run that passes through `at`. */
export function runAt(schematic: Schematic, at: Pt): WireRun | undefined {
  const w = schematic.wires.find((q) => onSegment(at, [q.a, q.b]));
  return w && wireRun(schematic, w.id);
}
