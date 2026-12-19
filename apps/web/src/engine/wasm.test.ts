/**
 * End-to-end: the real wasm engine (built by `npm run wasm`) solves the divider
 * schematic exactly as the worker would. Fails if the wasm build is missing.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DIVIDER } from "@/editor/fixtures";
import { connectivity } from "@/editor/netlist";
import { decodeReply, type DcSolution, type Netlist, type TranParams, type TranResult } from "./protocol";
import { RealtimeRunner, type Chunk } from "./runner";
import { engineVersion, initSync, runTransient, solveDc, TransientSession } from "./wasm/engine";

initSync({ module: readFileSync(fileURLToPath(new URL("./wasm/engine_bg.wasm", import.meta.url))) });

describe("wasm engine", () => {
  it("reports a version", () => {
    expect(engineVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("solves the divider: 12 V * 5k / 15k = 4 V", () => {
    const r = decodeReply<DcSolution>(solveDc(JSON.stringify(connectivity(DIVIDER).netlist)));
    if (!("ok" in r)) throw new Error(r.error);
    expect(r.ok.nodeVoltages.N1).toBeCloseTo(12, 9);
    expect(r.ok.nodeVoltages.out).toBeCloseTo(4, 9);
    expect(r.ok.branchCurrents.V1).toBeCloseTo(-0.8e-3, 12);
  });

  it("runs a transient: RC charging from a pulse", () => {
    const netlist: Netlist = {
      elements: [
        {
          kind: "voltageSource",
          id: "V1",
          pos: "in",
          neg: "0",
          volts: { shape: "pulse", v1: 0, v2: 1, rise: 1e-9, width: 1 },
        },
        { kind: "resistor", id: "R1", a: "in", b: "out", ohms: 1000 },
        { kind: "capacitor", id: "C1", a: "out", b: "0", farads: 1e-6 },
      ],
    };
    const r = decodeReply<TranResult>(
      runTransient(JSON.stringify(netlist), JSON.stringify({ tstop: 5e-3, tstep: 1e-5 })),
    );
    if (!("ok" in r)) throw new Error(r.error);
    const { time, nodeVoltages } = r.ok;
    expect(time.at(-1)).toBe(5e-3);
    expect(nodeVoltages.out.at(-1)).toBeCloseTo(1 - Math.exp(-5), 3);
  });

  it("powers an RC on from zero instead of its operating point", () => {
    const netlist: Netlist = {
      elements: [
        { kind: "voltageSource", id: "V1", pos: "in", neg: "0", volts: 1 },
        { kind: "resistor", id: "R1", a: "in", b: "out", ohms: 1000 },
        { kind: "capacitor", id: "C1", a: "out", b: "0", farads: 1e-6 },
      ],
    };
    const out = (params: TranParams) => {
      const r = decodeReply<TranResult>(runTransient(JSON.stringify(netlist), JSON.stringify(params)));
      if (!("ok" in r)) throw new Error(r.error);
      return r.ok.nodeVoltages.out;
    };
    expect(out({ tstop: 1e-3, tstep: 1e-5 })[0]).toBeCloseTo(1, 9);
    const zero = out({ tstop: 1e-3, tstep: 1e-5, start: "zero" });
    expect(zero[0]).toBeCloseTo(0, 9);
    expect(zero.at(-1)).toBeCloseTo(1 - Math.exp(-1), 2);
  });

  it("streams a live run that matches the one-shot transient", () => {
    const netlist: Netlist = {
      elements: [
        {
          kind: "voltageSource",
          id: "V1",
          pos: "in",
          neg: "0",
          volts: { shape: "sine", offset: 0, amplitude: 1, freq: 1e3 },
        },
        { kind: "resistor", id: "R1", a: "in", b: "out", ohms: 1000 },
        { kind: "capacitor", id: "C1", a: "out", b: "0", farads: 1e-7 },
      ],
    };
    const session = new TransientSession(
      JSON.stringify(netlist),
      JSON.stringify({ tstep: 1e-5, maxStep: 1e-5 }),
    );
    const chunks: Chunk[] = [];
    let t = 0;
    const queue: (() => void)[] = [];
    const runner = new RealtimeRunner(
      session,
      { speed: 1e-3, probes: ["R1", "C1"] },
      (c) => chunks.push(c),
      (m) => {
        throw new Error(m);
      },
      { now: () => t, schedule: (fn) => (queue.push(fn), () => {}) },
    );
    runner.start();
    // 125 ticks of 16 ms at 1 ms/s: 2 ms simulated.
    for (let i = 0; i < 125; i++) {
      t += 16;
      queue.shift()!();
    }
    const cols = chunks[0].columns;
    expect(cols).toEqual(["t", "v:in", "v:out", "i:R1", "i:C1"]);
    const rows = chunks.slice(1).flatMap((c) => Array.from(c.rows));
    const w = cols.length;
    const times = rows.filter((_, i) => i % w === 0);
    const vout = rows.filter((_, i) => i % w === 2);

    const r = decodeReply<TranResult>(
      runTransient(
        JSON.stringify(netlist),
        JSON.stringify({ tstop: times.at(-1), tstep: 1e-5, maxStep: 1e-5 }),
      ),
    );
    if (!("ok" in r)) throw new Error(r.error);
    // Identical step by step; only the one-shot's final landing on tstop may differ by an ulp.
    expect(times.slice(0, -1)).toEqual(r.ok.time.slice(1, -1));
    expect(vout.slice(0, -1)).toEqual(r.ok.nodeVoltages.out.slice(1, -1));
    expect(times.at(-1)).toBeCloseTo(r.ok.time.at(-1)!, 15);
    // Probe currents: KCL at `out` (into R1's second pin = minus into its first).
    for (let i = 0; i < times.length; i++) {
      const [iR, iC] = [rows[i * w + 3], rows[i * w + 4]];
      expect(iR - iC).toBeCloseTo(0, 9);
    }
    expect(Object.keys(chunks.at(-1)!.currents)).toEqual(["V1", "R1", "C1"]);
    session.free();
  });

  it("a live session takes switch flips and runs logic", () => {
    // Switch → inverter: closing the switch pulls the input high, the output goes low.
    const netlist: Netlist = {
      elements: [
        { kind: "voltageSource", id: "V1", pos: "vcc", neg: "0", volts: 5 },
        { kind: "switch", id: "S1", a: "vcc", b: "in" },
        { kind: "resistor", id: "R1", a: "in", b: "0", ohms: 10e3 },
        { kind: "logic", id: "U1", chip: "not", pins: ["in", "out"] },
      ],
    };
    const session = new TransientSession(JSON.stringify(netlist), JSON.stringify({ tstep: 1e-7 }));
    const out = session.nodes().indexOf("out") + 1;
    const last = (rows: Float64Array) => rows[rows.length - session.nodes().length - 1 + out];
    expect(last(session.advance(1e-6, 10_000))).toBeGreaterThan(4.9);
    session.setInput("S1", 0, 1);
    expect(last(session.advance(2e-6, 10_000))).toBeLessThan(0.1);
    expect(() => session.setInput("R1", 0, 1)).toThrow(/no input/);
    session.free();
  });

  it("returns errors as data", () => {
    const r = decodeReply(solveDc(JSON.stringify({ elements: [] })));
    expect(r).toEqual({ error: "circuit is empty" });
  });
});
