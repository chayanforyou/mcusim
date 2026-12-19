import { describe, expect, it } from "vitest";
import type { Schematic } from "@/editor/model";
import { gridStep, schematicBox } from "./view";

describe("schematicBox", () => {
  it("is null for an empty schematic", () => {
    expect(schematicBox({ version: 1, parts: [], wires: [] } as unknown as Schematic)).toBeNull();
  });

  it("holds every wire end, padded", () => {
    const s = {
      version: 1,
      parts: [],
      wires: [
        { id: "w1", a: [0, 0], b: [100, 0] },
        { id: "w2", a: [100, 0], b: [100, 40] },
      ],
    } as unknown as Schematic;
    expect(schematicBox(s, 10)).toEqual({ x: -10, y: -10, w: 120, h: 60 });
  });
});

describe("gridStep", () => {
  // 10 cards in 4 columns: rows 0-3, 4-7, 8-9.
  it("moves by one sideways and by a row up and down", () => {
    expect(gridStep("ArrowRight", 1, 10, 4)).toBe(2);
    expect(gridStep("ArrowLeft", 1, 10, 4)).toBe(0);
    expect(gridStep("ArrowDown", 1, 10, 4)).toBe(5);
    expect(gridStep("ArrowUp", 5, 10, 4)).toBe(1);
  });

  it("stops at the edges", () => {
    expect(gridStep("ArrowLeft", 0, 10, 4)).toBe(0);
    expect(gridStep("ArrowUp", 2, 10, 4)).toBe(2);
    expect(gridStep("ArrowDown", 7, 10, 4)).toBe(7);
    expect(gridStep("ArrowRight", 9, 10, 4)).toBe(9);
  });

  it("jumps to the ends and ignores other keys", () => {
    expect(gridStep("Home", 6, 10, 4)).toBe(0);
    expect(gridStep("End", 1, 10, 4)).toBe(9);
    expect(gridStep("Enter", 1, 10, 4)).toBeNull();
    expect(gridStep("ArrowDown", 0, 0, 4)).toBeNull();
  });
});
