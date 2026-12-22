import { describe, expect, it } from "vitest";
import { EXAMPLES } from "@/examples";
import { PARTS } from "@/parts/registry";
import { DIVIDER } from "./fixtures";
import { addPoints, samePoint, onSegmentInterior, type Pt } from "./geometry";
import { onlyPart, type Schematic } from "./model";
import { connectivity, pinPositions } from "./netlist";
import { apply } from "./ops";

const move = (s: Schematic, id: string, delta: Pt) =>
  apply(s, { type: "move", selection: onlyPart(id), delta });

/** Every part's nets, as numbers in order of appearance: equal when the wiring is the same. */
function wiring(s: Schematic) {
  const { nets } = connectivity(s);
  const seen = new Map<string, number>();
  return Object.fromEntries(
    s.parts.map((p) => [
      p.id,
      nets[p.id].map((n) => {
        if (!seen.has(n)) seen.set(n, seen.size);
        return seen.get(n);
      }),
    ]),
  );
}

/** True if moving `id` puts one of its pins on another part's pin or on a wire of another net. */
function lands(s: Schematic, id: string, delta: Pt): boolean {
  const { netAt } = connectivity(s);
  const net = (p: Pt) => netAt.get(`${p[0]},${p[1]}`);
  const others = s.parts.filter((p) => p.id !== id).flatMap(pinPositions);
  return pinPositions(s.parts.find((p) => p.id === id)!).some((q) => {
    const to = addPoints(q, delta);
    return (
      others.some((o) => samePoint(o, to)) ||
      s.wires.some(
        (w) =>
          net(w.a) !== net(q) &&
          (samePoint(w.a, to) || samePoint(w.b, to) || onSegmentInterior(to, w.a, w.b)),
      )
    );
  });
}

const resistor = (id: string, at: Pt) => ({
  id,
  kind: "resistor" as const,
  at,
  rot: 0 as const,
  params: { ohms: 1000 },
});

describe("moving a wired part", () => {
  const deltas: Pt[] = [
    [0, -20],
    [-60, 40],
  ];
  it.each(EXAMPLES.filter((_, i) => i % 3 === 0).map((e) => [e.id, e] as const))(
    "keeps every connection of %s",
    (_id, e) => {
      const s = e.build();
      const before = wiring(s);
      for (const p of s.parts) {
        if (PARTS[p.kind].ground || PARTS[p.kind].netLabel) continue;
        for (const d of deltas)
          if (!lands(s, p.id, d)) expect(wiring(move(s, p.id, d)), `${p.id} by ${d}`).toEqual(before);
      }
    },
  );

  it("takes along a wire its pin sits on the middle of", () => {
    const s: Schematic = {
      ...DIVIDER,
      parts: [resistor("R1", [0, 0]), resistor("R2", [-40, 60]), resistor("R3", [120, 60])],
      wires: [{ id: "w1", a: [0, 60], b: [80, 60] }],
    };
    // R1's right pin, [40, 0], goes onto w1; then R1 moves off again.
    const on = move(s, "R1", [0, 60]);
    expect(wiring(move(on, "R1", [0, -60]))).toEqual(wiring(on));
  });

  it("leaves a wire to another part's pin its own pin sat on", () => {
    const s: Schematic = {
      ...DIVIDER,
      parts: [resistor("R1", [0, 0]), resistor("R2", [80, 0])],
      wires: [],
    };
    const t = move(s, "R1", [0, 60]);
    expect(wiring(t)).toEqual(wiring(s));
    expect(t.wires.length).toBeGreaterThan(0);
  });

  it("goes around its own other wire rather than shorting the part", () => {
    for (const d of [
      [100, 0],
      [-100, 0],
      [140, 0],
    ] as Pt[]) {
      const { nets } = connectivity(move(DIVIDER, "R1", d));
      expect(nets.R1[0], `by ${d}`).not.toBe(nets.R1[1]);
    }
  });
});
