import { describe, expect, it } from "vitest";
import { Sketch } from "@/examples/build";
import type { Schematic, Selection } from "./model";
import { connectivity, GROUND_NET } from "./netlist";
import { apply } from "./ops";
import { probeKeys, probeSlots, refFor } from "./probeRefs";

// V1 → R1 → (N) → R2 → (out) → R3 → ground.
const s = new Sketch("t")
  .add("V1", "dcVoltage", [0, 100])
  .add("R1", "resistor", [100, 0])
  .add("R2", "resistor", [260, 0])
  .add("R3", "resistor", [360, 100], { rot: 1 })
  .wire("V1.1", [0, 0], "R1.1")
  .wire("R1.2", "R2.1")
  .wire("R2.2", [360, 0], "R3.1")
  .label([360, 0], "out", 3)
  .ground("R3.2")
  .ground("V1.2")
  .done();

const nets = (d: Schematic) => connectivity(d).nets;
const gone = (...parts: string[]): Selection => ({ parts, wires: [], notes: [] });
const label = s.parts.find((p) => p.text === "out")!.id;
/** `d` with `refs` as its scope probes, logic channels and serial pins. */
const probed = (d: Schematic, ...refs: string[]): Schematic => ({
  ...d,
  probes: refs,
  logic: refs.filter((r) => !r.startsWith("i:")),
  serial: {
    baud: 9600,
    rx: refs.find((r) => !r.startsWith("i:")),
    tx: refs.find((r) => !r.startsWith("i:")),
  },
});

describe("refFor", () => {
  it("names a pin on the net, not its automatic name, and keeps the reference in use", () => {
    const n = nets(s);
    expect(refFor(s, n, `v:${n.R1[1]}`)).toBe("R1.2");
    expect(refFor(s, n, "v:out")).toBe("R2.2");
    expect(refFor(s, n, "v:out", [null, "out"])).toBe("out");
    expect(refFor(s, n, "i:R1")).toBe("i:R1");
    expect(refFor(s, n, "v:nope")).toBeNull();
  });

  it("every net of a circuit gets a reference that leads back to it", () => {
    const n = nets(s);
    for (const net of new Set(
      Object.values(n)
        .flat()
        .filter((x) => x !== GROUND_NET),
    )) {
      expect(probeKeys(s, n, [refFor(s, n, `v:${net}`)])).toEqual([`v:${net}`]);
    }
  });
});

describe("probes through edits", () => {
  it("stay on their wire when an earlier part is deleted", () => {
    const next = apply(probed(s, "R2.1"), { type: "delete", selection: gone("V1") });
    expect(probeKeys(next, nets(next), next.probes)).toEqual([`v:${nets(next).R2[0]}`]);
  });

  it("name another pin of the wire when their own part is deleted", () => {
    const next = apply(probed(s, "R1.2"), { type: "delete", selection: gone("R1") });
    expect(next.probes).toEqual(["R2.1"]);
    expect(next.logic).toEqual(["R2.1"]);
    expect(next.serial).toEqual({ baud: 9600, rx: "R2.1", tx: "R2.1" });
  });

  it("go with the part whose current they show; the others keep their channel", () => {
    const next = apply(probed(s, "i:R1", "out"), { type: "delete", selection: gone("R1") });
    expect(next.probes).toEqual([null, "out"]);
    expect(probeSlots(next, nets(next), next.probes)).toEqual([{ key: "v:out", slot: 1 }]);
    const none = apply({ ...s, probes: ["i:R1"] }, { type: "delete", selection: gone("R1") });
    expect("probes" in none).toBe(false);
  });

  it("follow a net label that is renamed or deleted", () => {
    const renamed = apply(probed(s, "out"), { type: "setText", id: label, text: "moist" });
    expect(probeKeys(renamed, nets(renamed), renamed.probes)).toEqual(["v:moist"]);
    const bare = apply(probed(s, "out"), { type: "delete", selection: gone(label) });
    expect(probeKeys(bare, nets(bare), bare.probes)).toEqual([`v:${nets(bare).R2[1]}`]);
  });

  it("follow a renamed part", () => {
    const next = apply(probed(s, "R1.2", "i:R1", "R2.1"), { type: "renamePart", id: "R1", newId: "Rx" });
    expect(next.probes).toEqual(["Rx.2", "i:Rx", "R2.1"]);
  });
});
