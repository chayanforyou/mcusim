import { describe, expect, it } from "vitest";
import { DIVIDER } from "./fixtures";
import { historyReducer, initHistory } from "./history";
import type { Note, Schematic } from "./model";
import { connectivity } from "./netlist";
import {
  createNote,
  handleAt,
  handles,
  hitsNote,
  isDegenerate,
  moveNote,
  noteAt,
  notesInBox,
  parseNote,
  resizeNote,
} from "./notes";
import { apply, copy, paste } from "./ops";
import { parseSchematic } from "./storage";

const box: Note = { id: "n1", kind: "box", a: [0, 0], b: [100, 60] };
const ellipse: Note = { id: "n2", kind: "ellipse", a: [200, 0], b: [300, 100], color: "teal" };
const line: Note = { id: "n3", kind: "line", a: [0, 200], b: [100, 300] };
const text: Note = { id: "n4", kind: "text", at: [0, 400], text: "Hello\nworld", size: 16 };
const NOTES = [box, ellipse, line, text];
const withNotes: Schematic = { ...DIVIDER, notes: NOTES };

describe("notes", () => {
  it("creates grid-snapped notes with fresh ids", () => {
    expect(createNote(NOTES, "box", [3, 18], [41, 59])).toEqual({
      id: "n5",
      kind: "box",
      a: [0, 20],
      b: [40, 60],
    });
    expect(createNote(undefined, "text", [9, 9], [0, 0], "hi")).toEqual({
      id: "n1",
      kind: "text",
      at: [0, 0],
      text: "hi",
      size: 16,
    });
    expect(isDegenerate(createNote([], "box", [0, 0], [40, 0]))).toBe(true);
    expect(isDegenerate(createNote([], "line", [0, 0], [40, 0]))).toBe(false);
    expect(isDegenerate({ ...text, text: "  " })).toBe(true);
  });

  it("hits outlines of empty shapes, insides of filled shapes and text", () => {
    expect(hitsNote(box, [50, 2], 4)).toBe(true);
    expect(hitsNote(box, [50, 30], 4)).toBe(false);
    expect(hitsNote({ ...box, fill: true }, [50, 30], 4)).toBe(true);
    expect(hitsNote(ellipse, [250, 2], 4)).toBe(true);
    expect(hitsNote(ellipse, [250, 50], 4)).toBe(false);
    expect(hitsNote({ ...ellipse, fill: true } as Note, [250, 50], 4)).toBe(true);
    expect(hitsNote(line, [50, 250], 4)).toBe(true);
    expect(hitsNote(line, [80, 220], 4)).toBe(false);
    expect(hitsNote(text, [20, 410], 4)).toBe(true);
    expect(noteAt(NOTES, [20, 410], 4)?.id).toBe("n4");
    expect(noteAt(NOTES, [500, 500], 4)).toBeUndefined();
    // The last drawn note is on top.
    expect(noteAt([box, { ...box, id: "n9" }], [0, 30], 4)?.id).toBe("n9");
  });

  it("selects notes fully inside a box", () => {
    expect(notesInBox(NOTES, [-10, -10], [310, 310]).sort()).toEqual(["n1", "n2", "n3"]);
    expect(notesInBox(NOTES, [-10, -10], [50, 50])).toEqual([]);
  });

  it("moves and resizes by handles", () => {
    expect(moveNote(line, [20, -20])).toEqual({ ...line, a: [20, 180], b: [120, 280] });
    expect(moveNote(text, [20, 0])).toMatchObject({ at: [20, 400] });
    expect(handles(text)).toEqual([]);
    expect(handles(box)).toEqual([
      [0, 0],
      [100, 0],
      [100, 60],
      [0, 60],
    ]);
    expect(handleAt(box, [98, 2], 5)).toBe(1);
    expect(handleAt(box, [50, 30], 5)).toBe(-1);
    // Each corner drags while the opposite one stays.
    expect(resizeNote(box, 0, [20, 20])).toMatchObject({ a: [20, 20], b: [100, 60] });
    expect(resizeNote(box, 1, [140, 20])).toMatchObject({ a: [0, 20], b: [140, 60] });
    expect(resizeNote(box, 2, [140, 80])).toMatchObject({ a: [0, 0], b: [140, 80] });
    expect(resizeNote(box, 3, [20, 80])).toMatchObject({ a: [20, 0], b: [100, 80] });
    expect(resizeNote(line, 1, [0, 0])).toMatchObject({ a: [0, 200], b: [0, 0] });
  });

  it("validates notes read from a file", () => {
    for (const n of NOTES) expect(parseNote(JSON.parse(JSON.stringify(n)), "x")).toEqual(n);
    expect(() => parseNote({ ...box, kind: "star" }, "note 1")).toThrow("note 1: unknown note kind star");
    expect(() => parseNote({ ...box, b: [1, "2"] }, "n")).toThrow("bad position");
    expect(() => parseNote({ ...text, size: 0 }, "n")).toThrow("bad text size");
    expect(() => parseNote({ ...text, text: 5 }, "n")).toThrow("text must be a string");
    expect(() => parseNote({ ...box, color: "pink" }, "n")).toThrow("unknown colour");
    expect(() => parseNote({ ...box, fill: "yes" }, "n")).toThrow("bad fill");
    expect(() => parseNote({ ...box, id: "" }, "n")).toThrow("missing id");
    // Unknown extra fields are dropped.
    expect(parseNote({ ...line, extra: 1 }, "n")).toEqual(line);
  });
});

describe("notes in the document", () => {
  it("never change the netlist", () => {
    const a = connectivity(DIVIDER);
    const b = connectivity(withNotes);
    expect(b.netlist).toEqual(a.netlist);
    expect(b.nets).toEqual(a.nets);
    expect(b.warnings).toEqual(a.warnings);
  });

  it("save and load, and old files without notes load unchanged", () => {
    expect(parseSchematic(JSON.stringify(withNotes))).toEqual(withNotes);
    expect("notes" in parseSchematic(JSON.stringify(DIVIDER))).toBe(false);
    expect(() => parseSchematic({ ...withNotes, notes: {} })).toThrow("bad notes");
    expect(() => parseSchematic({ ...withNotes, notes: [box, box] })).toThrow("note 2: duplicate id");
    expect(() => parseSchematic({ ...withNotes, notes: [box, { kind: "box" }] })).toThrow("note 2");
  });

  it("are added, edited, moved, deleted and undone as edits", () => {
    let h = initHistory(DIVIDER);
    h = historyReducer(h, { type: "edit", edit: { type: "addNote", note: box } });
    expect(h.present.notes).toEqual([box]);
    // A taken id is refused.
    expect(apply(h.present, { type: "addNote", note: box })).toBe(h.present);
    h = historyReducer(h, { type: "edit", edit: { type: "setNote", note: { ...box, color: "red" } } });
    expect(h.present.notes![0].color).toBe("red");
    h = historyReducer(h, {
      type: "edit",
      edit: { type: "move", selection: { parts: ["R1"], wires: [], notes: ["n1"] }, delta: [20, 0] },
    });
    expect(h.present.notes![0]).toMatchObject({ a: [20, 0], b: [120, 60] });
    expect(h.present.parts.find((p) => p.id === "R1")!.at).toEqual([260, 120]);
    // Moving only notes leaves the circuit alone.
    const only = apply(h.present, {
      type: "move",
      selection: { parts: [], wires: [], notes: ["n1"] },
      delta: [0, 20],
    });
    expect(only.parts).toBe(h.present.parts);
    expect(only.wires).toBe(h.present.wires);
    h = historyReducer(h, {
      type: "edit",
      edit: { type: "delete", selection: { parts: [], wires: [], notes: ["n1"] } },
    });
    expect("notes" in h.present).toBe(false);
    h = historyReducer(h, { type: "undo" });
    expect(h.present.notes).toHaveLength(1);
    h = historyReducer(h, { type: "undo" });
    h = historyReducer(h, { type: "undo" });
    h = historyReducer(h, { type: "undo" });
    expect(h.present).toEqual(DIVIDER);
  });

  it("copy and paste together with parts", () => {
    const sel = { parts: ["R1"], wires: [], notes: ["n1", "n4"] };
    const clip = copy(withNotes, sel);
    expect(clip.notes!.map((n) => n.id)).toEqual(["n1", "n4"]);
    const { schematic, selection } = paste(withNotes, clip, [40, 40]);
    expect(selection.notes).toEqual(["n5", "n6"]);
    expect(schematic.notes!.slice(4)).toEqual([
      { ...box, id: "n5", a: [40, 40], b: [140, 100] },
      { ...text, id: "n6", at: [40, 440] },
    ]);
    expect(selection.parts).toHaveLength(1);
    // A clip without notes pastes as before.
    expect(paste(DIVIDER, copy(DIVIDER, { parts: ["R1"], wires: [] }), [40, 0]).schematic.notes).toBe(
      undefined,
    );
  });
});
