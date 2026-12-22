/** Grid geometry shared by the editor model and the canvas. */

export type Pt = readonly [number, number];

/** Grid pitch in world units. Every pin and wire end sits on the grid. */
export const GRID = 20;

/** Rotation in quarter turns, clockwise on screen (y points down). */
export type Rot = 0 | 1 | 2 | 3;

export const snap = (v: number) => Math.round(v / GRID) * GRID;
export const snapPt = ([x, y]: Pt): Pt => [snap(x), snap(y)];
export const pointKey = ([x, y]: Pt) => `${x},${y}`;
export const samePoint = (a: Pt, b: Pt) => a[0] === b[0] && a[1] === b[1];
export const addPoints = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];

/** Rotate a local offset by `rot` quarter turns (clockwise on screen). */
export function rotate([x, y]: Pt, rot: Rot): Pt {
  switch (rot) {
    case 0:
      return [x, y];
    case 1:
      return [-y, x];
    case 2:
      return [-x, -y];
    case 3:
      return [y, -x];
  }
}

/** True if `p` lies on segment `a`-`b`, endpoints excluded. */
export function onSegmentInterior(p: Pt, a: Pt, b: Pt): boolean {
  if (samePoint(p, a) || samePoint(p, b)) return false;
  const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  if (cross !== 0) return false;
  return (
    p[0] >= Math.min(a[0], b[0]) &&
    p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) &&
    p[1] <= Math.max(a[1], b[1])
  );
}

/** Distance from `p` to segment `a`-`b`. */
export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * Orthogonal route from `a` to `b`: one segment if aligned, otherwise an L
 * (horizontal first, or vertical first if `verticalFirst`).
 */
export function route(a: Pt, b: Pt, verticalFirst = false): [Pt, Pt][] {
  if (samePoint(a, b)) return [];
  if (a[0] === b[0] || a[1] === b[1]) return [[a, b]];
  const corner: Pt = verticalFirst ? [a[0], b[1]] : [b[0], a[1]];
  return [
    [a, corner],
    [corner, b],
  ];
}
