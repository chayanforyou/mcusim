import { describe, expect, it } from "vitest";
import type { Rot } from "@/editor/geometry";
import { FLAG_FONT, FLAG_FONT_MIN, FLAG_LENGTH, FLAG_THICK, fitFlagText, netFlag } from "./netFlag";

const size = (rot: Rot) => {
  const o = netFlag({ at: [100, 100], rot }).outline;
  const span = (i: 0 | 1) => Math.max(...o.map((q) => q[i])) - Math.min(...o.map((q) => q[i]));
  return [span(0), span(1)].sort((a, b) => a - b);
};

describe("net-label flag", () => {
  it("has one size in every rotation, thinner than a grid step", () => {
    for (const rot of [0, 1, 2, 3] as Rot[]) expect(size(rot)).toEqual([FLAG_THICK, FLAG_LENGTH]);
    expect(FLAG_THICK).toBeLessThan(20);
  });

  it("starts at the pin and ends two grid steps away", () => {
    const f = netFlag({ at: [100, 100], rot: 3 });
    expect(f.outline[0]).toEqual([100, 100]);
    expect(f.end).toEqual([100, 60]);
    expect(f.vertical).toBe(true);
  });

  it("keeps short names at full size", () => {
    expect(fitFlagText("vcc")).toEqual({ text: "vcc", size: FLAG_FONT, cut: false });
    expect(fitFlagText("gnd5")).toEqual({ text: "gnd5", size: FLAG_FONT, cut: false });
  });

  it("shrinks longer names, then cuts them with an ellipsis", () => {
    const five = fitFlagText("sclk1");
    expect(five.cut).toBe(false);
    expect(five.size).toBeLessThan(FLAG_FONT);
    expect(five.size).toBeGreaterThanOrEqual(FLAG_FONT_MIN);
    expect(fitFlagText("reset_n")).toEqual({ text: "rese…", size: FLAG_FONT_MIN, cut: true });
  });
});
