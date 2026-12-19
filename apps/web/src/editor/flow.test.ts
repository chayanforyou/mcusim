import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { initSync, TransientSession } from "@/engine/wasm/engine";
import { DIVIDER } from "./fixtures";
import { wireFlows } from "./flow";
import { connectivity } from "./netlist";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

/** Terminal currents of the divider, as the engine reports them. */
function engineCurrents() {
  const net = connectivity(DIVIDER).netlist;
  const s = new TransientSession(JSON.stringify(net), JSON.stringify({ tstep: 1e-6, maxStep: 1e-6 }));
  s.advance(1e-6, 10);
  const flat = s.deviceCurrents();
  const out: Record<string, number[]> = {};
  let k = 0;
  for (const id of s.devices()) {
    out[id] = Array.from(flat.subarray(k + 1, k + 1 + flat[k]));
    k += 1 + flat[k];
  }
  s.free();
  return out;
}

describe("wireFlows", () => {
  it("carries the divider's 0.8 mA around the loop, in the right direction", () => {
    const flows = wireFlows(DIVIDER, engineCurrents());
    const by = (id: string) => flows.filter((f) => f.wire === id).map((f) => f.current);
    const mA = 0.8e-3;
    // Out of V1's + pin, up and right to R1 (wires drawn in that direction).
    expect(by("w1")[0]).toBeCloseTo(mA, 9);
    expect(by("w2")[0]).toBeCloseTo(mA, 9);
    expect(by("w3")[0]).toBeCloseTo(mA, 9);
    expect(by("w4")[0]).toBeCloseTo(mA, 9);
    // Back along the bottom, drawn left to right but flowing right to left.
    expect(by("w7")[0]).toBeCloseTo(-mA, 9);
    // w6 is split where the ground symbol meets it; both halves carry the return current.
    expect(by("w6")).toHaveLength(2);
    by("w6").forEach((i) => expect(i).toBeCloseTo(-mA, 9));
    expect(by("w5")[0]).toBeCloseTo(-mA, 9);
  });

  it("sends a group's imbalance through its ground", () => {
    // Two wire groups, each grounded: R's current returns through the ground plane.
    const s = {
      ...DIVIDER,
      parts: [
        ...DIVIDER.parts.filter((p) => p.id !== "GND1"),
        { id: "GND1", kind: "ground" as const, at: [120, 280] as const, rot: 0 as const, params: {} },
        { id: "GND2", kind: "ground" as const, at: [320, 280] as const, rot: 0 as const, params: {} },
      ],
      wires: DIVIDER.wires.filter((w) => w.id !== "w6"),
    };
    const flows = wireFlows(s, { V1: [-1e-3, 1e-3], R1: [1e-3, -1e-3], R2: [1e-3, -1e-3] });
    const w7 = flows.find((f) => f.wire === "w7")!;
    const w5 = flows.find((f) => f.wire === "w5")!;
    expect(w7.current).toBeCloseTo(-1e-3, 12); // from R2 down into GND2
    expect(w5.current).toBeCloseTo(-1e-3, 12); // from GND1 up into V1-
  });

  it("is zero without currents", () => {
    expect(wireFlows(DIVIDER, {}).every((f) => f.current === 0)).toBe(true);
  });
});
