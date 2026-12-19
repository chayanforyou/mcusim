/** Instrument panel layouts: saved with the circuit, outside undo, kept on rename. */
import { describe, expect, it } from "vitest";
import { clampLayout } from "@/components/instruments/FloatingPanel";
import { circuit } from "@/parts/fixtures";
import { historyReducer, initHistory } from "./history";
import type { PanelLayout } from "./model";
import { parseSchematic } from "./storage";

const L: PanelLayout = { float: true, x: 100, y: 80, w: 500, h: 260, openOnRun: true };
const doc = circuit([{ kind: "funcGen", nets: ["o", "0"] }]);

describe("panel layouts", () => {
  it("are set outside undo, and survive undo and redo", () => {
    let h = historyReducer(initHistory(doc), { type: "edit", edit: { type: "setName", name: "x" } });
    h = historyReducer(h, { type: "layout", id: "FG1", layout: L });
    expect(h.past).toHaveLength(1);
    h = historyReducer(h, { type: "undo" });
    expect(h.present.name).toBe(doc.name);
    expect(h.present.panels).toEqual({ FG1: L });
    h = historyReducer(h, { type: "redo" });
    expect(h.present.panels).toEqual({ FG1: L });
    h = historyReducer(h, { type: "layout", id: "FG1", layout: null });
    expect(h.present.panels).toBeUndefined();
  });

  it("follow a renamed part", () => {
    let h = historyReducer(initHistory(doc), { type: "layout", id: "FG1", layout: L });
    h = historyReducer(h, { type: "edit", edit: { type: "renamePart", id: "FG1", newId: "GEN" } });
    expect(h.present.panels).toEqual({ GEN: L });
  });

  it("load from a file, dropping ones for missing parts or malformed", () => {
    const text = JSON.stringify({ ...doc, panels: { FG1: L, GONE: L, FG2: { x: "a" } } });
    expect(parseSchematic(text).panels).toEqual({ FG1: L });
    expect(parseSchematic(JSON.stringify(doc)).panels).toBeUndefined();
  });

  it("keep a floating window reachable on a smaller screen", () => {
    const c = clampLayout({ ...L, x: 1900, y: 1200, w: 2000 }, 1024, 700);
    expect(c.w).toBe(1024);
    expect(c.x).toBe(1024 - 48);
    expect(c.y).toBe(700 - 48);
  });
});
