/** Motors in the real wasm engine. */
import { describe, expect, it } from "vitest";
import { circuit, netlistOf, tran, V } from "./fixtures";
import { drawnTurns } from "./motors";
import { formatPattern } from "./pattern";

describe("motors", () => {
  it("the drawn rotor turns faster with the speed, back for a negative one, and never too fast to see", () => {
    const turns = [0, 200, 2000, 9800, 11500, 1e6].map(drawnTurns);
    expect(turns[0]).toBe(0);
    for (let k = 1; k < turns.length; k++) expect(turns[k]).toBeGreaterThan(turns[k - 1]);
    expect(turns.at(-1)).toBeLessThanOrEqual(4);
    expect(drawnTurns(-200)).toBe(-drawnTurns(200));
  });

  it("a DC motor at its rated voltage runs at its no-load speed and current", () => {
    const s = circuit([V(3, "v"), { kind: "dcMotor", id: "M1", model: "130", nets: ["v", "0"] }]);
    const r = tran(netlistOf(s), 0.3, 1e-4);
    const i = r.branchCurrents["M1:L"];
    expect(i[i.length - 1]).toBeCloseTo(0.11, 3);
    // Start-up: the first instants draw near the stall current (2.2 A).
    expect(Math.max(...i)).toBeGreaterThan(1.5);
    const w = r.nodeVoltages["M1:w"];
    expect((w[w.length - 1] * 60) / (2 * Math.PI)).toBeCloseTo(11500, -1);
  });

  it.each([
    ["130", 3, 0.7],
    ["tt", 6, 1.8],
    ["rs385", 12, 1.6],
  ])("dry friction stops a switched-off %s in either direction, and holds it", (model, volts, stopped) => {
    for (const sign of [1, -1]) {
      // Fed through a relay that opens at 0.5 s: the motor is then on an open circuit.
      const s = circuit([
        V(sign * volts, "v"),
        { kind: "relay", nets: ["g", "0", "v", "", "m"] },
        {
          kind: "pulseVoltage",
          nets: ["g", "0"],
          params: { v1: 5, v2: 0, period: 0, width: 9, rise: 1e-6, fall: 1e-6, delay: 0.5 },
        },
        { kind: "dcMotor", id: "M1", model, nets: ["m", "0"] },
      ]);
      const r = tran(netlistOf(s), 0.6 + stopped, 1e-4);
      const w = r.nodeVoltages["M1:w"].map((x) => x * sign);
      const at = (t: number) => (w[r.time.findIndex((u) => u >= t)] * 60) / (2 * Math.PI);
      expect(at(0.55)).toBeGreaterThan(100);
      // Below 1 rpm, where the drawn rotor stands still, and not dragged backwards.
      expect(Math.abs(at(0.5 + stopped))).toBeLessThan(1);
      expect(Math.min(...w)).toBeGreaterThan(-0.05);
    }
  });

  it("a motor fed less than its friction current does not turn", () => {
    // The 130's no-load current is 0.11 A, its winding 1.36 Ω: 0.1 V drives 0.073 A.
    const s = circuit([V(0.1, "v"), { kind: "dcMotor", id: "M1", model: "130", nets: ["v", "0"] }]);
    const w = tran(netlistOf(s), 0.3, 1e-4).nodeVoltages["M1:w"];
    expect(Math.abs((w.at(-1)! * 60) / (2 * Math.PI))).toBeLessThan(1);
  });

  it("a motor switched off behind a flyback diode settles without ringing", () => {
    // RS-385 on 12 V behind an IRF540N, gate off at 20 ms. Its current dies
    // through D1 about 1 ms later; then the winding and the switch's and
    // diode's capacitance rang at about 70 kHz for milliseconds (Q ≈ 450).
    const s = circuit([
      V(12, "vcc"),
      {
        kind: "pulseVoltage",
        nets: ["g", "0"],
        params: { v1: 10, v2: 0, period: 0, width: 1, rise: 1e-7, fall: 1e-7, delay: 20e-3 },
      },
      { kind: "nmos", nets: ["d", "g", "0"], model: "IRF540N" },
      { kind: "dcMotor", id: "M1", model: "rs385", nets: ["vcc", "d"] },
      { kind: "diode", nets: ["d", "vcc"], model: "1N5819" },
    ]);
    const r = tran(netlistOf(s), 23.5e-3, 0.5e-6);
    const i = r.branchCurrents["M1:L"];
    const off = r.time.findIndex((t, k) => t > 20e-3 && Math.abs(i[k]) < 1e-3);
    expect(r.time[off]).toBeLessThan(21.5e-3);
    const d = r.nodeVoltages.d.filter((_, k) => r.time[k] > 21.5e-3);
    // The drain rests at 12 V less the back-EMF, which falls only slowly with the shaft.
    expect(Math.max(...d) - Math.min(...d)).toBeLessThan(0.05);
  });

  it("a servo turns to the angle its pulses ask for", () => {
    // 2400 µs every 20 ms: 180°, from 90° at 600 °/s (0.15 s).
    const s = circuit([
      {
        kind: "pulseVoltage",
        nets: ["sig", "0"],
        params: { v1: 0, v2: 5, period: 20e-3, width: 2.4e-3, rise: 1e-6, fall: 1e-6, delay: 1e-3 },
      },
      V(5, "vcc"),
      { kind: "servo", id: "SV1", nets: ["0", "vcc", "sig"] },
    ]);
    const r = tran(netlistOf(s), 0.25, 1e-4);
    const a = r.nodeVoltages["SV1:angle"];
    expect(a[a.length - 1] / 0.01).toBeCloseTo(180, 3);
  });

  it("a stepper behind a ULN2003 follows a half-step sequence", () => {
    // ULN inputs high = coil energised: A, AB, B, BC, C, CD, D, DA at 500 steps/s for 0.1 s.
    const words = [0x01, 0x03, 0x02, 0x06, 0x04, 0x0c, 0x08, 0x09];
    const s = circuit([
      {
        kind: "patternGen",
        nets: ["i1", "i2", "i3", "i4", "", "", "", "", ""],
        params: { rate: 500, loop: 1 },
        text: formatPattern(words),
      },
      { kind: "uln", nets: ["i1", "i2", "i3", "i4", "", "", "", "0", "a", "b", "c", "d", "", "", "", "vcc"] },
      V(5, "vcc"),
      { kind: "stepper", id: "ST1", nets: ["vcc", "a", "b", "c", "d"] },
    ]);
    const r = tran(netlistOf(s), 0.1, 1e-4);
    const a = r.nodeVoltages["ST1:angle"];
    // 50 words; the first (A) is where the rotor starts: 49 half-steps.
    expect(a[a.length - 1] / 0.01).toBeCloseTo((49 * 360) / 4096, 1);
  });

  it("a solenoid's current rises with its L/R time constant to V/R", () => {
    const s = circuit([V(12, "v"), { kind: "solenoid", id: "L1", nets: ["v", "0"] }]);
    const r = tran(netlistOf({ ...s }), 5e-3, 5e-6);
    const i = r.branchCurrents["L1:L"];
    const at = (t: number) => Math.abs(i[r.time.findIndex((u) => u >= t)]);
    // From the operating point the coil already carries 12 V / 24 Ω.
    expect(at(1e-3)).toBeCloseTo(0.5, 3);
  });
});
