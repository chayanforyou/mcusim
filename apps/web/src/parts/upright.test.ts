import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Part } from "@/editor/model";
import { defaultParams, PARTS, type PartKind } from "./registry";
import { PartView } from "./symbols";

/** Determinant of each `<text>`'s total transform: negative where it would read mirrored. */
function textSigns(part: Part): { sign: number; up: boolean }[] {
  const svg = renderToStaticMarkup(createElement(PartView, { part, bare: true }));
  const stack: DOMMatrixLike[] = [[1, 0, 0, 1]];
  const out: { sign: number; up: boolean }[] = [];
  for (const [, close, tag, attrs, self] of svg.matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g)) {
    if (close) {
      stack.pop();
      continue;
    }
    let m = stack[stack.length - 1];
    for (const [, op, args] of (attrs.match(/transform="([^"]*)"/)?.[1] ?? "").matchAll(
      /(\w+)\(([^)]*)\)/g,
    )) {
      const n = args.split(/[\s,]+/).map(Number);
      const [c, s] = [Math.cos((n[0] * Math.PI) / 180), Math.sin((n[0] * Math.PI) / 180)];
      if (op === "rotate") m = mul(m, [c, s, -s, c]);
      if (op === "scale") m = mul(m, [n[0], 0, 0, n[1] ?? n[0]]);
    }
    // Reading direction: right or up the page, never left (upside down) or down.
    if (tag === "text") out.push({ sign: m[0] * m[3] - m[1] * m[2], up: m[0] > 1e-9 || m[1] < -1e-9 });
    if (!self) stack.push(m);
  }
  return out;
}
type DOMMatrixLike = [number, number, number, number];
const mul = ([a, b, c, d]: DOMMatrixLike, [e, f, g, h]: DOMMatrixLike): DOMMatrixLike => [
  a * e + c * f,
  b * e + d * f,
  a * g + c * h,
  b * g + d * h,
];

describe("text in a flipped or half-turned part", () => {
  const kinds = (Object.keys(PARTS) as PartKind[]).filter((k) => k !== "label");
  it.each(kinds)("%s reads the right way", (kind) => {
    for (const [rot, flip] of [
      [0, true],
      [1, true],
      [2, true],
      [3, true],
      [2, false],
    ] as const) {
      const model = PARTS[kind].types?.[0].name;
      const part: Part = { id: "X1", kind, at: [0, 0], rot, flip, params: defaultParams(kind), model };
      for (const t of textSigns(part)) {
        expect(t.sign).toBeGreaterThan(0);
        expect(t.up).toBe(true);
      }
    }
  });
});
