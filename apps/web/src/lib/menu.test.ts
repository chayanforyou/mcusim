import { describe, expect, it } from "vitest";
import { nextUsable } from "./menu";

describe("menu keyboard movement", () => {
  const usable = [true, false, true, true, false];

  it("skips unusable entries and wraps", () => {
    expect(nextUsable(usable, 0, 1)).toBe(2);
    expect(nextUsable(usable, 3, 1)).toBe(0);
    expect(nextUsable(usable, 0, -1)).toBe(3);
    expect(nextUsable(usable, 2, -1)).toBe(0);
  });

  it("finds the first and the last entry", () => {
    expect(nextUsable(usable, -1, 1)).toBe(0);
    expect(nextUsable(usable, usable.length, -1)).toBe(3);
  });

  it("returns -1 when nothing is usable", () => {
    expect(nextUsable([false, false], -1, 1)).toBe(-1);
    expect(nextUsable([], -1, 1)).toBe(-1);
  });
});
