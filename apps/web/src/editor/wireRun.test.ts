import { describe, expect, it } from "vitest";
import { EXAMPLES } from "@/examples";
import { DIVIDER } from "./fixtures";
import { samePoint, type Pt } from "./geometry";
import type { Schematic } from "./model";
import { connectivity } from "./netlist";
import { apply } from "./ops";
import { reshapeRun, runAt, runHandles, selectedRun, wireRun, type RunHandle } from "./wireRun";

const nets = (s: Schematic) => connectivity(s).nets;
const piece = (index: number): RunHandle => ({ kind: "piece", index });
const point = (index: number): RunHandle => ({ kind: "point", index });
/** The divider's wire from V1 up and across to R1. */
const TOP = wireRun(DIVIDER, "w1")!;

describe("wireRun", () => {
  it("follows a wire around its corners, up to pins and junctions", () => {
    expect(TOP.ids).toEqual(["w1", "w2"]);
    expect(TOP.points).toEqual([
      [120, 160],
      [120, 120],
      [200, 120],
    ]);
    expect(wireRun(DIVIDER, "w2")!.ids).toEqual(["w2", "w1"]);
    // The label NL1 sits on the corner of w3 and w4.
    expect(wireRun(DIVIDER, "w3")!.ids).toEqual(["w3"]);
    expect(runHandles(TOP)).toHaveLength(5);
  });

  it("is selected only when all of it and nothing else is", () => {
    expect(selectedRun(DIVIDER, { parts: [], wires: ["w2", "w1"] })?.points).toHaveLength(3);
    expect(selectedRun(DIVIDER, { parts: [], wires: ["w1"] })).toBeUndefined();
    expect(selectedRun(DIVIDER, { parts: ["R1"], wires: ["w1", "w2"] })).toBeUndefined();
  });

  it("survives a closed loop", () => {
    const loop: [Pt, Pt][] = [
      [
        [0, 0],
        [40, 0],
      ],
      [
        [40, 0],
        [40, 40],
      ],
      [
        [40, 40],
        [0, 40],
      ],
      [
        [0, 40],
        [0, 0],
      ],
    ];
    const s = { ...DIVIDER, parts: [], wires: loop.map(([a, b], i) => ({ id: `w${i}`, a, b })) };
    expect(wireRun(s, "w0")!.ids).toHaveLength(4);
  });
});

describe("reshapeRun", () => {
  it("moves a piece sideways and keeps the ends on their pins", () => {
    const r = reshapeRun(DIVIDER, TOP, piece(1), [60, -40])!;
    expect(nets(r.schematic)).toEqual(nets(DIVIDER));
    expect(runAt(r.schematic, r.at)!.points).toEqual(
      expect.arrayContaining([
        [120, 80],
        [200, 80],
        [200, 120],
      ]),
    );
  });

  it("moves a corner in both directions", () => {
    const r = reshapeRun(DIVIDER, TOP, point(1), [-40, -20])!;
    expect(r.at).toEqual([80, 100]);
    expect(nets(r.schematic)).toEqual(nets(DIVIDER));
  });

  it("refuses to run into another net", () => {
    // Down onto the wire of the ground net.
    expect(reshapeRun(DIVIDER, TOP, piece(1), [0, 160])).toBeNull();
    expect(apply(DIVIDER, { type: "reshapeWire", id: "w2", handle: piece(1), delta: [0, 160] })).toBe(
      DIVIDER,
    );
  });

  it("takes an end off its pin and puts it on another", () => {
    const off = reshapeRun(DIVIDER, TOP, point(2), [-20, -40])!.schematic;
    expect(nets(off).R1[0]).not.toBe(nets(off).V1[0]);
    const run = runAt(off, [180, 80])!;
    const end = run.points.findIndex((p) => samePoint(p, [180, 80]));
    const on = reshapeRun(off, run, point(end), [20, 40])!.schematic;
    expect(nets(on)).toEqual(nets(DIVIDER));
  });

  it("keeps what joins the wire along the way connected", () => {
    const s: Schematic = {
      ...DIVIDER,
      parts: [
        ...DIVIDER.parts,
        { id: "NL2", kind: "label", at: [160, 120], rot: 0, params: {}, text: "in" },
        { id: "R9", kind: "resistor", at: [160, 20], rot: 1, params: { ohms: 1 } },
      ],
      wires: [...DIVIDER.wires, { id: "w9", a: [180, 120], b: [180, 60] }],
    };
    for (const dy of [-40, 40]) {
      const r = reshapeRun(s, wireRun(s, "w2")!, piece(0), [0, dy]);
      if (r) expect(nets(r.schematic).V1[0]).toBe("in");
    }
    expect(reshapeRun(s, wireRun(s, "w2")!, piece(0), [0, -20])).not.toBeNull();
  });

  it.each(EXAMPLES.filter((_, i) => i % 9 === 0).map((e) => [e.id, e] as const))(
    "never changes a connection of %s",
    (_id, e) => {
      const s = e.build();
      const count = (t: Schematic) => new Set(Object.values(nets(t)).flat()).size;
      const before = count(s);
      const seen = new Set<string>();
      for (const w of s.wires) {
        if (seen.has(w.id)) continue;
        const run = wireRun(s, w.id)!;
        run.ids.forEach((id) => seen.add(id));
        for (const { handle } of runHandles(run)) {
          if (handle.kind === "point" && [0, run.points.length - 1].includes(handle.index)) continue;
          const r = reshapeRun(s, run, handle, [20, 20]);
          if (!r) continue;
          expect(r.schematic.wires.every((q) => q.a[0] === q.b[0] || q.a[1] === q.b[1])).toBe(true);
          expect(runAt(r.schematic, r.at), w.id).toBeDefined();
          expect(count(r.schematic)).toBe(before);
        }
      }
    },
  );
});

describe("moving a whole wire", () => {
  it("stays wired to the pins it leaves", () => {
    const s = apply(DIVIDER, {
      type: "move",
      selection: { parts: [], wires: ["w1", "w2"] },
      delta: [0, -40],
    });
    expect(nets(s)).toEqual(nets(DIVIDER));
  });
});
