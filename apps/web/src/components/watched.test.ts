import { describe, expect, it } from "vitest";
import { connectivity } from "@/editor/netlist";
import { circuit } from "@/parts/fixtures";
import { watchedSignals } from "./watched";

describe("watchedSignals", () => {
  const { parts, wires, ...rest } = circuit([
    { kind: "voltmeter", id: "VM1", nets: ["a", "0"], params: {} },
    { kind: "ammeter", id: "AM1", nets: ["b", "c"], params: {} },
    { kind: "buzzer", id: "BZ1", nets: ["d", "0"], params: {} },
    { kind: "resistor", id: "R1", nets: ["e", "0"], params: {} },
  ]);
  const { nets } = connectivity({ parts, wires, ...rest });

  it("takes the meters and buzzers, and no other net", () => {
    const { probes, nets: read } = watchedSignals(parts, nets, [], [], []);
    expect(probes).toEqual(["AM1"]);
    // The buzzer is heard by the current through it, read behind its resistance.
    expect(read).toEqual(["BZ1:n", "a"]);
  });

  it("takes every probe: scope, logic analyzer, serial", () => {
    const read = watchedSignals(
      [],
      {},
      ["v:s", "i:R1", "v:l"],
      ["l", "m"],
      [
        { rx: "r", tx: "t" },
        { rx: "u", tx: null },
      ],
    );
    expect(read).toEqual({ probes: ["R1"], nets: ["l", "m", "r", "s", "t", "u"] });
  });
});
