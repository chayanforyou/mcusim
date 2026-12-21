import { describe, expect, it } from "vitest";
import type { Netlist } from "@/engine/protocol";
import { toggleSerial, withSerialDriver, type SerialNets } from "./useSerial";

const NONE: SerialNets = { baud: 9600, rx: null, tx: null };

describe("serial pins", () => {
  it("the probe connects RX first, then TX, and no third wire", () => {
    const rx = toggleSerial(NONE, "chip_tx").serial;
    expect(rx).toEqual({ ...NONE, rx: "chip_tx" });
    const both = toggleSerial(rx, "chip_rx").serial;
    expect(both).toEqual({ ...NONE, rx: "chip_tx", tx: "chip_rx" });
    expect(toggleSerial(both, "other")).toEqual({ serial: both, full: true });
    // With RX taken off, the next click puts it back.
    const tx = toggleSerial(both, "chip_tx").serial;
    expect(tx).toEqual({ ...NONE, tx: "chip_rx" });
    expect(toggleSerial(tx, "chip_tx").serial).toEqual(both);
  });

  it("clicking one wire again turns RX into TX, then takes it off", () => {
    const rx = toggleSerial(NONE, "a").serial;
    const tx = toggleSerial(rx, "a").serial;
    expect(tx).toEqual({ ...NONE, tx: "a" });
    expect(toggleSerial(tx, "a").serial).toEqual(NONE);
  });

  it("only TX drives the circuit; RX alone leaves it as it is", () => {
    const netlist: Netlist = { elements: [{ kind: "resistor", id: "R1", a: "x", b: "0", ohms: 1 }] };
    expect(withSerialDriver(netlist, { ...NONE, rx: "chip_tx" }, 5)).toBe(netlist);
    const added = withSerialDriver(netlist, { baud: 4800, rx: null, tx: "chip_rx" }, 3.3).elements.slice(1);
    expect(added).toMatchObject([
      { kind: "serialTx", id: "serial:TX", baud: 4800, high: 3.3 },
      { kind: "resistor", b: "chip_rx" },
    ]);
  });
});
