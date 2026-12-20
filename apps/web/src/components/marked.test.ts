/**
 * Selected and hovered wires and notes are drawn in `--selected`, like parts
 * (parts/selected.test.ts): they carry the `marked` class, whose `--wire` and `--note-ink`
 * point at `--selected`.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Note } from "@/editor/model";
import { MARKED } from "@/parts/symbols";
import { NoteSelection, NotesLayer } from "./NotesLayer";
import { WireLine } from "./WireLine";

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("selected wire", () => {
  const wire = (marked: boolean) =>
    html(createElement(WireLine, { id: "w1", a: [0, 0], b: [40, 0], marked, tint: "#123456" }));

  it("is wider, marked and drops the live voltage tint", () => {
    const svg = wire(true);
    expect(svg).toContain(`class="${MARKED}"`);
    expect(svg).toContain('stroke="var(--wire)"');
    expect(svg).toContain('stroke-width="2.5"');
    expect(svg).not.toContain("#123456");
  });

  it("unselected keeps its tint and width, without the class", () => {
    const svg = wire(false);
    expect(svg).not.toContain(MARKED);
    expect(svg).toContain("#123456");
    expect(svg).toContain('stroke-width="1.5"');
  });
});

describe("selected note", () => {
  const notes: Note[] = [
    { id: "n1", kind: "text", at: [0, 0], text: "Hi", size: 16, color: "teal" },
    { id: "n2", kind: "box", a: [0, 0], b: [40, 20] },
    { id: "n3", kind: "line", a: [0, 0], b: [40, 0] },
  ];

  it("marks only the selected notes; each paints with --note-ink over its own colour", () => {
    const svg = html(createElement(NotesLayer, { notes, marked: ["n1", "n3"] }));
    const tag = (id: string) => new RegExp(`<[a-z]+ data-note="${id}"[^>]*>`).exec(svg)![0];
    expect(tag("n1")).toContain(MARKED);
    expect(tag("n3")).toContain(MARKED);
    expect(tag("n2")).not.toContain(MARKED);
    expect(tag("n1")).toContain('fill="var(--note-ink, var(--signal))"');
    expect(tag("n2")).toContain('stroke="var(--note-ink, var(--fg))"');
  });

  it("outline and resize handles are --selected, not the accent", () => {
    const svg = html(createElement(NoteSelection, { notes: [notes[1]], k: 1 }));
    expect(svg).toContain('stroke="var(--selected)"');
    expect(svg).not.toContain("--accent");
  });
});
