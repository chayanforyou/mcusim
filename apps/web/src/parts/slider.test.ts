import { describe, expect, it } from "vitest";
import type { Pt, Rot } from "@/editor/geometry";
import { dragFraction, POSITION, type Slider } from "./slider";

const LUX: Slider = { key: "lux", min: 1, max: 100, log: true };

describe("dragging a slider part", () => {
  it.each<[Rot, Pt]>([
    [0, [0.5, 0]],
    [1, [0, 0.5]],
    [2, [-0.5, 0]],
    [3, [0, -0.5]],
  ])("a wiper turned by %i follows a drag along the part, and only that", (rot, along) => {
    expect(dragFraction(POSITION, along, rot)).toBeCloseTo(0.5, 9);
    expect(dragFraction(POSITION, [-along[0], -along[1]], rot)).toBeCloseTo(-0.5, 9);
    expect(dragFraction(POSITION, [along[1], along[0]], rot)).toBeCloseTo(0, 9);
  });

  it("a sensor reads more up or to the right, however it is turned", () => {
    for (const rot of [0, 1, 2, 3] as Rot[]) {
      expect(dragFraction(LUX, [0.5, 0], rot)).toBeCloseTo(0.5, 9);
      expect(dragFraction(LUX, [0, -0.5], rot)).toBeCloseTo(0.5, 9);
    }
  });
});
