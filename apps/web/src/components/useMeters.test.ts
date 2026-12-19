import { describe, expect, it } from "vitest";
import { connectivity } from "@/editor/netlist";
import { circuit, R } from "@/parts/fixtures";
import { ammeterIds, meterInputs } from "./useMeters";

describe("meterInputs", () => {
  it("maps each meter to the columns it reads (ground as zero)", () => {
    const doc = circuit([
      { kind: "funcGen", nets: ["o", "0"] },
      { kind: "ammeter", nets: ["o", "x"] },
      R(1e3, "x", "0"),
      { kind: "voltmeter", nets: ["o", "x"] },
      { kind: "voltmeter", nets: ["x", "0"] },
      { kind: "freqCounter", nets: ["o"] },
    ]);
    const ids = doc.parts.filter((p) => p.kind !== "label" && p.kind !== "ground").map((p) => p.id);
    const inputs = meterInputs(doc.parts, connectivity(doc).nets);
    expect(inputs[ids[1]]).toEqual({ pos: `i:${ids[1]}` });
    expect(inputs[ids[3]]).toEqual({ pos: "v:o", neg: "v:x" });
    expect(inputs[ids[4]]).toEqual({ pos: "v:x", neg: undefined });
    expect(inputs[ids[5]]).toEqual({ pos: "v:o" });
    expect(ammeterIds(doc.parts)).toEqual([ids[1]]);
  });
});
