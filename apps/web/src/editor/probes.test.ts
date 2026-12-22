import { describe, expect, it } from "vitest";
import { Sketch } from "@/examples/build";
import { circuit, netlistOf, partCurrentsAt, R, V } from "@/parts/fixtures";
import { defaultParams, PARTS, pinOffsets, type PartKind } from "@/parts/registry";
import { TransientSession } from "@/engine/wasm/engine";
import { connectivity } from "./netlist";
import { probeKeys } from "./probeRefs";
import { currentElement, traceColumns } from "./probes";

// V1 → R1 → (out) → R2 → ground.
const s = new Sketch("t")
  .add("V1", "dcVoltage", [0, 100])
  .add("R1", "resistor", [100, 0])
  .add("R2", "resistor", [200, 100], { rot: 1 })
  .wire("V1.1", [0, 0], "R1.1")
  .wire("R1.2", [200, 0], "R2.1")
  .label([200, 0], "out", 3)
  .ground("R2.2")
  .ground("V1.2")
  .done();
const { nets } = connectivity(s);

describe("probeKeys", () => {
  it("turns pins, net names and currents into scope keys", () => {
    expect(probeKeys(s, nets, ["out", "i:R1"])).toEqual(["v:out", "i:R1"]);
    // A pin by name or number: the net it is on.
    expect(probeKeys(s, nets, ["R1.1"])).toEqual([`v:${nets.R1[0]}`]);
    expect(probeKeys(s, nets, ["R2.1", "R1.2", "out"])).toEqual(["v:out"]);
  });

  it("drops what is not there, and ground", () => {
    expect(probeKeys(s, nets, ["nope", "R9.1", "R1.7", "i:R9", "R2.2", "gnd"])).toEqual([]);
    expect(probeKeys(s, nets)).toEqual([]);
  });
});

describe("currentElement", () => {
  // Every part the scope can probe for its current: two pins, not a net label.
  const pinsOf = (kind: PartKind) =>
    pinOffsets({ id: "X1", kind, at: [0, 0], rot: 0, params: defaultParams(kind) }).length;
  const kinds = (Object.keys(PARTS) as PartKind[]).filter(
    (k) => pinsOf(k) === 2 && !PARTS[k].netLabel && !PARTS[k].offCircuit,
  );
  it.each(kinds)("%s: names an element of the part, so its current is streamed", (kind) => {
    const doc = circuit([V(5, "a"), R(1e3, "a", "x"), { kind, id: "X1", nets: ["x", "0"] }]);
    const p = doc.parts.find((q) => q.id === "X1")!;
    expect(netlistOf(doc).elements.map((e) => e.id)).toContain(currentElement(p));
  });

  it.each(["dcMotor", "solenoid", "buzzer", "fuse", "solar", "photodiode"] as const)(
    "%s: that current is the one into its first pin",
    (kind) => {
      const doc = circuit([V(5, "s"), R(100, "s", "a"), { kind, id: "X1", nets: ["a", "0"] }]);
      const id = currentElement(doc.parts.find((q) => q.id === "X1")!);
      const session = new TransientSession(JSON.stringify(netlistOf(doc)), JSON.stringify({ tstep: 1e-5 }));
      session.setProbes([id]);
      // The probed current is the last column of the rows.
      let i = NaN;
      while (session.time() < 1e-3 * (1 - 1e-12)) i = session.advance(1e-3, 1e6).at(-1)!;
      session.free();
      expect(Math.abs(i)).toBeGreaterThan(1e-4);
      expect(i).toBeCloseTo(partCurrentsAt(doc, 1e-3).X1[0], 4);
    },
  );

  it("gives a trace of such a part that element's column, and leaves the others alone", () => {
    const parts = circuit([
      { kind: "dcMotor", id: "M1", nets: ["a", "0"] },
      { ...R(1e3, "a", "0"), id: "R1" },
    ]).parts;
    const traces = ["i:M1", "i:R1", "v:a", "i:gone"].map((key, slot) => ({ key, slot }));
    expect(traceColumns(traces, parts)).toEqual([{ ...traces[0], col: "i:M1:Ra" }, ...traces.slice(1)]);
  });
});
