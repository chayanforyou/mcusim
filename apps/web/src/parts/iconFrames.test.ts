/**
 * Palette icons fill their box: every palette part's icon drawing (ink inside the viewBox,
 * text left out, as `ink.ts` estimates it from the markup) spans at least `MIN_FILL` of the
 * box in its long direction, centred. Also keeps `iconFrames.ts` in step with the symbols:
 * run with UPDATE_ICON_FRAMES=1 to regenerate it after changing a symbol.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { frameOf, type Frame } from "./iconFrame";
import { ICON_FRAMES } from "./iconFrames";
import { hasGlyph, SymbolIcon } from "./icons";
import { inkOfMarkup, shapesBounds } from "./ink";
import { CATALOG, defaultParams, pinOffsets, type PartKind } from "./registry";
import { SymbolBody } from "./symbols";

const MIN_FILL = 0.8;
const KINDS = [...new Set(CATALOG.flatMap((g) => g.items.flatMap((i) => (i.kind ? [i.kind] : []))))];
const SYMBOLS = KINDS.filter((k) => !hasGlyph(k));

/** Ink of markup without text runs (icons hide text). */
const ink = (svg: string) => inkOfMarkup(svg).filter((s) => !("text" in s && s.text));

function frameFor(kind: PartKind): Frame {
  const svg = renderToStaticMarkup(createElement("svg", null, createElement(SymbolBody, { kind })));
  const pins = pinOffsets({ id: "", kind, at: [0, 0], rot: 0, params: defaultParams(kind) });
  return frameOf(ink(svg), pins);
}

describe("palette icons", () => {
  it("frames are up to date with the symbols", () => {
    const frames = Object.fromEntries(SYMBOLS.map((k) => [k, frameFor(k)]));
    if (process.env.UPDATE_ICON_FRAMES) {
      const file = new URL("./iconFrames.ts", import.meta.url);
      const head = readFileSync(file, "utf8").split("export const ICON_FRAMES")[0];
      const rows = Object.entries(frames).map(([k, f]) => `  ${k}: [${f.join(", ")}],`);
      writeFileSync(
        file,
        `${head}export const ICON_FRAMES: Partial<Record<PartKind, Frame>> = {\n${rows.join("\n")}\n};\n`,
      );
    }
    expect(ICON_FRAMES).toEqual(frames);
  });

  it.each(KINDS)("%s fills its icon box", (kind) => {
    const svg = renderToStaticMarkup(createElement(SymbolIcon, { kind }));
    const [vx, vy, vw, vh] = /viewBox="([^"]+)"/.exec(svg)![1].split(" ").map(Number);
    const [x0, y0, x1, y1] = shapesBounds(ink(svg));
    // What is drawn inside the box (leads beyond it are cut off).
    const [cx0, cy0] = [Math.max(x0, vx), Math.max(y0, vy)];
    const [cx1, cy1] = [Math.min(x1, vx + vw), Math.min(y1, vy + vh)];
    expect(Math.max((cx1 - cx0) / vw, (cy1 - cy0) / vh)).toBeGreaterThanOrEqual(MIN_FILL);
    // Centred: the drawing's middle within a tenth of the box's.
    expect(Math.abs((cx0 + cx1) / 2 - (vx + vw / 2)) / vw).toBeLessThanOrEqual(0.1);
    expect(Math.abs((cy0 + cy1) / 2 - (vy + vh / 2)) / vh).toBeLessThanOrEqual(0.1);
  });
});
