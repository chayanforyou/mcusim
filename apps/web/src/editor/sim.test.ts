/** Simulation settings: an undoable edit, saved with the circuit, validated on load. */
import { describe, expect, it } from "vitest";
import { emptySchematic } from "./model";
import { apply } from "./ops";
import { parseSchematic } from "./storage";

describe("simulation settings", () => {
  it("are set and cleared by an edit", () => {
    const s = apply(emptySchematic(), { type: "setSim", sim: { window: 0.01, maxStep: 1e-6 } });
    expect(s.sim).toEqual({ window: 0.01, maxStep: 1e-6 });
    expect("sim" in apply(s, { type: "setSim", sim: {} })).toBe(false);
  });

  it("choose powering on from zero, and survive a save and load", () => {
    const s = apply(emptySchematic(), { type: "setSim", sim: { start: "zero" } });
    expect(s.sim).toEqual({ start: "zero" });
    expect(parseSchematic(JSON.stringify(s)).sim).toEqual({ start: "zero" });
  });

  it("survive a save and load", () => {
    const s = { ...emptySchematic(), sim: { window: 0.02 } };
    expect(parseSchematic(JSON.stringify(s)).sim).toEqual({ window: 0.02 });
  });

  it("load from old files without them, and drop malformed values", () => {
    expect(parseSchematic(JSON.stringify(emptySchematic())).sim).toBeUndefined();
    for (const sim of [
      null,
      5,
      "x",
      [],
      {},
      { window: -1 },
      { window: "1" },
      { maxStep: 0 },
      { maxStep: NaN },
      { start: "cold" },
      { start: 0 },
    ]) {
      expect(parseSchematic({ ...emptySchematic(), sim }).sim).toBeUndefined();
    }
    expect(parseSchematic({ ...emptySchematic(), sim: { window: 1, maxStep: -2 } }).sim).toEqual({
      window: 1,
    });
  });

  it("keep the start choice, dropping an unknown one", () => {
    const load = (sim: unknown) => parseSchematic({ ...emptySchematic(), sim }).sim;
    expect(load({ start: "zero" })).toEqual({ start: "zero" });
    expect(load({ start: "op", window: 1 })).toEqual({ start: "op", window: 1 });
    expect(load({ start: "Zero", window: 1 })).toEqual({ window: 1 });
  });
});
