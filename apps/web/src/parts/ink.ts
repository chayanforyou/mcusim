/**
 * Where a rendered part puts ink, for layout checks (tests): `PartView` is
 * rendered to SVG markup and every element becomes canvas-space shapes. Strokes
 * become segments (curves and arcs sampled), closed outlines, circles, rects
 * and text runs become areas. Text extents use the `GLYPH` estimate of
 * `outline.tsx`; stroke widths are ignored. Estimates, not measured from a
 * rendered page.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import { textBox, type Box } from "./outline";
import { PartView, type SymbolState } from "./symbols";

/** A stroke (segment) or a covered area (closed outline); `text` marks a text run's box. */
export type Shape = { seg: [Pt, Pt] } | { area: Pt[]; text?: string };

/** Whether two boxes share area. */
export const hits = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** Whether segment a–b passes through the inside of `box` (Liang–Barsky clipping). */
export function crosses([ax, ay]: Pt, [bx, by]: Pt, [x0, y0, x1, y1]: Box): boolean {
  const [dx, dy] = [bx - ax, by - ay];
  let [t0, t1] = [0, 1];
  for (const [p, q] of [
    [-dx, ax - x0],
    [dx, x1 - ax],
    [-dy, ay - y0],
    [dy, y1 - ay],
  ]) {
    if (p === 0) {
      if (q <= 0) return false;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  return t0 < t1;
}

/** Point-in-polygon (even-odd). */
function inside([x, y]: Pt, poly: Pt[]): boolean {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [poly[i], poly[j]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
  }
  return odd;
}

/** Whether a closed outline and a box share any area. */
export function polygonHits(poly: Pt[], box: Box): boolean {
  const edges = poly.some((a, k) => crosses(a, poly[(k + 1) % poly.length], box));
  return (
    edges || inside([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], poly) || inside(poly[0], corners(box))
  );
}

/** Whether a shape touches the inside of `box`. */
export const shapeHits = (s: Shape, box: Box) =>
  "seg" in s ? crosses(s.seg[0], s.seg[1], box) : polygonHits(s.area, box);

export const corners = ([x0, y0, x1, y1]: Box): Pt[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

export const boundsOf = (pts: Pt[]): Box => [
  Math.min(...pts.map((q) => q[0])),
  Math.min(...pts.map((q) => q[1])),
  Math.max(...pts.map((q) => q[0])),
  Math.max(...pts.map((q) => q[1])),
];

/** A box shrunk by `d` on every side (so shapes that only touch it do not count). */
export const shrink = ([x0, y0, x1, y1]: Box, d: number): Box => [x0 + d, y0 + d, x1 - d, y1 - d];

/** 2-D affine matrix [a, b, c, d, e, f]: (x, y) → (a·x + c·y + e, b·x + d·y + f). */
type M = [number, number, number, number, number, number];
const IDENTITY: M = [1, 0, 0, 1, 0, 0];
const multiply = (m: M, n: M): M => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: M, [x, y]: Pt): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const turn = (deg: number): M => {
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  return [c, s, -s, c, 0, 0];
};
const move = (x: number, y: number): M => [1, 0, 0, 1, x, y];

function parseTransform(t: string | undefined): M {
  let m = IDENTITY;
  for (const [, op, args] of (t ?? "").matchAll(/(\w+)\(([^)]*)\)/g)) {
    const n = args
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (op === "translate") m = multiply(m, move(n[0], n[1] ?? 0));
    else if (op === "rotate")
      m = multiply(
        m,
        multiply(move(n[1] ?? 0, n[2] ?? 0), multiply(turn(n[0]), move(-(n[1] ?? 0), -(n[2] ?? 0)))),
      );
    else if (op === "scale") m = multiply(m, [n[0], 0, 0, n[1] ?? n[0], 0, 0]);
    else if (op === "matrix") m = multiply(m, n as M);
  }
  return m;
}

/** Points of a circular or elliptic arc (SVG endpoint parametrisation), sampled. */
function arcPoints(
  p0: Pt,
  rx: number,
  ry: number,
  phi: number,
  large: boolean,
  sweep: boolean,
  p1: Pt,
): Pt[] {
  if (!rx || !ry) return [p1];
  const [c, s] = [Math.cos((phi * Math.PI) / 180), Math.sin((phi * Math.PI) / 180)];
  const [dx, dy] = [(p0[0] - p1[0]) / 2, (p0[1] - p1[1]) / 2];
  const [x1, y1] = [c * dx + s * dy, -s * dx + c * dy];
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) [rx, ry] = [rx * Math.sqrt(lambda), ry * Math.sqrt(lambda)];
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const k =
    (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
  const [cx1, cy1] = [(k * rx * y1) / ry, (-k * ry * x1) / rx];
  const [cx, cy] = [c * cx1 - s * cy1 + (p0[0] + p1[0]) / 2, s * cx1 + c * cy1 + (p0[1] + p1[1]) / 2];
  const ang = (ux: number, uy: number) => Math.atan2(uy, ux);
  const t0 = ang((x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((-x1 - cx1) / rx, (-y1 - cy1) / ry) - t0;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  return Array.from({ length: 12 }, (_, i) => {
    const t = t0 + (dt * (i + 1)) / 12;
    const [ex, ey] = [rx * Math.cos(t), ry * Math.sin(t)];
    return [cx + c * ex - s * ey, cy + s * ex + c * ey] as Pt;
  });
}

const cubic = (p0: Pt, c1: Pt, c2: Pt, p1: Pt): Pt[] =>
  Array.from({ length: 8 }, (_, i) => {
    const t = (i + 1) / 8;
    const u = 1 - t;
    const at = (k: 0 | 1) =>
      u * u * u * p0[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * p1[k];
    return [at(0), at(1)] as Pt;
  });

/** Sub-paths of SVG path data, as point lists, and whether each is closed. */
export function pathPoints(d: string): { pts: Pt[]; closed: boolean }[] {
  const out: { pts: Pt[]; closed: boolean }[] = [];
  const tokens = [...d.matchAll(/([A-Za-z])|(-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?)/g)];
  let k = 0;
  let cmd = "";
  let cur: Pt = [0, 0];
  let start: Pt = [0, 0];
  let ctrl: Pt | null = null;
  let sub: { pts: Pt[]; closed: boolean } | null = null;
  const num = () => Number(tokens[k++][2]);
  const begin = (p: Pt) => {
    sub = { pts: [p], closed: false };
    out.push(sub);
  };
  const to = (pts: Pt[]) => {
    if (!sub) begin(cur);
    sub!.pts.push(...pts);
    cur = pts[pts.length - 1];
  };
  while (k < tokens.length) {
    if (tokens[k][1]) cmd = tokens[k++][1];
    const rel = cmd === cmd.toLowerCase();
    const base: Pt = rel ? cur : [0, 0];
    const pt = (): Pt => [base[0] + num(), base[1] + num()];
    switch (cmd.toUpperCase()) {
      case "M":
        cur = pt();
        start = cur;
        begin(cur);
        cmd = rel ? "l" : "L";
        ctrl = null;
        break;
      case "L":
        to([pt()]);
        ctrl = null;
        break;
      case "H":
        to([[(rel ? cur[0] : 0) + num(), cur[1]]]);
        ctrl = null;
        break;
      case "V":
        to([[cur[0], (rel ? cur[1] : 0) + num()]]);
        ctrl = null;
        break;
      case "C": {
        const [c1, c2, p] = [pt(), pt(), pt()];
        to(cubic(cur, c1, c2, p));
        ctrl = c2;
        break;
      }
      case "S": {
        const c1: Pt = ctrl ? [2 * cur[0] - ctrl[0], 2 * cur[1] - ctrl[1]] : cur;
        const [c2, p] = [pt(), pt()];
        to(cubic(cur, c1, c2, p));
        ctrl = c2;
        break;
      }
      case "Q":
      case "T": {
        const q: Pt =
          cmd.toUpperCase() === "Q" ? pt() : ctrl ? [2 * cur[0] - ctrl[0], 2 * cur[1] - ctrl[1]] : cur;
        const p = pt();
        const third = (a: Pt, b: Pt): Pt => [a[0] + ((b[0] - a[0]) * 2) / 3, a[1] + ((b[1] - a[1]) * 2) / 3];
        to(cubic(cur, third(cur, q), third(p, q), p));
        ctrl = q;
        break;
      }
      case "A": {
        const [rx, ry, phi, large, sweep] = [num(), num(), num(), num(), num()];
        to(arcPoints(cur, rx, ry, phi, !!large, !!sweep, pt()));
        ctrl = null;
        break;
      }
      case "Z":
        if (sub) (sub as { closed: boolean }).closed = true;
        cur = start;
        sub = null;
        ctrl = null;
        break;
      default:
        throw new Error(`path command ${cmd} not handled`);
    }
  }
  return out;
}

const segs = (pts: Pt[], closed: boolean): Shape[] =>
  pts
    .slice(closed ? 0 : 1)
    .map((p, i) => ({ seg: [closed ? pts[(i + pts.length - 1) % pts.length] : pts[i], p] }));

/** Representative live state, so read-outs (meter values, motor speed) are drawn too. */
export const LIVE: SymbolState = { currents: Array(64).fill(1e-3), reading: 1.234 };

/**
 * Canvas shapes of `part` as drawn (`bare`: without its designator). Hidden
 * ink is left out: the transparent hit area, zero-opacity parts and LED glow.
 */
export function inkOf(part: Part, state: SymbolState = LIVE): Shape[] {
  const svg = renderToStaticMarkup(createElement(PartView, { part, bare: true, state })).replace(
    /<!-- -->/g,
    "",
  );
  return inkOfMarkup(svg);
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");

/** Canvas shapes of SVG markup from `renderToStaticMarkup` (see `inkOf`). */
export function inkOfMarkup(svg: string): Shape[] {
  interface Frame {
    tag: string;
    m: M;
    size: number;
    anchor: string;
    hidden: boolean;
  }
  const stack: Frame[] = [{ tag: "", m: IDENTITY, size: 16, anchor: "start", hidden: false }];
  const shapes: Shape[] = [];
  let text: { at: Pt; dy: number; size: number; anchor: string; m: M; body: string } | null = null;
  for (const [, close, tag, rawAttrs, selfClose, between] of svg.matchAll(
    /<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>([^<]*)/g,
  )) {
    if (close) {
      stack.pop();
      if (tag === "text" && text) {
        const body = decode(text.body);
        if (body.trim()) {
          const [x0, y0, x1, y1] = textBox(text.at[0], text.at[1], body, text.size, {
            anchor: text.anchor as "start",
            dy: text.dy,
          });
          shapes.push({ area: corners([x0, y0, x1, y1]).map((p) => apply(text!.m, p)), text: body });
        }
        text = null;
      } else if (text) text.body += between;
      continue;
    }
    const a = Object.fromEntries(
      [...rawAttrs.matchAll(/([\w:-]+)="([^"]*)"/g)].map((x) => [x[1], decode(x[2])]),
    );
    const top = stack[stack.length - 1];
    const f: Frame = {
      tag,
      m: multiply(top.m, parseTransform(a.transform)),
      size: a["font-size"] ? Number(a["font-size"]) : top.size,
      anchor: a["text-anchor"] ?? top.anchor,
      hidden:
        top.hidden ||
        a.opacity === "0" ||
        a["data-testid"] === "led-glow" ||
        tag === "style" ||
        (a.stroke === "none" &&
          (a.fill === "transparent" || a.fill === "none") &&
          !/\bfill-/.test(a.class ?? "")),
    };
    if (!selfClose) stack.push(f);
    if (f.hidden) {
      if (tag === "text") text = null;
      continue;
    }
    const n = (k: string) => Number(a[k] ?? 0);
    const area = (pts: Pt[]) => shapes.push({ area: pts.map((p) => apply(f.m, p)) });
    switch (tag) {
      case "path":
        for (const { pts, closed } of pathPoints(a.d ?? "")) {
          const p = pts.map((q) => apply(f.m, q));
          if (closed && p.length > 2) shapes.push({ area: p });
          shapes.push(...segs(p, closed));
        }
        break;
      case "line":
        shapes.push({ seg: [apply(f.m, [n("x1"), n("y1")]), apply(f.m, [n("x2"), n("y2")])] });
        break;
      case "circle":
      case "ellipse": {
        const [rx, ry] = tag === "circle" ? [n("r"), n("r")] : [n("rx"), n("ry")];
        area(
          Array.from({ length: 16 }, (_, i) => [
            n("cx") + rx * Math.cos((i * Math.PI) / 8),
            n("cy") + ry * Math.sin((i * Math.PI) / 8),
          ]),
        );
        break;
      }
      case "rect":
      case "foreignObject":
      case "image":
        area(corners([n("x"), n("y"), n("x") + n("width"), n("y") + n("height")]));
        break;
      case "polygon":
      case "polyline": {
        const pts = (a.points ?? "")
          .trim()
          .split(/[\s,]+/)
          .map(Number);
        const p = Array.from({ length: pts.length / 2 }, (_, i): Pt =>
          apply(f.m, [pts[2 * i], pts[2 * i + 1]]),
        );
        if (tag === "polygon") shapes.push({ area: p });
        shapes.push(...segs(p, tag === "polygon"));
        break;
      }
      case "text": {
        const dy = a.dy?.endsWith("em") ? parseFloat(a.dy) * f.size : n("dy");
        text = { at: [n("x"), n("y")], dy, size: f.size, anchor: f.anchor, m: f.m, body: between };
        break;
      }
    }
  }
  return shapes;
}

/** Bounding box of shapes. */
export const shapesBounds = (shapes: Shape[]): Box =>
  boundsOf(shapes.flatMap((s) => ("seg" in s ? s.seg : s.area)));
