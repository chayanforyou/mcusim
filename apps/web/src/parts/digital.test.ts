/**
 * Digital and mixed-signal parts end to end: pinouts agree with the engine's
 * library, and circuits built from them simulate as their datasheets say.
 */
import { describe, expect, it } from "vitest";
import { partCurrents } from "@/editor/flow";
import { decodeReply } from "@/engine/protocol";
import { chipPins } from "@/engine/wasm/engine";
import { adcPins, ASWITCH_PINS, CHIPS, dacPins, gatePins, type ChipPin } from "./chips";
import { circuit, dc, netlistOf, R, tran, V, type Spec } from "./fixtures";
import { GATE_TYPES, pinNamesOf, pinOffsets } from "./registry";

/** Pins of `chip` as the engine builds it. */
function enginePins(chip: string, params: Record<string, number> = {}): ChipPin[] {
  const r = decodeReply<ChipPin[]>(chipPins(chip, JSON.stringify(params)));
  if (!("ok" in r)) throw new Error(r.error);
  return r.ok;
}

describe("chip pinouts match the engine", () => {
  it.each(CHIPS.map((c) => [c.name, c.pins] as const))("%s", (name, pins) => {
    expect(pins).toEqual(enginePins(name));
  });

  it("gates, ADC, DAC and the analog switch", () => {
    for (const n of [2, 3, 4]) expect(gatePins(n)).toEqual(enginePins("nand", { INPUTS: n }));
    expect(gatePins(1)).toEqual(enginePins("not"));
    for (const bits of [4, 8, 12]) {
      expect(adcPins(bits)).toEqual(enginePins("adc", { BITS: bits }));
      expect(dacPins(bits)).toEqual(enginePins("dac", { BITS: bits }));
    }
    expect(ASWITCH_PINS).toEqual(enginePins("aswitch"));
  });

  it("chip boxes have one grid point per pin", () => {
    const part = circuit([{ kind: "chip", model: "CD4017", nets: [] }]).parts[0];
    const offsets = pinOffsets(part);
    expect(new Set(offsets.map((p) => p.join())).size).toBe(14);
    expect(offsets.every(([x, y]) => x % 20 === 0 && y % 20 === 0)).toBe(true);
    expect(pinNamesOf(part)?.[3]).toBe("Q0");
  });
});

const gate = (type: string, nets: string[], inputs = 2): Spec => ({
  kind: "gate",
  model: type,
  nets,
  params: { inputs },
});

describe("logic parts simulate", () => {
  it("every gate type follows its truth table at the operating point", () => {
    // Inputs 1 and 0 (5 V and ground).
    const expected: Record<string, boolean> = {
      and: false,
      nand: true,
      or: true,
      nor: false,
      xor: true,
      xnor: false,
      not: false,
      buf: true,
    };
    for (const { name } of GATE_TYPES) {
      const one = name === "not" || name === "buf";
      const s = dc(netlistOf(circuit([V(5, "hi"), gate(name, one ? ["hi", "y"] : ["hi", "0", "y"])])));
      expect(s.nodeVoltages.y > 2.5, name).toBe(expected[name]);
    }
  });

  it("a NAND latch from a 74HC00 holds its state", () => {
    // ~S pulses low at 1 µs, then both inputs rest high: Q stays set.
    const nets = ["s", "qn", "q", "q", "r", "qn", "0", "0", "x3", "0", "0", "x4"];
    const r = tran(
      netlistOf(
        circuit([
          V(5, "r"),
          {
            kind: "pulseVoltage",
            nets: ["s", "0"],
            params: { v1: 5, v2: 0, delay: 1e-6, width: 1e-6, period: 0, rise: 1e-9, fall: 1e-9 },
          },
          { kind: "chip", model: "74HC00", nets },
        ]),
      ),
      5e-6,
      50e-9,
    );
    const q = r.nodeVoltages.q;
    const at = (t: number) => q[r.time.findIndex((x) => x >= t)];
    expect(at(0.5e-6)).toBeLessThan(0.1);
    expect(at(1.5e-6)).toBeGreaterThan(4.9);
    expect(at(4.5e-6)).toBeGreaterThan(4.9);
  });

  it("a clock drives a CD4017 decade counter one step per edge", () => {
    // 100 kHz clock: rising edges at 10, 20, 30 µs → Q3 high at 35 µs.
    const outs = Array.from({ length: 10 }, (_, k) => `q${k}`);
    const r = tran(
      netlistOf(
        circuit([
          { kind: "clock", nets: ["clk"], params: { freq: 100e3 } },
          { kind: "chip", model: "CD4017", nets: ["clk", "0", "0", ...outs, "co"] },
        ]),
      ),
      35e-6,
      0.5e-6,
    );
    const last = (n: string) => r.nodeVoltages[n].at(-1)!;
    expect(outs.filter((n) => last(n) > 2.5)).toEqual(["q3"]);
  });

  it("ADC reads a potentiometer and a DAC writes it back", () => {
    // Wiper at 30 % of 5 V = 1.5 V → 4-bit code floor(4.8) = 4 → DAC 4/16 · 5 V.
    const bits = ["d0", "d1", "d2", "d3"];
    const r = tran(
      netlistOf(
        circuit([
          V(5, "vcc"),
          { kind: "potentiometer", nets: ["0", "w", "vcc"], params: { position: 0.3 } },
          { kind: "clock", nets: ["clk"], params: { freq: 1e6 } },
          { kind: "adc", nets: ["w", "clk", ...bits], params: { bits: 4 } },
          { kind: "dac", nets: [...bits, "out"], params: { bits: 4 } },
          R(1e6, "out", "0"),
        ]),
      ),
      2e-6,
      50e-9,
    );
    // The ADC input's 1 GΩ load pulls the wiper down by microvolts.
    expect(r.nodeVoltages.w.at(-1)).toBeCloseTo(1.5, 4);
    expect(r.nodeVoltages.out.at(-1)).toBeCloseTo((4 / 16) * 5, 3);
  });

  it("the analog switch passes its signal only while controlled high", () => {
    const off = dc(
      netlistOf(circuit([V(2, "sig"), { kind: "aswitch", nets: ["sig", "out", "0"] }, R(900, "out", "0")])),
    );
    expect(off.nodeVoltages.out).toBeLessThan(1e-5);
    const on = dc(
      netlistOf(
        circuit([V(2, "sig"), V(5, "c"), { kind: "aswitch", nets: ["sig", "out", "c"] }, R(900, "out", "0")]),
      ),
    );
    expect(on.nodeVoltages.out).toBeCloseTo(1.8, 6);
  });

  it("logic output currents reach the pins (for current flow)", () => {
    const doc = circuit([V(5, "hi"), gate("nand", ["0", "0", "y"]), R(1e3, "y", "0")]);
    const s = tran(netlistOf(doc), 1e-6, 0.1e-6);
    expect(s.nodeVoltages.y.at(-1)).toBeGreaterThan(4.7);
    const out = 4.76 / 1e3;
    const currents = partCurrents(doc, { "U2:Y": [-out], "U2:A": [0], "U2:B": [0] });
    expect(currents.U2).toEqual([0, 0, -out]);
  });
});
