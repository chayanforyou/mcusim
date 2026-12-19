/** Solar panel and gate drivers in the real wasm engine. */
import { describe, expect, it } from "vitest";
import { circuit, dc, netlistOf, R, tran, V } from "./fixtures";

describe("power parts", () => {
  it("a 6 V 2 W panel gives its Voc and Isc, scaled by the sunlight", () => {
    const at = (sun: number, load: number) => {
      const s = circuit([
        { kind: "solar", model: "panel-6v-2w", nets: ["p", "0"], params: { sun } },
        R(load, "p", "0"),
      ]);
      return dc(netlistOf(s)).nodeVoltages.p;
    };
    expect(at(1000, 1e9)).toBeCloseTo(7.2, 1);
    expect(at(1000, 0.01) / 0.01).toBeCloseTo(0.38, 2);
    expect(at(500, 0.01) / 0.01).toBeCloseTo(0.19, 2);
    // Darker: lower open-circuit voltage, logarithmically.
    expect(at(100, 1e9)).toBeLessThan(6.6);
    expect(at(0, 1e9)).toBeCloseTo(0, 3);
  });

  it("an IR2104 switches a bootstrapped half bridge with dead time", () => {
    // 48 V bus, 12 V VCC, 20 kHz 50 % input; 10 Ω load from the midpoint to ground.
    const s = circuit([
      V(48, "bus"),
      V(12, "vcc"),
      {
        kind: "pulseVoltage",
        nets: ["in", "0"],
        params: { v1: 0, v2: 5, period: 50e-6, width: 25e-6, rise: 10e-9, fall: 10e-9, delay: 10e-6 },
      },
      V(5, "sd"),
      { kind: "diode", nets: ["vcc", "vb"], model: "1N4148" },
      { kind: "capacitor", nets: ["vb", "mid"], params: { farads: 1e-6 } },
      { kind: "ir2104", id: "DRV", nets: ["vcc", "in", "sd", "0", "lo", "mid", "ho", "vb"] },
      { kind: "nmos", model: "IRF3205", nets: ["bus", "ho", "mid"] },
      { kind: "nmos", model: "IRF3205", nets: ["mid", "lo", "0"] },
      R(10, "mid", "0"),
    ]);
    const r = tran(netlistOf(s), 0.5e-3, 50e-9);
    const t = r.time;
    const v = (n: string, x: number) => r.nodeVoltages[n][t.findIndex((u) => u >= x)];
    // High half of the last cycle: the midpoint at the bus, HO a bootstrap above it.
    expect(v("mid", 0.47e-3)).toBeGreaterThan(46);
    expect(v("ho", 0.47e-3) - v("mid", 0.47e-3)).toBeGreaterThan(9);
    expect(v("lo", 0.47e-3)).toBeLessThan(0.1);
    // Low half: LO on, midpoint at ground.
    expect(v("lo", 0.49e-3)).toBeGreaterThan(11);
    expect(v("mid", 0.49e-3)).toBeLessThan(1);
    // Dead time after the input falls at 485 µs: the driver's own outputs
    // (before the gate resistance) are both off for about 0.5 µs.
    const [dho, dlo, mid] = [r.nodeVoltages["DRV:ho"], r.nodeVoltages["DRV:lo"], r.nodeVoltages.mid];
    const both = t.filter((u, k) => u > 485e-6 && u < 488e-6 && dlo[k] < 1 && dho[k] - mid[k] < 1);
    expect(both.length).toBeGreaterThan(0);
    expect(both[both.length - 1] - both[0]).toBeGreaterThan(0.3e-6);
    expect(both[both.length - 1] - both[0]).toBeLessThan(0.8e-6);
  });

  it("an IR2110 drives each side from its own input and SD turns both off", () => {
    const s = circuit([
      V(12, "vcc"),
      V(5, "vdd"),
      V(5, "hin"),
      V(0, "lin"),
      { kind: "pwlVoltage", nets: ["sd", "0"], params: {}, text: "0 0, 1m 0, 1.001m 5" },
      V(24, "vb", "vs"),
      V(30, "vs"),
      { kind: "ir2110", nets: ["lo", "0", "vcc", "vs", "vb", "ho", "vdd", "hin", "sd", "lin", "0"] },
      { kind: "capacitor", nets: ["ho", "vs"], params: { farads: 1e-9 } },
      { kind: "capacitor", nets: ["lo", "0"], params: { farads: 1e-9 } },
    ]);
    const r = tran(netlistOf(s), 2e-3, 1e-6);
    const t = r.time;
    const v = (n: string, x: number) => r.nodeVoltages[n][t.findIndex((u) => u >= x)];
    expect(v("ho", 0.5e-3)).toBeCloseTo(54, 1);
    expect(v("lo", 0.5e-3)).toBeCloseTo(0, 2);
    expect(v("ho", 1.5e-3)).toBeCloseTo(30, 1);
  });
});
