/**
 * A selected (or hovered) part, net labels included, is drawn whole in `--selected` (the
 * owner's request): `PartView` adds the
 * `marked` class, which points every colour the part's strokes and text read
 * (currentColor, --part, --pin-lead, --pin, --muted, --faint) at `--selected`. Checked here
 * for each lead style (schematic symbol, chip box, board, module): every colour an element
 * names is one the class overrides, or a body fill (--panel, --surface), or none.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Part } from "@/editor/model";
import { defaultParams, type PartKind } from "./registry";
import { PartView, MARKED } from "./symbols";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

/** Custom properties the `.marked` rule sets to `var(--selected)`, and whether it sets `color`. */
function selectedRule() {
  const body = /\.marked\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const set = [...body.matchAll(/(--[a-z-]+|color):\s*var\(--selected\)/g)].map((m) => m[1]);
  return { vars: new Set(set.filter((s) => s.startsWith("--"))), color: set.includes("color") };
}

/** Body fills that keep their colour when selected. */
const BODY = new Set(["--panel", "--surface"]);
/** Tailwind colour classes as the variable (or currentColor) they paint with. */
const CLASS_VAR: Record<string, string> = {
  "fill-current": "currentColor",
  "stroke-current": "currentColor",
  "fill-panel": "--panel",
  "fill-surface": "--surface",
  "fill-muted": "--muted",
  "stroke-muted": "--muted",
};

/** Every colour named in `svg` (attributes, inline styles, colour classes), as a variable or keyword. */
function colours(svg: string): string[] {
  const out: string[] = [];
  const add = (v: string) => {
    const m = /^var\((--[a-z0-9-]+)\)$/.exec(v.trim());
    out.push(m ? m[1] : v.trim());
  };
  for (const tag of svg.match(/<[a-zA-Z][^>]*>/g) ?? []) {
    for (const m of tag.matchAll(/ (fill|stroke|color)="([^"]*)"/g)) add(m[2]);
    for (const m of tag.matchAll(/(?:^|[;"\s])(fill|stroke|color):([^;"]*)/g)) add(m[2]);
    for (const cls of / class="([^"]*)"/.exec(tag)?.[1].split(/\s+/) ?? []) {
      const arb = /^(?:fill|stroke|text)-\[(var\(--[a-z0-9-]+\))\]$/.exec(cls);
      if (arb) add(arb[1]);
      else if (CLASS_VAR[cls]) add(CLASS_VAR[cls]);
      else if (/^(fill|stroke)-/.test(cls) || cls === "text-accent") out.push(cls);
    }
  }
  return out;
}

const partOf = (kind: PartKind, model?: string): Part => ({
  id: "X1",
  kind,
  at: [0, 0],
  rot: 0,
  params: defaultParams(kind),
  ...(model ? { model } : {}),
});

describe("selected part colour", () => {
  it("--selected is its own red in both themes, not the brand", () => {
    const values = [...css.matchAll(/--selected:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(values).toEqual(["#d11a1a", "#ff5a5a"]);
    const { vars, color } = selectedRule();
    expect(color).toBe(true);
    expect([...vars].sort()).toEqual([
      "--faint",
      "--muted",
      "--note-ink",
      "--part",
      "--pin",
      "--pin-lead",
      "--wire",
    ]);
  });

  it.each([
    ["resistor (schematic symbol)", partOf("resistor")],
    ["CD4017 (chip box)", partOf("chip", "CD4017")],
    ["NodeMCU (board)", partOf("nodemcu")],
    ["MAX7219 (module)", partOf("max7219")],
    ["ATmega328P (MCU package)", partOf("atmega328p")],
    ["net label", { ...partOf("label"), text: "VCC" }],
  ])("%s: every stroke and text reads a colour the selection overrides", (_, part) => {
    const svg = renderToStaticMarkup(
      createElement(PartView, { part, selected: true, className: "text-[var(--part)]" }),
    );
    expect(svg).toContain(MARKED);
    const { vars } = selectedRule();
    const left = colours(svg).filter(
      (c) => !(c === "currentColor" || c === "none" || c === "transparent" || vars.has(c) || BODY.has(c)),
    );
    expect(left).toEqual([]);
    // Not selected, the class is absent.
    expect(renderToStaticMarkup(createElement(PartView, { part }))).not.toContain(MARKED);
  });
});
