/**
 * A lit LED is filled with its own colour (red LED red inside, green LED green), not the body
 * fill, and the fill grows stronger with the current; the glow behind it stays. Dark, it keeps
 * the plain body fill.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Part } from "@/editor/model";
import { PRESETS } from "./models";
import { PartView } from "./symbols";

const led = (model: string): Part => ({ id: "D1", kind: "led", at: [0, 0], rot: 0, params: {}, model });
const colourOf = (model: string) => PRESETS.led.find((m) => m.name === model)!.color!;

/** The triangle's inline fill and fill opacity, drawn with forward current `i`. */
function triangle(model: string, i?: number) {
  const svg = renderToStaticMarkup(
    createElement(PartView, { part: led(model), state: i === undefined ? {} : { currents: [i, -i] } }),
  );
  const tag = /<path d="M-12 -11L10 0L-12 11Z"[^>]*>/.exec(svg)![0];
  return {
    svg,
    fill: /fill:([^;"]+)/.exec(tag)?.[1],
    opacity: Number(/fill-opacity:([^;"]+)/.exec(tag)?.[1] ?? NaN),
    lit: tag.includes("data-lit"),
  };
}

describe("lit LED", () => {
  it.each(["Red", "Green"])("%s: the triangle is filled with the LED's colour", (model) => {
    const t = triangle(model, 10e-3);
    expect(t.fill?.toLowerCase()).toBe(colourOf(model).toLowerCase());
    expect(t.lit).toBe(true);
    // The glow behind it stays.
    expect(t.svg).toContain('data-testid="led-glow"');
  });

  it("fills stronger as the current rises, so a dim LED still reads as dim", () => {
    const [dim, mid, full] = [0.2e-3, 5e-3, 20e-3].map((i) => triangle("Red", i).opacity);
    expect(dim).toBeLessThan(mid);
    expect(mid).toBeLessThan(full);
    expect(full).toBe(1);
  });

  it("dark: the plain body fill, no glow", () => {
    for (const i of [undefined, 0]) {
      const t = triangle("Red", i);
      expect(t.fill).toBeUndefined();
      expect(t.lit).toBe(false);
      expect(t.svg).not.toContain("led-glow");
    }
  });
});
