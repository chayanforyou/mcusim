/**
 * Test fixtures: circuits written as "which net is on which pin" (a net label
 * or ground on every pin, no wires), solved by the real wasm engine.
 * Imported by tests only.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { addPoints, rotate } from "@/editor/geometry";
import type { Part, Schematic } from "@/editor/model";
import { connectivity } from "@/editor/netlist";
import {
  decodeReply,
  type DcSolution,
  type ImportedLibrary,
  type Netlist,
  type TranResult,
} from "@/engine/protocol";
import { partCurrents } from "@/editor/flow";
import { initSync, runTransient, solveDc, TransientSession } from "@/engine/wasm/engine";
import { defaultParams, PARTS, pinOffsets, type PartKind } from "./registry";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

export interface Spec {
  kind: PartKind;
  /** Net per pin; "0" is ground. */
  nets: string[];
  id?: string;
  model?: string;
  params?: Record<string, number>;
  text?: string;
  ports?: string[];
}

/** A schematic with each part far from the others and a label (or ground) on every pin. */
export function circuit(specs: Spec[], spice?: string): Schematic {
  const parts: Part[] = [];
  specs.forEach((sp, i) => {
    const id = sp.id ?? `${PARTS[sp.kind].prefix}${i + 1}`;
    const part: Part = {
      id,
      kind: sp.kind,
      at: [400 * i, 0],
      rot: 0,
      params: { ...defaultParams(sp.kind), ...sp.params },
      ...(sp.model ? { model: sp.model } : {}),
      ...(sp.text ? { text: sp.text } : {}),
      ...(sp.ports ? { ports: sp.ports } : {}),
    };
    parts.push(part);
    pinOffsets(part).forEach((off, k) => {
      const at = addPoints(part.at, rotate(off, 0));
      const net = sp.nets[k];
      // No net: the pin stays unconnected.
      if (net === undefined || net === "") return;
      parts.push(
        net === "0"
          ? { id: `G_${id}_${k}`, kind: "ground", at, rot: 0, params: {} }
          : { id: `L_${id}_${k}`, kind: "label", at, rot: 0, params: {}, text: net },
      );
    });
  });
  return { version: 1, name: "test", parts, wires: [], ...(spice ? { spice } : {}) };
}

export function netlistOf(s: Schematic, lib: ImportedLibrary | null = null): Netlist {
  const c = connectivity(s, lib);
  expect(c.warnings).toEqual([]);
  return c.netlist;
}

export function dc(netlist: Netlist): DcSolution {
  const r = decodeReply<DcSolution>(solveDc(JSON.stringify(netlist)));
  if (!("ok" in r)) throw new Error(r.error);
  return r.ok;
}

export function tran(netlist: Netlist, tstop: number, tstep: number): TranResult {
  const r = decodeReply<TranResult>(runTransient(JSON.stringify(netlist), JSON.stringify({ tstop, tstep })));
  if (!("ok" in r)) throw new Error(r.error);
  return r.ok;
}

export const V = (volts: number, pos: string, neg = "0"): Spec => ({
  kind: "dcVoltage",
  nets: [pos, neg],
  params: { volts },
});
export const R = (ohms: number, a: string, b: string): Spec => ({
  kind: "resistor",
  nets: [a, b],
  params: { ohms },
});

/** Current into each pin of each part after running `s` to `until`, as the canvas shows them. */
export function partCurrentsAt(s: Schematic, until: number, tstep = until / 100): Record<string, number[]> {
  const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep }));
  while (session.time() < until * (1 - 1e-12)) session.advance(until, 1e6);
  const flat = session.deviceCurrents();
  const devices: Record<string, number[]> = {};
  let k = 0;
  for (const id of session.devices()) {
    devices[id] = Array.from(flat.subarray(k + 1, k + 1 + flat[k]));
    k += 1 + flat[k];
  }
  session.free();
  return partCurrents(s, devices);
}
