import { describe, expect, it } from "vitest";
import type { Wire } from "./model";
import { cleanWires } from "./wires";

const w = (id: string, a: [number, number], b: [number, number]): Wire => ({ id, a, b });

describe("cleanWires", () => {
  it("merges touching collinear wires and keeps unchanged ids", () => {
    const out = cleanWires(
      [w("w1", [0, 0], [40, 0]), w("w2", [40, 0], [80, 0]), w("w3", [0, 20], [0, 60])],
      [],
    );
    expect(out).toEqual([w("w1", [0, 0], [80, 0]), w("w3", [0, 20], [0, 60])]);
  });

  it("keeps a cut where a pin or a crossing wire connects", () => {
    const wires = [w("w1", [0, 0], [40, 0]), w("w2", [40, 0], [80, 0]), w("w3", [40, -40], [40, 40])];
    // w3 passes through the joint of w1 and w2, so that joint is a connection.
    expect(cleanWires(wires, [])).toHaveLength(3);
    expect(cleanWires(wires.slice(0, 2), [[40, 0]])).toHaveLength(2);
  });

  it("prunes dead-end stubs only at touched points", () => {
    const wires = [w("w1", [0, 0], [40, 0]), w("w2", [40, 0], [40, 40])];
    expect(cleanWires(wires, [[0, 0]])).toHaveLength(2);
    expect(cleanWires(wires, [[0, 0]], new Set(["40,40"]))).toEqual([w("w1", [0, 0], [40, 0])]);
    // Only ends the drag touched are pruned; a pin keeps its wire.
    expect(cleanWires(wires, [[0, 0]], new Set(["40,40", "0,0"]))).toEqual([w("w1", [0, 0], [40, 0])]);
  });
});

describe("cleanWires on a stub", () => {
  it("shortens it to the nearest pin or T-junction on it", () => {
    const touched = new Set(["80,0"]);
    const stub = [w("w1", [0, 0], [80, 0])];
    expect(
      cleanWires(
        stub,
        [
          [0, 0],
          [40, 0],
        ],
        touched,
      ),
    ).toEqual([w("w1", [0, 0], [40, 0])]);
    const tee = [...stub, w("w2", [60, 0], [60, 40])];
    expect(
      cleanWires(
        tee,
        [
          [0, 0],
          [60, 40],
        ],
        touched,
      ),
    ).toEqual(expect.arrayContaining([w("w1", [0, 0], [60, 0])]));
  });
});
