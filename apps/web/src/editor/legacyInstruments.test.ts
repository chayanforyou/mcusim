/**
 * Documents with the removed oscilloscope and logic analyser parts still open: the fixtures
 * `fixtures/*.v9.mcusim.json` are two built-in examples as saved with those parts (revision 9).
 * Each opens without the part, its channels as stored probes in channel order, and without the
 * wires and labels that only led to it.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { connectivity } from "./netlist";
import { probeKeys } from "./probeRefs";
import { parseSchematic } from "./storage";

const fixture = (id: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${id}.v9.mcusim.json`, import.meta.url), "utf8"));

describe("documents with an oscilloscope or logic analyser part", () => {
  it("open with the scope's connected channels as probes, A to D", () => {
    const raw = fixture("ujt-oscillator");
    const s = parseSchematic(raw);
    expect(s.parts.map((p) => p.kind)).not.toContain("scope");
    // A: the "cap" label (the one at the scope went), B: the UJT's B1 pin.
    expect(s.probes).toEqual(["cap", "Q1.B1"]);
    expect(s.parts.filter((p) => p.text === "cap")).toHaveLength(1);
    // The wires to channel B and REF are gone, the rest kept.
    expect(s.wires.length).toBeLessThan(raw.wires.length);
    const conn = connectivity(s);
    expect(Object.values(conn.loose).flat()).not.toContain(true);
    expect(probeKeys(s, conn.nets, s.probes)).toHaveLength(2);
    // The part's default trigger (A, rising through 0 V) is kept; its scales were automatic.
    expect(s.scopeSettings).toEqual({ trigger: { channel: "A", rising: true, level: 0 } });
  });

  it("open with the analyser's connected inputs as logic channels, D0 first", () => {
    const raw = fixture("logic-analyser-counter");
    const s = parseSchematic(raw);
    expect(s.parts.map((p) => p.kind)).not.toContain("logicAnalyzer");
    expect(s.logic).toEqual(["clk", "q0", "q1", "q2", "q3"]);
    // One label per signal is left, on the circuit.
    for (const n of ["clk", "q0", "q1", "q2"]) expect(s.parts.filter((p) => p.text === n)).toHaveLength(1);
    const conn = connectivity(s);
    expect(probeKeys(s, conn.nets, s.logic)).toHaveLength(5);
    expect(s.logicSettings).toEqual({ thresholds: { low: 1.5, high: 3.5 } });
  });

  it("carry a part's non-default settings to the dock channels its channels land on", () => {
    const raw = fixture("ujt-oscillator");
    const scope = raw.parts.find((p: { kind: string }) => p.kind === "scope");
    // A shows "cap", B the pulses: B lands on dock channel B, and triggers falling at 1 V.
    Object.assign(scope.params, { divB: 0.5, offsetB: -1, acB: 1, trigSource: 2, trigEdge: 1, trigLevel: 1 });
    expect(parseSchematic(raw).scopeSettings).toEqual({
      channels: { B: { div: 0.5, offset: -1, ac: true } },
      trigger: { channel: "B", rising: false, level: 1 },
    });

    const la = fixture("logic-analyser-counter");
    // D0 clk … D4 q3; an I2C decoder with SCL on D1 (q0) and SDA on D7 (not wired).
    Object.assign(la.parts.find((p: { kind: string }) => p.kind === "logicAnalyzer").params, {
      low: 1,
      high: 2,
      decoder: 3,
      role0: 1,
      role1: 7,
    });
    expect(parseSchematic(la).logicSettings).toEqual({
      thresholds: { low: 1, high: 2 },
      decoder: { name: "I2C", inputs: [1, -1] },
    });
  });

  it("open without a virtual terminal, and without the wires and labels that only led to it", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../e2e/fixtures/uno-terminal.mcusim.json", import.meta.url), "utf8"),
    );
    const s = parseSchematic(raw);
    expect(raw.parts.map((p: { kind: string }) => p.kind)).toContain("terminal");
    expect(s.parts.map((p) => p.kind)).toContain("arduinoUno");
    expect(s.parts.map((p) => p.kind)).not.toContain("terminal");
    const conn = connectivity(s);
    expect(conn.warnings).toEqual([]);
    expect(s.probes ?? s.logic).toBeUndefined();
  });

  it("drop an unconnected instrument without a trace", () => {
    const s = parseSchematic({
      version: 1,
      name: "t",
      geometry: 9,
      parts: [{ id: "OSC1", kind: "scope", at: [0, 0], rot: 0, params: { divA: 0.5 } }],
      wires: [],
      panels: { OSC1: { float: true, x: 0, y: 0, w: 100, h: 100 } },
    });
    expect(s).toEqual({ version: 1, name: "t", parts: [], wires: [] });
  });
});
