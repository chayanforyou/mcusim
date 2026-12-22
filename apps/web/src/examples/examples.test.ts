/**
 * Every example is a valid, readable schematic: it survives save and load,
 * makes a netlist without warnings, no two parts' bodies overlap and every
 * wire ends on something. What each one simulates to is in `tests/*.sim.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { addPoints, pointKey, onSegmentInterior, rotate, type Pt } from "@/editor/geometry";
import type { Part, Schematic } from "@/editor/model";
import { connectivity, pinPositions } from "@/editor/netlist";
import { probeKeys } from "@/editor/probeRefs";
import { parseSchematic, withGeometry } from "@/editor/storage";
import { pinOffsets, type PartKind } from "@/parts/registry";
import { netFlag } from "@/parts/netFlag";
import { bodyCorners } from "@/parts/symbols";
import { Sketch } from "./build";
import { CATEGORIES, EXAMPLES } from "./index";

type Box = [number, number, number, number];

/** Drawn bodies (local, before rotation) of symbols without a board outline. */
const SYMBOL: Partial<Record<PartKind, Box>> = {
  timer555: [-40, -60, 40, 60],
  relay: [-20, -40, 20, 40],
  sevenSeg: [-40, -100, 40, 80],
  funcGen: [-30, -24, 30, 24],
  voltmeter: [-36, -24, 36, 24],
  ammeter: [-36, -24, 36, 24],
  clock: [-20, -14, 20, 14],
  ground: [-12, 0, 12, 22],
};
/** Parts drawn as a chip box: 80 wide, 20 beyond the outermost pin. */
const CHIP_BOX = new Set<PartKind>([
  "chip",
  "adc",
  "dac",
  "ir2104",
  "picmid",
  "dspic30f2010",
  "stc8g1k08a",
  "opto",
  "ssr",
  "uln",
]);

const bounds = (pts: Pt[]): Box => [
  Math.min(...pts.map((p) => p[0])),
  Math.min(...pts.map((p) => p[1])),
  Math.max(...pts.map((p) => p[0])),
  Math.max(...pts.map((p) => p[1])),
];

/** Where a part is drawn, roughly: its body, or its pins' box when that is all we know. */
function body(p: Part): Box {
  // The flag without its tip, which touches the pin.
  if (p.kind === "label") return bounds(netFlag(p).outline.slice(1));
  const corners = bodyCorners(p);
  if (corners.length) return inset(bounds(corners), 4);
  const half = Math.max(20, ...pinOffsets(p).map(([, y]) => Math.abs(y))) + 20;
  const local = CHIP_BOX.has(p.kind) ? ([-40, -half, 40, half] as Box) : SYMBOL[p.kind];
  if (local) {
    return bounds([
      addPoints(p.at, rotate([local[0], local[1]], p.rot)),
      addPoints(p.at, rotate([local[2], local[3]], p.rot)),
    ]);
  }
  // Pin box without the leads' ends, at least 20 thick (resistors, diodes, transistors).
  const [x0, y0, x1, y1] = inset(bounds(pinPositions(p)), 10);
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  return [Math.min(x0, cx - 10), Math.min(y0, cy - 10), Math.max(x1, cx + 10), Math.max(y1, cy + 10)];
}

const inset = ([x0, y0, x1, y1]: Box, d: number): Box => [x0 + d, y0 + d, x1 - d, y1 - d];
const overlap = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

function overlaps(s: Schematic): string[] {
  const boxes = s.parts.map((p) => [p.id, body(p)] as const);
  return boxes.flatMap(([a, ba], i) =>
    boxes.slice(i + 1).flatMap(([b, bb]) => (overlap(ba, bb) ? [`${a} / ${b}`] : [])),
  );
}

/** Pins of real parts that a wire runs through (it would join them without showing it). */
function pinsUnderWires(s: Schematic): string[] {
  return s.parts
    .filter((p) => p.kind !== "ground" && p.kind !== "label")
    .flatMap((p) => pinPositions(p).map((q, k) => [p, q, k] as const))
    .filter(([, q]) => s.wires.some((w) => onSegmentInterior(q, w.a, w.b)))
    .map(([p, , k]) => `${p.id} pin ${k + 1}`);
}

/** Wire ends that touch no pin and no other wire. */
function danglingEnds(s: Schematic): string[] {
  const pins = new Set(s.parts.flatMap((p) => pinPositions(p).map(pointKey)));
  return s.wires.flatMap((w) =>
    [w.a, w.b]
      .filter(
        (end) =>
          !pins.has(pointKey(end)) &&
          !s.wires.some(
            (o) =>
              o !== w &&
              (pointKey(o.a) === pointKey(end) ||
                pointKey(o.b) === pointKey(end) ||
                onSegmentInterior(end, o.a, o.b)),
          ),
      )
      .map((end) => `${w.id} at ${end.join(",")}`),
  );
}

/** Board-style examples with a net label on every pin: their labels may crowd. */
const LABELLED = new Set(["ips-inverter"]);

describe("examples library", () => {
  it("has unique kebab-case ids and known categories", () => {
    expect(new Set(EXAMPLES.map((e) => e.id)).size).toBe(EXAMPLES.length);
    for (const e of EXAMPLES) {
      expect(e.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(CATEGORIES, e.id).toContain(e.category);
    }
  });

  it("sees a chip box's whole body, so labels on its pins do not overlap it", () => {
    const pins = ["D0", "D1", "D7", "CLK"].map((q) => `PG1.${q}`);
    const s = new Sketch("t").add("PG1", "patternGen", [0, 0]).bus(pins, ["a", "b", "c", "d"]);
    expect(overlaps(s.add("R1", "resistor", [-20, 0]).done())).toEqual(["PG1 / R1"]);
    expect(
      overlaps(new Sketch("t").add("PG1", "patternGen", [0, 0]).bus(pins, ["a", "b", "c", "d"]).done()),
    ).toEqual([]);
  });

  describe.each(EXAMPLES.map((e) => [e.id, e] as const))("%s", (_, e) => {
    const s = e.build();

    it("loads back unchanged and makes a netlist without warnings", () => {
      expect(parseSchematic(JSON.stringify(withGeometry(s)))).toEqual(s);
      expect(connectivity(s).warnings).toEqual([]);
    });

    it("opens with probes and logic channels that all name a signal of the circuit", () => {
      const { nets } = connectivity(s);
      for (const refs of [s.probes, s.logic])
        if (refs) expect(probeKeys(s, nets, refs)).toHaveLength(refs.length);
    });

    it("is drawn cleanly: no overlapping parts, no hidden joins, no loose wire ends", () => {
      if (!LABELLED.has(e.id)) expect(overlaps(s)).toEqual([]);
      expect(pinsUnderWires(s)).toEqual([]);
      expect(danglingEnds(s)).toEqual([]);
    });
  });
});
