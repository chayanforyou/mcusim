/**
 * Phase-4 parts end to end: schematic -> netlist -> wasm engine (circuits
 * from `fixtures.ts`).
 */
import { describe, expect, it } from "vitest";
import { partCurrents } from "@/editor/flow";
import { connectivity } from "@/editor/netlist";
import { apply } from "@/editor/ops";
import { parseSchematic } from "@/editor/storage";
import { decodeReply, type DcSolution, type ImportedLibrary } from "@/engine/protocol";
import { importSpice } from "@/engine/wasm/engine";
import { circuit, dc, netlistOf, R, tran, V, type Spec } from "./fixtures";
import { PRESETS, type ModelFamily } from "./models";

describe("model presets", () => {
  // A fixture per family: the part biased into a sensible operating point.
  const fixture: Record<ModelFamily, (model: string) => Spec[]> = {
    diode: (m) => [V(5, "a"), R(1e3, "a", "d"), { kind: "diode", nets: ["d", "0"], model: m }],
    zener: (m) => [V(15, "a"), R(1e3, "a", "k"), { kind: "zener", nets: ["0", "k"], model: m }],
    led: (m) => [V(5, "a"), R(220, "a", "d"), { kind: "led", nets: ["d", "0"], model: m }],
    npn: (m) => [
      V(5, "vcc"),
      R(1e3, "vcc", "c"),
      R(100e3, "vcc", "b"),
      { kind: "npn", nets: ["c", "b", "0"], model: m },
    ],
    pnp: (m) => [
      V(-5, "vee"),
      R(1e3, "vee", "c"),
      R(100e3, "vee", "b"),
      { kind: "pnp", nets: ["c", "b", "0"], model: m },
    ],
    nmos: (m) => [V(5, "vdd"), R(1e3, "vdd", "d"), { kind: "nmos", nets: ["d", "vdd", "0"], model: m }],
    pmos: (m) => [V(-5, "vss"), R(1e3, "vss", "d"), { kind: "pmos", nets: ["d", "vss", "0"], model: m }],
    njf: (m) => [V(10, "vdd"), R(1e3, "vdd", "d"), { kind: "njf", nets: ["d", "0", "0"], model: m }],
    pjf: (m) => [V(-10, "vss"), R(1e3, "vss", "d"), { kind: "pjf", nets: ["d", "0", "0"], model: m }],
    opamp: (m) => [
      V(15, "vp"),
      V(-15, "vn"),
      V(0.1, "in"),
      R(1e3, "in", "x"),
      R(10e3, "x", "out"),
      { kind: "opamp", nets: ["0", "x", "out", "vp", "vn"], model: m },
    ],
    comparator: (m) => [
      V(5, "vp"),
      V(1, "in"),
      R(10e3, "vp", "out"),
      { kind: "comparator", nets: ["in", "0", "out", "vp", "0"], model: m },
    ],
    // Input 4 V above the output: above every preset's dropout.
    regulator: (m) => [
      V(PRESETS.regulator.find((p) => p.name === m)!.params.VOUT + 4, "in"),
      R(100, "out", "0"),
      { kind: "regulator", nets: ["in", "out", "0"], model: m },
    ],
    timer555: (m) => [
      V(9, "vcc"),
      V(9, "trig"),
      R(10e3, "vcc", "thr"),
      R(10e3, "thr", "0"),
      R(1e3, "vcc", "dis"),
      R(1e3, "out", "0"),
      { kind: "timer555", nets: ["0", "trig", "out", "vcc", "cv", "thr", "dis", "vcc"], model: m },
    ],
    crystal: (m) => [V(1, "a"), R(1e3, "a", "x"), { kind: "crystal", nets: ["x", "0"], model: m }],
  };
  const expected: Partial<Record<ModelFamily, (s: DcSolution, model: string) => void>> = {
    diode: (s) => expect(s.nodeVoltages.d).toBeGreaterThan(0.1),
    zener: (s, m) => {
      const bv = PRESETS.zener.find((p) => p.name === m)!.params.BV;
      expect(s.nodeVoltages.k).toBeGreaterThan(bv * 0.9);
      expect(s.nodeVoltages.k).toBeLessThan(bv + 0.5);
    },
    npn: (s) => expect(s.nodeVoltages.c).toBeLessThan(4.9),
    pnp: (s) => expect(s.nodeVoltages.c).toBeGreaterThan(-4.9),
    // On: the drain is pulled well away from the supply (IC sizes conduct less).
    nmos: (s) => expect(s.nodeVoltages.d).toBeLessThan(4),
    pmos: (s) => expect(s.nodeVoltages.d).toBeGreaterThan(-4),
    njf: (s) => expect(s.nodeVoltages.d).toBeLessThan(9.99),
    pjf: (s) => expect(s.nodeVoltages.d).toBeGreaterThan(-9.99),
    opamp: (s) => expect(s.nodeVoltages.out).toBeCloseTo(-1, 2),
    comparator: (s) => expect(s.nodeVoltages.out).toBeGreaterThan(4.5),
    regulator: (s, m) => {
      const vout = PRESETS.regulator.find((p) => p.name === m)!.params.VOUT;
      expect(s.nodeVoltages.out).toBeCloseTo(vout, 1);
    },
    crystal: (s) => expect(s.nodeVoltages.x).toBeCloseTo(1, 6),
  };

  for (const [family, presets] of Object.entries(PRESETS) as [ModelFamily, typeof PRESETS.diode][]) {
    for (const preset of presets) {
      it(`${family} ${preset.name} solves`, () => {
        const sol = dc(netlistOf(circuit(fixture[family](preset.name))));
        expected[family]?.(sol, preset.name);
      });
    }
  }
});

describe("parts", () => {
  it("LED: forward voltage at about 14 mA, glow current into the anode", () => {
    const s = circuit([
      V(5, "a"),
      R(220, "a", "d"),
      { kind: "led", id: "LED1", nets: ["d", "0"], model: "Red" },
    ]);
    const vf = dc(netlistOf(s)).nodeVoltages.d;
    expect(vf).toBeGreaterThan(1.8);
    expect(vf).toBeLessThan(1.95);
  });

  it("model overrides change the simulated part", () => {
    const s = circuit([V(5, "a"), R(1e3, "a", "d"), { kind: "diode", nets: ["d", "0"], model: "1N4148" }]);
    const base = dc(netlistOf(s)).nodeVoltages.d;
    const d = s.parts.find((p) => p.kind === "diode")!;
    const changed = apply(s, { type: "setParam", id: d.id, key: "N", value: 2.5 });
    expect(dc(netlistOf(changed)).nodeVoltages.d).toBeGreaterThan(base + 0.2);
    const reset = apply(changed, { type: "clearParam", id: d.id, key: "N" });
    expect(dc(netlistOf(reset)).nodeVoltages.d).toBeCloseTo(base, 9);
  });

  it("op-amp inverting amplifier: gain -10", () => {
    const s = circuit([
      V(15, "vp"),
      V(-15, "vn"),
      V(0.5, "in"),
      R(10e3, "in", "x"),
      R(100e3, "x", "out"),
      { kind: "opamp", nets: ["0", "x", "out", "vp", "vn"], model: "TL072" },
    ]);
    expect(dc(netlistOf(s)).nodeVoltages.out).toBeCloseTo(-5, 2);
  });

  it("transformer: 1:2 steps a 50 Hz sine up to twice the amplitude", () => {
    const s = circuit([
      { kind: "sineVoltage", nets: ["p", "0"], params: { amplitude: 10, freq: 50 } },
      {
        kind: "transformer",
        id: "T1",
        nets: ["p", "0", "s", "0"],
        params: { lp: 10, ratio: 2, k: 0.9999, rw: 0.1, rs: 0.4 },
      },
      R(10e3, "s", "0"),
    ]);
    const r = tran(netlistOf(s), 60e-3, 50e-6);
    const late = r.nodeVoltages.s.filter((_, i) => r.time[i] > 20e-3);
    expect(Math.max(...late)).toBeCloseTo(20, 0);
    // Terminal currents map onto the four pins.
    const cur = partCurrents(s, { "T1.P": [1, -1], "T1.S": [2, -2] });
    expect(cur.T1).toEqual([1, -1, 2, -2]);
  });

  it("transformer: default windings limit a reservoir capacitor's charging peaks", () => {
    // 230 V mains, 20:1, bridge, 1000 µF, 100 Ω (the regulated-supply example).
    const s = circuit([
      { kind: "sineVoltage", nets: ["ac", "0"], params: { amplitude: 325, freq: 50 } },
      { kind: "transformer", id: "T1", nets: ["ac", "0", "s1", "s2"], params: { lp: 10, ratio: 0.05 } },
      { kind: "diode", nets: ["s1", "raw"], model: "1N4007" },
      { kind: "diode", nets: ["0", "s1"], model: "1N4007" },
      { kind: "diode", nets: ["s2", "raw"], model: "1N4007" },
      { kind: "diode", nets: ["0", "s2"], model: "1N4007" },
      { kind: "capacitor", nets: ["raw", "0"], params: { farads: 1000e-6 } },
      R(100, "raw", "0"),
    ]);
    const netlist = netlistOf(s);
    const ohms = (id: string) => netlist.elements.find((e) => e.id === id && e.kind === "resistor");
    // Q = 50 at 50 Hz: 62.8 Ω for the 10 H primary, 0.157 Ω for the 25 mH secondary
    // (it was 0.1 Ω and 0.25 mΩ).
    expect(ohms("T1.RP")).toMatchObject({ ohms: expect.closeTo(62.83, 2) });
    expect(ohms("T1.RS")).toMatchObject({ ohms: expect.closeTo(0.1571, 4) });
    const r = tran(netlist, 0.1, 20e-6);
    const i = r.branchCurrents["T1.S"].map(Math.abs);
    // Power-up and steady charging peaks (were 7.3 A and 1.79 A).
    expect(Math.max(...i)).toBeLessThan(5);
    expect(Math.max(...i.filter((_, k) => r.time[k] > 0.06))).toBeLessThan(1.5);
  });

  it("555 astable: f = 1.44 / ((Ra + 2 Rb) C)", () => {
    const s = circuit([
      V(9, "vcc"),
      R(1e3, "vcc", "dis"),
      R(10e3, "dis", "thr"),
      { kind: "capacitor", nets: ["thr", "0"], params: { farads: 10e-9 } },
      { kind: "capacitor", nets: ["cv", "0"], params: { farads: 10e-9 } },
      { kind: "timer555", nets: ["0", "thr", "out", "vcc", "cv", "thr", "dis", "vcc"] },
      R(10e3, "out", "0"),
    ]);
    const r = tran(netlistOf(s), 1e-3, 1e-6);
    const out = r.nodeVoltages.out;
    const rises = r.time.filter((t, i) => i > 0 && out[i - 1] < 4.5 && out[i] >= 4.5 && t > 0.2e-3);
    const period = (rises[rises.length - 1] - rises[0]) / (rises.length - 1);
    expect(1 / period).toBeGreaterThan(0.95 * (1.44 / (21e3 * 10e-9)));
    expect(1 / period).toBeLessThan(1.05 * (1.44 / (21e3 * 10e-9)));
  });

  it("behavioral source follows its expression of a net voltage", () => {
    const s = circuit([
      V(1.5, "in"),
      R(1e3, "in", "0"),
      { kind: "bVoltage", nets: ["out", "0"], text: "2*V(in) + 1" },
      R(1e3, "out", "0"),
      { kind: "vcvs", nets: ["y", "0", "in", "0"], params: { gain: -3 } },
      R(1e3, "y", "0"),
    ]);
    const v = dc(netlistOf(s)).nodeVoltages;
    expect(v.out).toBeCloseTo(4, 9);
    expect(v.y).toBeCloseTo(-4.5, 9);
  });

  it("MOSFET pin currents fold the body into the source", () => {
    const s = circuit([{ kind: "nmos", id: "M1", nets: ["d", "g", "0"] }]);
    expect(partCurrents(s, { M1: [1e-3, 0, -0.9e-3, -0.1e-3] }).M1).toEqual([1e-3, 0, -1e-3]);
  });

  it("a part with an unknown model is reported and left out", () => {
    const s = circuit([
      V(5, "a"),
      R(1e3, "a", "c"),
      { kind: "npn", id: "Q1", nets: ["c", "a", "0"], model: "NOPE" },
    ]);
    const c = connectivity(s);
    expect(c.warnings.join()).toMatch(/Q1: model "NOPE" not found/);
    expect(c.netlist.elements.some((e) => e.id === "Q1")).toBe(false);
  });
});

describe("SPICE library", () => {
  const SPICE = `
.model MYD D(IS=1n N=2 Vpk=75)
.subckt half in out
R1 in out 10k
R2 out 0 10k
.ends
`;
  const lib = (): ImportedLibrary => {
    const r = decodeReply<ImportedLibrary>(importSpice(SPICE));
    if (!("ok" in r)) throw new Error(r.error);
    return r.ok;
  };

  it("imported models and subcircuits simulate", () => {
    const l = lib();
    expect(l.warnings.join()).toMatch(/VPK/);
    const s = circuit(
      [
        V(8, "a"),
        { kind: "subckt", id: "X1", nets: ["a", "h"], model: "half", ports: ["in", "out"] },
        R(1e3, "h", "d"),
        { kind: "diode", nets: ["d", "0"], model: "myd" },
      ],
      SPICE,
    );
    const v = dc(netlistOf(s, l)).nodeVoltages;
    // 4 V behind 5 kΩ (the divider), into 1 kΩ and the diode.
    const i = (v.h - v.d) / 1e3;
    expect(v.h).toBeCloseTo(4 - 5e3 * i, 6);
    expect(v.d).toBeGreaterThan(0.5);
  });

  it("without the library the parts are reported, not simulated", () => {
    const s = circuit([
      V(8, "a"),
      { kind: "subckt", id: "X1", nets: ["a", "0"], model: "half", ports: ["in", "out"] },
    ]);
    expect(connectivity(s).warnings.join()).toMatch(/X1: subcircuit "half" is not in the SPICE library/);
  });

  it("model, ports and library text survive save and load", () => {
    const s = circuit(
      [{ kind: "subckt", id: "X1", nets: ["a", "0"], model: "half", ports: ["in", "out"] }],
      SPICE,
    );
    const back = parseSchematic(JSON.stringify(s));
    expect(back.spice).toBe(SPICE);
    expect(back.parts[0]).toMatchObject({ model: "half", ports: ["in", "out"] });
  });

  it("old diode files keep their IS / N behaviour", () => {
    const s = circuit([{ kind: "diode", nets: ["a", "0"], params: { is: 1e-14, n: 1 } }]);
    const back = parseSchematic(JSON.stringify(s)); // no `model` field, like files before presets
    expect(back.parts[0].model).toBe("Ideal-ish");
  });
});
