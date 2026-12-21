import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { apply } from "@/editor/ops";
import { emptySchematic, onlyPart } from "@/editor/model";
import { decodeReply, type TranResult } from "@/engine/protocol";
import { initSync, runTransient } from "@/engine/wasm/engine";
import { connectivity } from "@/editor/netlist";
import { parseSchematic } from "@/editor/storage";
import { parsePwl, PARTS } from "./registry";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

describe("parsePwl", () => {
  it("reads pairs with SI prefixes", () => {
    expect(parsePwl("0 0, 1m 5,2m  -1.5")).toEqual([
      [0, 0],
      [1e-3, 5],
      [2e-3, -1.5],
    ]);
  });

  it("explains what is wrong", () => {
    expect(parsePwl("")).toMatch(/at least one/);
    expect(parsePwl("0 0, 1m")).toMatch(/not a time and a value/);
    expect(parsePwl("1m 0, 0 5")).toMatch(/increasing/);
  });
});

/** Source between `out` and ground, loaded by 1k, simulated for `tstop`. */
function simulate(kind: "sineVoltage" | "pulseVoltage" | "pwlVoltage", tstop: number) {
  let s = apply(emptySchematic(), { type: "addPart", kind, at: [0, 0] });
  s = apply(s, { type: "addPart", kind: "resistor", at: [100, 0] });
  s = apply(s, { type: "rotate", selection: onlyPart("R1") });
  s = apply(s, { type: "addPart", kind: "ground", at: [0, 40] });
  s = apply(s, { type: "addPart", kind: "ground", at: [100, 40] });
  s = apply(s, {
    type: "addWires",
    segments: [
      [
        [0, -40],
        [100, -40],
      ],
    ],
  });
  const { netlist, warnings } = connectivity(s);
  expect(warnings).toEqual([]);
  const r = decodeReply<TranResult>(
    runTransient(JSON.stringify(netlist), JSON.stringify({ tstop, tstep: tstop / 400 })),
  );
  if (!("ok" in r)) throw new Error(r.error);
  const net = Object.keys(r.ok.nodeVoltages)[0];
  return { s, t: r.ok.time, v: r.ok.nodeVoltages[net] };
}

const at = (t: number[], v: number[], x: number) => v[t.findIndex((ti) => ti >= x)];

describe("waveform sources", () => {
  it("sine: 5 V peak at 50 Hz by default", () => {
    const { t, v } = simulate("sineVoltage", 40e-3);
    expect(Math.max(...v)).toBeCloseTo(5, 2);
    expect(Math.min(...v)).toBeCloseTo(-5, 2);
    expect(at(t, v, 5e-3)).toBeCloseTo(5, 1);
  });

  it("pulse: 0/5 V square at 1 kHz by default", () => {
    const { t, v } = simulate("pulseVoltage", 3e-3);
    expect(at(t, v, 0.25e-3)).toBeCloseTo(5, 6);
    expect(at(t, v, 0.75e-3)).toBeCloseTo(0, 6);
    expect(at(t, v, 1.25e-3)).toBeCloseTo(5, 6);
  });

  it("pwl: follows its points and survives save/load", () => {
    const { s, t, v } = simulate("pwlVoltage", 3e-3);
    expect(s.parts[0].text).toBe(PARTS.pwlVoltage.text!.default);
    // On the 0..1 ms ramp to 5 V the source is exactly 5000·t.
    t.forEach((ti, i) => ti <= 1e-3 && expect(v[i]).toBeCloseTo(5000 * ti, 9));
    expect(at(t, v, 1.5e-3)).toBeCloseTo(5, 6);
    expect(parseSchematic(JSON.stringify(s)).parts[0].text).toBe(s.parts[0].text);
    const broken = { ...s, parts: s.parts.map((p, i) => (i === 0 ? { ...p, text: "oops" } : p)) };
    expect(() => parseSchematic(JSON.stringify(broken))).toThrow(/not a time and a value/);
  });

  it("a part's variants list it, share its pins and prefix, and name the same variants", () => {
    for (const def of Object.values(PARTS)) {
      if (!def.variants) continue;
      expect(def.variants.map((v) => v.kind)).toContain(def.kind);
      for (const v of def.variants) {
        const { pins, prefix, variants } = PARTS[v.kind];
        expect({ pins, prefix, variants }).toEqual({
          pins: def.pins,
          prefix: def.prefix,
          variants: def.variants,
        });
      }
    }
  });
});
