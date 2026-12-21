import { describe, expect, it } from "vitest";
import type { Netlist } from "@/engine/protocol";
import { toggleLine, withSerialDrivers } from "./useSerialLines";

describe("serial lines", () => {
  it("the probe adds a net at 9600 baud, listening only, and takes it away again", () => {
    const one = toggleLine([], "sw_tx");
    expect(one).toEqual([{ net: "sw_tx", baud: 9600, sendTo: null }]);
    expect(toggleLine(one, "sw_tx")).toEqual([]);
  });

  it("a line drives the circuit only when it has a net to send on", () => {
    const netlist: Netlist = { elements: [{ kind: "resistor", id: "R1", a: "x", b: "0", ohms: 1 }] };
    const line = { net: "tx", baud: 4800, sendTo: null };
    expect(withSerialDrivers(netlist, [line], 5)).toBe(netlist);
    const added = withSerialDrivers(netlist, [{ ...line, sendTo: "rx" }], 3.3).elements.slice(1);
    expect(added).toMatchObject([
      { kind: "serialTx", id: "serial:tx:TX", baud: 4800, high: 3.3 },
      { kind: "resistor", b: "rx" },
    ]);
  });
});
