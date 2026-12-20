import { describe, expect, it } from "vitest";
import { distToSegment } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import { NOTHING } from "@/editor/model";
import { defaultParams, type PartKind } from "@/parts/registry";
import { hoverKey, hoverShows, pick, type PartUnder } from "./pick";

const part = (id: string, kind: PartKind): Part => ({
  id,
  kind,
  at: [0, 0],
  rot: 0,
  params: defaultParams(kind),
});
const parts = [part("R1", "resistor"), part("SW1", "pushButton")];

describe("hover key", () => {
  it("names the part, wire or note a click would select", () => {
    expect(hoverKey({ parts: ["R1"], wires: [] }, parts, false)).toBe("p:R1");
    expect(hoverKey({ parts: [], wires: ["w3"] }, parts, false)).toBe("w:w3");
    expect(hoverKey({ parts: [], wires: [], notes: ["n2"] }, parts, false)).toBe("n:n2");
    expect(hoverKey(NOTHING, parts, false)).toBeNull();
  });

  it("while running, a part the simulation operates is not hovered; others still are", () => {
    expect(hoverKey({ parts: ["SW1"], wires: [] }, parts, true)).toBeNull();
    expect(hoverKey({ parts: ["SW1"], wires: [] }, parts, false)).toBe("p:SW1");
    expect(hoverKey({ parts: ["R1"], wires: [] }, parts, true)).toBe("p:R1");
  });
});

describe("hover shows", () => {
  const idle = { tool: "select", placing: false, gesture: "none", spaceHeld: false };
  it("only with the select tool and nothing under way", () => {
    expect(hoverShows(idle)).toBe(true);
    expect(hoverShows({ ...idle, tool: "wire" })).toBe(false);
    expect(hoverShows({ ...idle, tool: "probe" })).toBe(false);
    expect(hoverShows({ ...idle, placing: true })).toBe(false);
    for (const gesture of ["drag", "box", "pan", "pinch", "actuate", "resize"]) {
      expect(hoverShows({ ...idle, gesture })).toBe(false);
    }
    expect(hoverShows({ ...idle, spaceHeld: true })).toBe(false);
  });
});

describe("pick (click and hover)", () => {
  // The divider's stub w3 (280,120)-(320,120) runs inside net label NL1's padded hit area.
  const wires = {
    w3: [
      [280, 120],
      [320, 120],
    ],
  } as const;
  const at = (x: number, y: number, under: PartUnder[], k = 1, running = false) =>
    pick({
      under,
      parts: [...parts, part("NL1", "label")],
      running,
      k,
      wireAt: (tol) => Object.entries(wires).find(([, [a, b]]) => distToSegment([x, y], a, b) <= tol)?.[0],
      noteAt: () => "n1",
    });
  const pad = (id: string): PartUnder => ({ id, body: false });

  it("a wire inside a part's padded hit area wins over the pad (was: the part, never the wire)", () => {
    for (const k of [0.4, 1, 2]) expect(at(300, 120, [pad("NL1")], k)).toEqual({ parts: [], wires: ["w3"] });
  });

  it("a part's drawn body wins over a wire there", () => {
    expect(at(300, 120, [{ id: "NL1", body: true }])).toEqual({ parts: ["NL1"], wires: [] });
  });

  it("inside a pad the wire distance is capped at half a grid step, so low zoom still picks parts", () => {
    // 8 world units off the wire: 6 px reaches it at 40 % zoom (15 units), the cap (10) too.
    expect(at(300, 128, [pad("NL1")], 0.4).wires).toEqual(["w3"]);
    // 14 units off: within 6 px at 40 % but beyond the cap, so the pad's part.
    expect(at(300, 134, [pad("NL1")], 0.4).parts).toEqual(["NL1"]);
    // Outside any pad the full 6 px applies.
    expect(at(300, 134, [], 0.4).wires).toEqual(["w3"]);
  });

  it("while running, an operated part wins anywhere in its hit area", () => {
    expect(at(300, 120, [pad("SW1")], 1, true).parts).toEqual(["SW1"]);
    expect(at(300, 120, [pad("SW1")], 1, false).wires).toEqual(["w3"]);
  });

  it("a note only where nothing else is", () => {
    expect(at(0, 0, [])).toEqual({ parts: [], wires: [], notes: ["n1"] });
  });
});
