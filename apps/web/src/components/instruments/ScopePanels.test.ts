import { describe, expect, it } from "vitest";
import { connectivity } from "@/editor/netlist";
import { circuit, R } from "@/parts/fixtures";
import { scopeTraces, scopeTrigger, wiredNets } from "./ScopePanels";

const nets = (doc: ReturnType<typeof circuit>) => connectivity(doc).nets;
const scopeOf = (doc: ReturnType<typeof circuit>) => doc.parts.find((p) => p.kind === "scope")!;

describe("scope part channels", () => {
  it("shows wired channels only, against ground when REF is open", () => {
    const doc = circuit([
      R(1e3, "sq", "rc"),
      R(1e3, "rc", "0"),
      { kind: "scope", nets: ["sq", "rc", "", "0"], params: { divB: 0.5, acB: 1 } },
    ]);
    const s = scopeOf(doc);
    expect(wiredNets(s, nets(doc))).toEqual(["sq", "rc", null, "gnd", null]);
    const traces = scopeTraces(s, nets(doc));
    expect(traces.map((t) => [t.key, t.col, t.ref, t.div, t.ac])).toEqual([
      ["A", "v:sq", undefined, undefined, false],
      ["B", "v:rc", undefined, 0.5, true],
    ]);
    expect(scopeTrigger(s, traces)).toEqual({ key: "A", level: 0, rising: true });
  });

  it("measures differentially when REF is wired, and drops a trigger on a missing channel", () => {
    const doc = circuit([
      R(1e3, "a", "b"),
      R(1e3, "b", "0"),
      { kind: "scope", nets: ["a", "", "", "", "b"], params: { trigSource: 3, trigEdge: 1 } },
    ]);
    const traces = scopeTraces(scopeOf(doc), nets(doc));
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({ col: "v:a", ref: "v:b", name: "A (a − b)" });
    expect(scopeTrigger(scopeOf(doc), traces)).toBeNull();
  });
});
