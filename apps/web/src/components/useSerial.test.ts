import { describe, expect, it } from "vitest";
import type { Schematic } from "@/editor/model";
import { connectivity } from "@/editor/netlist";
import type { ElementSpec, Netlist } from "@/engine/protocol";
import { circuit } from "@/parts/fixtures";
import { UNO_PINS } from "@/parts/registry";
import { serialLines, serialPorts, withSerialDrivers, type SerialPort } from "./useSerial";

const port = (id: string, rx: string | null, tx: string | null, baud = 9600): SerialPort => ({
  id,
  baud,
  rx,
  tx,
});
const portsOf = (s: Schematic) => serialPorts(s, connectivity(s).nets);
const terminal = (id: string, nets: string[], baud = 9600) => ({
  kind: "virtualTerminal" as const,
  id,
  nets,
  params: { baud },
});
const uno = {
  kind: "arduinoUno" as const,
  id: "U1",
  nets: UNO_PINS.map((name) => ({ D1: "a", D0: "b" })[name] ?? ""),
};

describe("serial ports", () => {
  it("are the virtual terminals, by their wires, each with its own baud rate", () => {
    const s = circuit([uno, terminal("VT1", ["a", "b"], 115200), terminal("VT2", ["", ""])]);
    // The tab receives on the chip's TX and sends on its RX.
    expect(portsOf(s)).toEqual([port("VT1", "a", "b", 115200), port("VT2", null, null)]);
  });

  it("leave out a pin on ground; labels and wires alone make no port", () => {
    expect(portsOf(circuit([uno, terminal("VT1", ["a", "0"])]))).toEqual([port("VT1", "a", null)]);
    expect(portsOf(circuit([{ ...uno, nets: UNO_PINS.map((n) => (n === "D1" ? "TX" : "")) }]))).toEqual([]);
  });
});

describe("serial lines", () => {
  const chip = (id: string, net: string, model: Record<string, number>): ElementSpec => ({
    kind: "logic",
    id,
    chip: "x",
    pins: [net],
    model,
  });
  const netlist: Netlist = { elements: [chip("U1", "five", { VCC: 5 }), chip("U2", "three", { VDD: 3.3 })] };

  it("follow the supply of the chip on them", () => {
    const [a, b] = serialLines([port("VT1", "five", "three"), port("VT2", "bare", null)], netlist, 4);
    expect([a.rx.high, a.tx.high, b.rx.high]).toEqual([5, 3.3, 4]);
  });

  it("drive the circuit from a wired RX only, each terminal on its own", () => {
    const none = serialLines([port("VT1", "five", null)], netlist, 5);
    expect(withSerialDrivers(netlist, none)).toBe(netlist);
    const two = serialLines([port("VT1", null, "five"), port("VT2", null, "three", 4800)], netlist, 5);
    expect(withSerialDrivers(netlist, two).elements.slice(2)).toMatchObject([
      { kind: "serialTx", id: "VT1:TX", baud: 9600, high: 5 },
      { kind: "resistor", b: "five" },
      { kind: "serialTx", id: "VT2:TX", baud: 4800, high: 3.3 },
      { kind: "resistor", b: "three" },
    ]);
  });
});
