/**
 * Pin currents (current flow on the canvas): every part built from several
 * engine elements maps their terminal currents onto its pins, and a part's
 * pin currents obey KCL (sum to zero, or to a documented ground return).
 */
import { describe, expect, it } from "vitest";
import { circuit, partCurrentsAt, R, V, type Spec } from "./fixtures";
import { defaultParams, PARTS, pinOffsets, type PartKind } from "./registry";

/**
 * Parts whose pin currents are meaningless: they put no element in the
 * netlist (the scope and logic analyser parts only name nets to record).
 */
const NO_ELEMENTS = new Set<PartKind>(["scope", "logicAnalyzer"]);

/** Element fields that name a net but carry no current (controlling inputs). */
const SENSING = new Set(["id", "kind", "cpos", "cneg", "expr"]);

describe("pin currents", () => {
  it("every multi-element part maps its elements onto its pins", () => {
    const missing = (Object.keys(PARTS) as PartKind[]).filter((kind) => {
      const def = PARTS[kind];
      if (def.pinCurrents || def.netLabel || def.ground) return false;
      const p = {
        id: "X1",
        kind,
        at: [0, 0] as [number, number],
        rot: 0 as const,
        params: defaultParams(kind),
      };
      const nets = pinOffsets(p).map((_, k) => `n${k}`);
      const els = def.toElements(p, nets, { model: {}, lib: null, open: [] });
      if (NO_ELEMENTS.has(kind)) return els.length > 0;
      // Without `pinCurrents` only the element with the part's id is read, so no other may touch a pin.
      const onPin = (v: unknown) =>
        nets.includes(v as string) || (Array.isArray(v) && v.some((x) => nets.includes(x)));
      const others = els.filter(
        (e) => e.id !== p.id && Object.entries(e).some(([k, v]) => !SENSING.has(k) && onPin(v)),
      );
      return !els.some((e) => e.id === p.id) || others.length > 0;
    });
    expect(missing).toEqual([]);
  });

  const sum = (i: number[]) => i.reduce((a, b) => a + b, 0);
  const run = (specs: Spec[], until = 1e-3) => partCurrentsAt(circuit(specs), until).U1;

  it("op-amp follower: in − and out share a net, the output carries the load current once", () => {
    const i = run([
      V(1, "vp"),
      V(15, "vcc"),
      V(-15, "vee"),
      { kind: "opamp", id: "U1", nets: ["vp", "out", "out", "vcc", "vee"] },
      R(1e3, "out", "0"),
    ]);
    expect(i[2]).toBeCloseTo(-1e-3, 6);
    expect(i[1]).toBe(0);
    expect(Math.abs(i[0])).toBeLessThan(1e-9);
    expect(sum(i)).toBeCloseTo(0, 9);
  });

  it("IGBT: collector current comes out of the emitter", () => {
    const i = run([
      V(15, "vcc"),
      R(10, "vcc", "c"),
      V(15, "g"),
      { kind: "igbt", id: "U1", nets: ["c", "g", "0"] },
    ]);
    expect(i[0]).toBeGreaterThan(1);
    expect(Math.abs(i[1])).toBeLessThan(1e-6);
    expect(sum(i)).toBeCloseTo(0, 9);
  });

  it("TLP250: the output sources through VCC, the LED current enters A and leaves K", () => {
    const i = run([
      V(5, "va"),
      R(330, "va", "a"),
      V(15, "vcc"),
      R(100, "vo", "0"),
      { kind: "tlp250", id: "U1", nets: ["a", "0", "vcc", "vo", "0"] },
    ]);
    const [led, out] = [i[0], -i[3]];
    expect(led).toBeGreaterThan(5e-3);
    expect(i[1]).toBeCloseTo(-led, 9);
    expect(out).toBeGreaterThan(0.13);
    // VCC: the load current plus about 11 mA quiescent.
    expect(i[2]).toBeCloseTo(out + 15 / 1.4e3, 3);
    expect(sum(i)).toBeCloseTo(0, 9);
  });

  // The engine's op-amp macro-model sources its output current from V+ and
  // sinks it into V− (`devices/opamp.rs`), so op-amp parts obey KCL.
  it("instrumentation amplifier: RG current through the RG pins, output current through the supply pins", () => {
    const i = run([
      V(15, "vp"),
      V(-15, "vn"),
      V(0.1, "ip"),
      // 0 V sources rather than ground: a device terminal on ground takes the device's balance.
      V(0, "im"),
      V(0, "rf"),
      R(1e3, "g1", "g2"),
      R(1e3, "out", "0"),
      { kind: "inAmp", id: "U1", nets: ["im", "ip", "g1", "g2", "out", "rf", "vp", "vn"] },
    ]);
    // G = 1 + 2·rf / RG ≈ 101 (AD620-like 24.7 kΩ: 50.4), so the output is volts into 1 kΩ.
    expect(-i[4]).toBeGreaterThan(1e-3);
    // 0.1 V across RG (1 kΩ): out of the +IN side's RG pin, back in at the other.
    expect(-i[2]).toBeCloseTo(0.1 / 1e3, 6);
    expect(i[3]).toBeCloseTo(-i[2], 9);
    // The load current (out of OUT) comes in at +VS, on top of the quiescent current.
    expect(i[6]).toBeGreaterThan(-i[4]);
    expect(sum(i)).toBeCloseTo(0, 9);
  });

  it("op-amp and comparator: the output sources from V+ and sinks into V−", () => {
    for (const kind of ["opamp", "comparator"] as const)
      for (const vin of [1, -1]) {
        // in+ in− out V+ V−: open loop into 1 kΩ (in− on its own net: two terminals
        // on one net would each report that net's whole current).
        const i = run([
          V(15, "vp"),
          V(-15, "vn"),
          V(vin, "in"),
          V(0, "z"),
          R(1e3, "out", "0"),
          {
            kind,
            id: "U1",
            nets: ["in", "z", "out", "vp", "vn"],
            ...(kind === "comparator" && { model: "Push-pull" }),
          },
        ]);
        const load = -i[2];
        expect(Math.sign(load)).toBe(vin);
        // Sourcing: V+ carries the load; sinking: V− does (on top of the quiescent current).
        if (vin > 0) expect(i[3]).toBeGreaterThan(load);
        else expect(-i[4]).toBeGreaterThan(-load);
        expect(sum(i)).toBeCloseTo(0, 9);
      }
  });

  it("sample and hold: the hold capacitor charges from V+", () => {
    const s = circuit([
      V(15, "vp"),
      V(-15, "vn"),
      { kind: "sineVoltage", nets: ["in", "0"], params: { amplitude: 5, freq: 1e3 } },
      V(5, "lg"),
      { kind: "capacitor", nets: ["ch", "0"], params: { farads: 1e-6 } },
      R(10e3, "out", "0"),
      { kind: "sampleHold", id: "U1", nets: ["in", "out", "ch", "lg", "0", "vp", "vn"] },
    ]);
    // 580 Ω · 1 µF lags the rising input: at 0.1 ms the capacitor is charging.
    const i = partCurrentsAt(s, 0.1e-3, 1e-6).U1;
    expect(i[2]).toBeLessThan(-1e-3);
    expect(i[5]).toBeGreaterThan(-i[2]);
    // The buffer's output current (into the 10 kΩ load) comes from the rails.
    expect(sum(i)).toBeCloseTo(0, 9);
  });

  const driverRun = (kind: "ir2104" | "ir2110", nets: string[]) =>
    run([V(15, "vcc"), V(5, "vin"), R(1e3, "ho", "0"), R(1e3, "lo", "0"), { kind, id: "U1", nets }], 20e-6);

  it("IR2104: HO sources through VB", () => {
    // VCC, IN, SD, COM, LO, VS, HO, VB (VS grounded, VB on VCC).
    const i = driverRun("ir2104", ["vcc", "vin", "vin", "0", "lo", "0", "ho", "vcc"]);
    expect(-i[6]).toBeGreaterThan(10e-3);
    expect(i[7]).toBeCloseTo(-i[6] + 15 / (15 / 50e-6), 4);
    expect(sum(i)).toBeCloseTo(0, 9);
  });

  it("IR2110: HO sources through VB, LO through VCC", () => {
    // LO, COM, VCC, VS, VB, HO, VDD, HIN, SD, LIN, VSS.
    const i = driverRun("ir2110", ["lo", "0", "vcc", "0", "vcc", "ho", "vin", "vin", "0", "vin", "0"]);
    expect(-i[5]).toBeGreaterThan(10e-3);
    expect(-i[0]).toBeGreaterThan(10e-3);
    expect(i[4]).toBeCloseTo(-i[5] + 15 / (15 / 125e-6), 4);
    expect(sum(i)).toBeCloseTo(0, 9);
  });

  it("virtual terminal: each line returns through circuit ground", () => {
    const i = run([
      V(5, "rx"),
      V(5, "cts"),
      R(1e3, "tx", "0"),
      R(1e3, "rts", "0"),
      { kind: "terminal", id: "U1", nets: ["rx", "tx", "rts", "cts"] },
    ]);
    expect(i[0]).toBeCloseTo(5 / 10e6, 12);
    expect(i[3]).toBeCloseTo(5 / 10e6, 12);
    // TX idles high (5 V behind 100 Ω): current flows out into the load.
    expect(i[1]).toBeCloseTo(-5 / 1100, 6);
    expect(i[2]).toBeCloseTo(0, 9);
  });

  it("UJT: the interbase current enters B2 and leaves B1", () => {
    const i = run([V(12, "b2"), V(0.5, "e"), { kind: "ujt", id: "U1", nets: ["e", "b2", "0"] }]);
    expect(i[1]).toBeCloseTo(12 / 7e3, 6);
    expect(sum(i)).toBeCloseTo(0, 9);
  });
});
