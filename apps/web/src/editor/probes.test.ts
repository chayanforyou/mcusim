import { describe, expect, it } from "vitest";
import { Sketch } from "@/examples/build";
import { connectivity } from "./netlist";
import { probeKeys } from "./probes";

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
