/**
 * Orthogonal wire routing that makes no new connection. A straight line or an L is used when it
 * is clear and passes no part; otherwise the cheapest detour on the grid (short, few bends).
 */
import { samePoint, GRID, onSegmentInterior, route, type Pt } from "./geometry";

export type Seg = readonly [Pt, Pt];

/** What a route has to respect. */
export interface Obstacles {
  /** Points it may not touch: other nets' pins and wire ends, moved part bodies. */
  points: Pt[];
  /** Other nets' wires: it may cross them, but not run along them or turn on them. */
  wires: Seg[];
  /** Part areas (corner to corner) a detour goes around if it can. */
  bodies: Seg[];
}

/** Some modules have pins half way between grid points: near them the search uses half steps. */
const HALF = GRID / 2;
/** Costs of a detour, in half steps of length. */
const BEND = 6;
const BEND_OFF_GRID = 10;
const THROUGH_BODY = 6; // per half step
/** Grid steps a detour may go beyond everything on the sheet. */
const MARGIN = 3;

/** Positive-length collinear overlap between two orthogonal segments. */
function overlaps([a, b]: Seg, [c, d]: Seg): boolean {
  const h = a[1] === b[1];
  if (h !== (c[1] === d[1]) || (h ? a[1] !== c[1] : a[0] !== c[0])) return false;
  const i = h ? 0 : 1;
  const lo = Math.max(Math.min(a[i], b[i]), Math.min(c[i], d[i]));
  const hi = Math.min(Math.max(a[i], b[i]), Math.max(c[i], d[i]));
  return hi > lo;
}

/** True if `legs` make no connection to an obstacle (their two ends are the caller's business). */
function isClear(legs: Seg[], { points, wires }: Obstacles): boolean {
  const corners = legs.slice(1).map(([p]) => p);
  return legs.every(
    (leg) =>
      points.every((p) => !onSegmentInterior(p, leg[0], leg[1]) && !corners.some((c) => samePoint(c, p))) &&
      wires.every((w) => !overlaps(leg, w) && !corners.some((c) => onSegmentInterior(c, w[0], w[1]))),
  );
}

/** Points every `pitch` along an orthogonal segment, ends included. */
function pointsAlong([a, b]: Seg, pitch: number): Pt[] {
  const [dx, dy] = [Math.sign(b[0] - a[0]) * pitch, Math.sign(b[1] - a[1]) * pitch];
  const n = Math.floor(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / pitch);
  return Array.from({ length: n + 1 }, (_, i): Pt => [a[0] + i * dx, a[1] + i * dy]);
}

/** True if `p` is in (or on the edge of) one of the part areas. */
const inBody = ([x, y]: Pt, bodies: Seg[]) =>
  bodies.some(([p, q]) => x >= p[0] && x <= q[0] && y >= p[1] && y <= q[1]);

/** Cell flags of the search grid. */
const BLOCKED = 1;
const ON_WIRE = 2;
const IN_BODY = 4;
/** Another net's wire runs from this cell to the next one right / down. */
const WIRE_RIGHT = 8;
const WIRE_DOWN = 16;

/** Cheapest grid path from `a` to `b` around the obstacles (Dijkstra; costs are small integers). */
function detour(a: Pt, b: Pt, { points, wires, bodies }: Obstacles): Seg[] | undefined {
  const isOn = (pitch: number) => (p: Pt) => p[0] % pitch === 0 && p[1] % pitch === 0;
  const ends = [a, b, ...points, ...wires.flat()];
  const pitch = ends.every(isOn(GRID)) ? GRID : HALF;
  const onGrid = isOn(pitch);
  if (!onGrid(a) || !onGrid(b)) return undefined;

  // The sheet as cells, numbered row by row.
  const range = (i: 0 | 1): [number, number] => {
    let [lo, hi] = [Math.min(a[i], b[i]), Math.max(a[i], b[i])];
    const see = (p: Pt) => ([lo, hi] = [Math.min(lo, p[i]), Math.max(hi, p[i])]);
    points.forEach(see);
    for (const [p, q] of [...wires, ...bodies]) [p, q].forEach(see);
    const first = a[i] - (Math.ceil((a[i] - lo) / pitch) + MARGIN) * pitch;
    return [first, Math.ceil((hi - first) / pitch) + MARGIN + 1];
  };
  const [[x0, width], [y0, height]] = [range(0), range(1)];
  const cellOf = ([x, y]: Pt) => ((y - y0) / pitch) * width + (x - x0) / pitch;
  const pointOf = (c: number): Pt => [x0 + (c % width) * pitch, y0 + Math.floor(c / width) * pitch];

  const cells = new Uint8Array(width * height);
  for (const p of points) if (onGrid(p)) cells[cellOf(p)] |= BLOCKED;
  for (const [p, q] of wires) {
    if (!onGrid(p) || (p[0] === q[0]) === (p[1] === q[1])) continue;
    const row = pointsAlong([p, q], pitch).map(cellOf);
    row.forEach((c, i) => {
      cells[c] |= ON_WIRE;
      if (i > 0) cells[Math.min(c, row[i - 1])] |= p[1] === q[1] ? WIRE_RIGHT : WIRE_DOWN;
    });
  }
  for (const [p, q] of bodies)
    for (let y = p[1]; y <= q[1]; y += pitch)
      for (let x = p[0]; x <= q[0]; x += pitch) if (onGrid([x, y])) cells[cellOf([x, y])] |= IN_BODY;

  // A state is a cell and the direction it was entered in (right, down, left, up).
  const step = [1, width, -1, -width];
  const [start, goal] = [cellOf(a), cellOf(b)];
  const from = new Int32Array(cells.length * 4).fill(-1);
  const best = new Int32Array(cells.length * 4).fill(2 ** 31 - 1);
  // Queue by cost: `queue[c]` holds the states reached at cost c.
  const queue: number[][] = [];
  const extend = (cell: number, dir: number, cost: number, state: number) => {
    const next = cell + step[dir];
    const [x, y] = [next % width, Math.floor(next / width)];
    if (x === 0 || x === width - 1 || y <= 0 || y >= height - 1) return;
    const along = dir % 2 === 0 ? WIRE_RIGHT : WIRE_DOWN;
    if (cells[Math.min(cell, next)] & along) return;
    if (next !== goal && (next === start || cells[next] & BLOCKED)) return;
    const c = cost + (pitch / HALF) * (next !== goal && cells[next] & IN_BODY ? 1 + THROUGH_BODY : 1);
    const to = next * 4 + dir;
    if (c >= best[to]) return;
    best[to] = c;
    from[to] = state;
    (queue[c] ??= []).push(to);
  };
  step.forEach((_, dir) => extend(start, dir, 0, -1));
  for (let cost = 1; cost < queue.length; cost++) {
    for (const state of queue[cost] ?? []) {
      if (best[state] < cost) continue;
      const [cell, dir] = [state >> 2, state & 3];
      if (cell === goal) return legsTo(state);
      extend(cell, dir, cost, state);
      if (cells[cell] & ON_WIRE) continue;
      const bend = cost + (isOn(GRID)(pointOf(cell)) ? BEND : BEND_OFF_GRID);
      extend(cell, (dir + 1) % 4, bend, state);
      extend(cell, (dir + 3) % 4, bend, state);
    }
  }
  return undefined;

  /** The straight legs of the path that ends in `state`. */
  function legsTo(state: number): Seg[] {
    const corners = [b];
    for (let s = state; from[s] >= 0; s = from[s])
      if ((from[s] & 3) !== (s & 3)) corners.unshift(pointOf(from[s] >> 2));
    corners.unshift(a);
    return corners.slice(1).map((p, i): Seg => [corners[i], p]);
  }
}

/** Legs of a wire from `a` to `b`, or undefined if every way would connect to something else. */
export function routeClear(a: Pt, b: Pt, obstacles: Obstacles): Seg[] | undefined {
  if (samePoint(a, b)) return [];
  const offBodies = (legs: Seg[]) =>
    legs
      .flatMap((l) => pointsAlong(l, HALF))
      .every((p) => samePoint(p, a) || samePoint(p, b) || !inBody(p, obstacles.bodies));
  const simple = [route(a, b), route(a, b, true)].filter((legs) => isClear(legs, obstacles));
  return simple.find(offBodies) ?? detour(a, b, obstacles) ?? simple[0];
}
