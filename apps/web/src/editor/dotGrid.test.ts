import { describe, expect, it } from "vitest";
import { dotGrid } from "./dotGrid";
import { GRID } from "./geometry";

describe("dotGrid", () => {
  it("draws dots at half the snap step at 100 %", () => {
    expect(dotGrid(1)).toMatchObject({ pitch: GRID / 2, r: 0.75 });
  });

  it("keeps dots the same size on screen", () => {
    expect(dotGrid(2)!.r * 2).toBeCloseTo(dotGrid(1)!.r);
  });

  it("drops to coarser pitches when zoomed out, then hides", () => {
    expect(dotGrid(0.5)!.pitch).toBe(GRID);
    expect(dotGrid(0.25)!.pitch).toBe(GRID * 5);
    expect(dotGrid(0.05)).toBeNull();
  });

  it("fades a pitch in as it opens up", () => {
    expect(dotGrid(0.7)!.opacity).toBeLessThan(dotGrid(1.4)!.opacity);
    expect(dotGrid(3)!.opacity).toBe(1);
  });
});
