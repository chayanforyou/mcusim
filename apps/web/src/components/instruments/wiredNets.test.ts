import { describe, expect, it } from "vitest";
import { connectivity } from "@/editor/netlist";
import { circuit, R } from "@/parts/fixtures";
import { wiredNets } from "./wiredNets";

describe("wiredNets", () => {
  it("names a pin's net when it reaches something else, ground included; null when open", () => {
    const doc = circuit([R(1e3, "a", "b"), R(1e3, "b", "0"), { kind: "terminal", nets: ["a", "", "0", ""] }]);
    const term = doc.parts.find((p) => p.kind === "terminal")!;
    expect(wiredNets(term, connectivity(doc).nets)).toEqual(["a", null, "gnd", null]);
  });
});
