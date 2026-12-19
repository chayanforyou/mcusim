/** IGBT, UJT and tunnel diode in the real wasm engine. */
import { describe, expect, it } from "vitest";
import { circuit, dc, netlistOf, R, tran, V } from "./fixtures";
import { IGBTS } from "./special";

describe("special semiconductors", () => {
  it.each(IGBTS)("$name: Vce(sat) at rated current and VGE = 15 V, off below threshold", (t) => {
    const at = (vge: number, ic: number) =>
      dc(
        netlistOf(
          circuit([
            V(vge, "g"),
            { kind: "dcCurrent", nets: ["c", "0"], params: { amps: ic } },
            R(1e6, "c", "0"),
            { kind: "igbt", model: t.name, nets: ["c", "g", "0"] },
          ]),
        ),
      ).nodeVoltages.c;
    expect(Math.abs(at(15, t.ic) - t.vsat)).toBeLessThan(0.05);
    // 10 mA needs a little more than the threshold; 2 V below it, the IGBT blocks (1 MΩ to ground).
    expect(at(t.vth - 2, 1e-5)).toBeGreaterThan(9);
  });

  it("a UJT relaxation oscillator charges to its peak point, fires and restarts from the valley", () => {
    const s = circuit([
      V(12, "vbb"),
      R(10e3, "vbb", "e"),
      { kind: "capacitor", nets: ["e", "0"], params: { farads: 100e-9 } },
      R(470, "vbb", "b2"),
      R(47, "b1", "0"),
      { kind: "ujt", nets: ["e", "b2", "b1"] },
    ]);
    const r = tran(netlistOf(s), 0.01, 2e-6);
    const [e, b1] = [r.nodeVoltages.e, r.nodeVoltages.b1];
    const late = r.time.map((t, k) => (t > 2e-3 ? e[k] : NaN)).filter((v) => !Number.isNaN(v));
    const [vmax, vmin] = [Math.max(...late), Math.min(...late)];
    // Peak: the divider's point (12 V across 470 + 7000 + 47 Ω, η = 0.65) plus a diode drop.
    const vn = (12 * (0.65 * 7e3 + 47)) / (7e3 + 517);
    expect(vmax - vn).toBeGreaterThan(0.3);
    expect(vmax - vn).toBeLessThan(0.7);
    expect(vmin).toBeGreaterThan(1.5);
    expect(vmin).toBeLessThan(2.5);
    // Pulses on B1 at the RC charging time from the valley to the peak.
    const edges = r.time.filter((_, k) => k > 0 && b1[k - 1] < 1 && b1[k] >= 1);
    const period = (edges[edges.length - 1] - edges[1]) / (edges.length - 2);
    expect(period / (10e3 * 100e-9 * Math.log((12 - vmin) / (12 - vmax)))).toBeCloseTo(1, 1);
  });

  it("a tunnel diode has its peak, valley and forward points", () => {
    const i = (v: number) => {
      const sol = dc(netlistOf(circuit([V(v, "a"), { kind: "tunnel", nets: ["a", "0"] }])));
      return -Object.values(sol.branchCurrents)[0];
    };
    expect(i(0.065)).toBeCloseTo(1e-3, 5);
    expect(i(0.35)).toBeLessThan(0.1e-3);
    expect(i(0.5)).toBeGreaterThan(0.9e-3);
  });
});
