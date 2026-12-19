/**
 * The fitted models reproduce the datasheet figures they were fitted from:
 * RDS(on) at the rated gate drive, VBE at the reference current, and the DC
 * current gain (real wasm engine).
 */
import { describe, expect, it } from "vitest";
import { circuit, dc, netlistOf, R, V } from "./fixtures";
import { POPULAR_NMOS, POPULAR_NPN, POPULAR_PMOS, POPULAR_PNP } from "./popular";

/** RDS(on) figures and gate drives, as given to `mosFit`. */
const RDS: Record<string, [number, number]> = {
  IRFZ44N: [17.5e-3, 10],
  IRLZ44N: [25e-3, 5],
  IRF3710: [23e-3, 10],
  IRF1010E: [12e-3, 10],
  IRF520N: [0.2, 10],
  IRF630: [0.4, 10],
  IRFP250N: [75e-3, 10],
  IRF740: [0.55, 10],
  IRF840: [0.85, 10],
  IRFP460: [0.27, 10],
  AO3400: [33e-3, 4.5],
  IRF4905: [20e-3, 10],
  IRF5305: [60e-3, 10],
  AO3401: [60e-3, 4.5],
};

describe("popular MOSFETs", () => {
  for (const [kind, presets] of [
    ["nmos", POPULAR_NMOS],
    ["pmos", POPULAR_PMOS],
  ] as const) {
    for (const p of presets) {
      it(`${p.name}: RDS(on) at its rated gate drive`, () => {
        const [rds, vgs] = RDS[p.name];
        const s = kind === "nmos" ? 1 : -1;
        // 0.1 A through the drain from a 1 V supply.
        const sol = dc(
          netlistOf(
            circuit([
              V(s * 1, "vdd"),
              V(s * vgs, "g"),
              R(1 / 0.1, "vdd", "d"),
              { kind, nets: ["d", "g", "0"], model: p.name },
            ]),
          ),
        );
        const vds = Math.abs(sol.nodeVoltages.d);
        const id = (1 - vds) / 10;
        expect(vds / id / rds).toBeGreaterThan(0.85);
        expect(vds / id / rds).toBeLessThan(1.15);
      });
    }
  }
});

describe("popular BJTs", () => {
  for (const [kind, presets] of [
    ["npn", POPULAR_NPN],
    ["pnp", POPULAR_PNP],
  ] as const) {
    for (const p of presets) {
      it(`${p.name}: sensible VBE and gain in the active region`, () => {
        const s = kind === "npn" ? 1 : -1;
        // Base fed 10 µA·(gain scale) from a 10 V rail through 1 MΩ; collector at 10 V through 1 Ω.
        const sol = dc(
          netlistOf(
            circuit([
              V(s * 10, "vcc"),
              R(100e3, "vcc", "b"),
              R(1, "vcc", "c"),
              { kind, nets: ["c", "b", "0"], model: p.name },
            ]),
          ),
        );
        const vbe = Math.abs(sol.nodeVoltages.b);
        const ib = (10 - vbe) / 100e3;
        const ic = Math.abs(10 * s - sol.nodeVoltages.c) / 1;
        expect(vbe).toBeGreaterThan(0.45);
        expect(vbe).toBeLessThan(0.85);
        const hfe = p.params.BF as number;
        expect(ic / ib).toBeGreaterThan(0.5 * hfe);
        expect(ic / ib).toBeLessThan(1.3 * hfe);
      });
    }
  }
});
