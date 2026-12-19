/**
 * Switches, potentiometer, relay and displays end to end, plus what a live
 * run receives when one is operated.
 */
import { describe, expect, it } from "vitest";
import { partCurrents } from "@/editor/flow";
import { connectivity } from "@/editor/netlist";
import { apply } from "@/editor/ops";
import { liveInputs, withoutInputs } from "@/engine/live";
import { circuit, dc, netlistOf, R, V } from "./fixtures";
import { MATRIX, SEGMENTS } from "./registry";

describe("switches and potentiometer", () => {
  it("a switch conducts only when closed, a push button only while pressed", () => {
    const out = (kind: "switch" | "pushButton", params: Record<string, number>) =>
      dc(netlistOf(circuit([V(5, "a"), { kind, nets: ["a", "b"], params }, R(1e3, "b", "0")]))).nodeVoltages
        .b;
    expect(out("switch", { closed: 0 })).toBeLessThan(1e-5);
    expect(out("switch", { closed: 1 })).toBeCloseTo(5, 4);
    expect(out("pushButton", {})).toBeLessThan(1e-5);
    expect(out("pushButton", { pressed: 1 })).toBeCloseTo(5, 4);
  });

  it("a changeover switch picks NC or NO", () => {
    const at = (on: number) =>
      dc(
        netlistOf(
          circuit([
            V(5, "a"),
            { kind: "spdt", nets: ["a", "nc", "no"], params: { on } },
            R(1e3, "nc", "0"),
            R(1e3, "no", "0"),
          ]),
        ),
      ).nodeVoltages;
    expect(at(0).nc).toBeCloseTo(5, 4);
    expect(at(1).no).toBeCloseTo(5, 4);
    expect(at(1).nc).toBeLessThan(1e-5);
  });

  it("a potentiometer divides by its wiper position", () => {
    const w = dc(
      netlistOf(
        circuit([
          V(10, "top"),
          { kind: "potentiometer", nets: ["0", "w", "top"], params: { position: 0.3 } },
        ]),
      ),
    ).nodeVoltages.w;
    expect(w).toBeCloseTo(3, 6);
  });
});

describe("relay", () => {
  it("pulls in on a 5 V coil and moves the contact to NO", () => {
    const relay = (coil: number) =>
      dc(
        netlistOf(
          circuit([
            V(coil, "coil"),
            V(12, "vcc"),
            { kind: "relay", nets: ["coil", "0", "vcc", "nc", "no"] },
            R(1e3, "nc", "0"),
            R(1e3, "no", "0"),
          ]),
        ),
      ).nodeVoltages;
    expect(relay(5).no).toBeCloseTo(12, 2);
    expect(relay(3).nc).toBeCloseTo(12, 2);
  });

  it("refuses a drop-out current above the pull-in current", () => {
    const doc = circuit([
      { kind: "relay", nets: ["a", "0", "c", "nc", "no"], params: { ion: 1e-3, ioff: 2e-3 } },
    ]);
    expect(connectivity(doc).warnings.join()).toMatch(/drop-out current must be below/);
  });
});

describe("displays", () => {
  it("a common-cathode 7-segment lights the driven segments", () => {
    // Segments a and b through 330 Ω from 5 V; the rest open.
    const nets = SEGMENTS.map((s) => (s === "a" || s === "b" ? `r${s}` : `n${s}`));
    const doc = circuit([
      V(5, "vcc"),
      R(330, "vcc", "ra"),
      R(330, "vcc", "rb"),
      { kind: "sevenSeg", id: "DS1", nets: [...nets, "0"] },
    ]);
    const s = dc(netlistOf(doc));
    // About (5 − 1.9) / 330 Ω through a red LED.
    expect(s.nodeVoltages.ra).toBeGreaterThan(1.6);
    expect(s.nodeVoltages.ra).toBeLessThan(2.2);
    const i = (5 - s.nodeVoltages.ra) / 330;
    const pins = partCurrents(doc, { "DS1.a": [i, -i], "DS1.b": [i, -i] }).DS1;
    expect(pins.slice(0, 3)).toEqual([i, i, 0]);
    expect(pins[SEGMENTS.length]).toBeCloseTo(-2 * i, 12);
  });

  it("a common-anode 7-segment sinks segment currents", () => {
    const doc = circuit([
      { kind: "sevenSeg", id: "DS1", nets: [...SEGMENTS.map((s) => `n${s}`), "vcc"], params: { anode: 1 } },
    ]);
    const pins = partCurrents(doc, { "DS1.g": [0.01, -0.01] }).DS1;
    expect(pins[6]).toBe(-0.01);
    expect(pins[SEGMENTS.length]).toBeCloseTo(0.01, 12);
  });

  it("an LED matrix lights the LED where a high row meets a low column", () => {
    const rows = Array.from({ length: MATRIX }, (_, k) => `r${k + 1}`);
    const cols = Array.from({ length: MATRIX }, (_, k) => `c${k + 1}`);
    const doc = circuit([
      V(5, "vcc"),
      R(220, "vcc", "r3"),
      R(1, "c5", "0"),
      { kind: "ledMatrix", id: "DS1", nets: [...rows, ...cols] },
    ]);
    const s = dc(netlistOf(doc));
    const i = (5 - s.nodeVoltages.r3) / 220;
    expect(i).toBeGreaterThan(10e-3);
    const currents = partCurrents(doc, { "DS1.r3c5": [i, -i] }).DS1;
    // Rows, columns, then the 64 LEDs row by row.
    expect(currents[2]).toBe(i);
    expect(currents[MATRIX + 4]).toBe(-i);
    expect(currents[2 * MATRIX + 2 * MATRIX + 4]).toBe(i);
  });
});

describe("live inputs", () => {
  const doc = circuit([
    V(5, "a"),
    { kind: "switch", id: "SW1", nets: ["a", "b"] },
    { kind: "potentiometer", id: "RV1", nets: ["b", "w", "0"] },
  ]);

  it("lists switch positions and wipers", () => {
    expect(liveInputs(netlistOf(doc))).toEqual([
      { element: "SW1", index: 0, value: 0 },
      { element: "RV1", index: 0, value: 0.5 },
    ]);
  });

  it("flipping a switch or turning a wiper does not change what restarts a run", () => {
    const flipped = apply(apply(doc, { type: "setParam", id: "SW1", key: "closed", value: 1 }), {
      type: "setParam",
      id: "RV1",
      key: "position",
      value: 0.9,
    });
    const key = (d: typeof doc) => JSON.stringify(withoutInputs(netlistOf(d)));
    expect(key(flipped)).toBe(key(doc));
    expect(liveInputs(netlistOf(flipped)).map((i) => i.value)).toEqual([1, 0.9]);
    // A real change (the resistance) does.
    const bigger = apply(doc, { type: "setParam", id: "RV1", key: "ohms", value: 47e3 });
    expect(key(bigger)).not.toBe(key(doc));
  });
});

describe("function generator while running", () => {
  const doc = circuit([{ kind: "funcGen", nets: ["o", "0"] }, R(1e3, "o", "0")]);
  const key = (d: typeof doc) => JSON.stringify(withoutInputs(netlistOf(d)));

  it("sends every setting as a live input, so a change does not restart the run", () => {
    let changed = doc;
    for (const [k, v] of [
      ["wave", 2],
      ["freq", 5e3],
      ["amplitude", 3],
      ["offset", 1],
      ["duty", 30],
      ["phase", 90],
    ] as const) {
      changed = apply(changed, { type: "setParam", id: "FG1", key: k, value: v });
    }
    expect(key(changed)).toBe(key(doc));
    expect(liveInputs(netlistOf(changed)).map((i) => i.value)).toEqual([2, 5e3, 3, 1, 0.3, 90]);
  });
});
