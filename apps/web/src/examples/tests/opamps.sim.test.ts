import { expect } from "vitest";
import type { TranResult } from "@/engine/protocol";
import { runTransient } from "@/engine/wasm/engine";
import { netlistOf } from "@/parts/fixtures";
import type { Schematic } from "@/editor/model";
import { after, amplitude, Bench, edit, example, mean, net, run, simulates, solve, trace } from "./sim";

/** Transient run that powers on from rest, as an example with `start: "zero"` opens. */
function fromZero(s: Schematic, tstop: number, tstep: number): TranResult {
  const reply = JSON.parse(
    runTransient(JSON.stringify(netlistOf(s)), JSON.stringify({ tstop, tstep, start: "zero" })),
  );
  if (!reply.ok) throw new Error(reply.error);
  return reply.ok;
}

/** Voltage at the + pin of voltmeter `id` (its − pin is grounded). */
const meter = (s: Schematic, id: string) => solve(s).nodeVoltages[net(s, id, 1)];

/** Output peak over input peak of a sine through `s` at `freq` (the op amp's output). */
function gainAt(s: Schematic, freq: number): number {
  const t = edit(s, { FG1: { freq } });
  // Measure after the filter's own ringing (time constant Q / (π f0) ≈ 0.2 ms) has died away.
  const t0 = Math.max(6 / freq, 4e-3);
  const r = run(t, t0 + 4 / freq, 1 / freq / 200);
  return amplitude(after(r, net(t, "U1", "out"), t0)) / amplitude(after(r, "in", t0));
}

simulates("Op amps", {
  "opamp-inverting": () => {
    const r = run(example("opamp-inverting"), 4e-3, 2e-6);
    const [vin, vout] = [after(r, "in", 2e-3), after(r, "out", 2e-3)];
    expect(amplitude(vout)).toBeCloseTo(5, 1);
    const k = vin.indexOf(Math.max(...vin));
    expect(vout[k]).toBeCloseTo(-5, 0);
  },

  "schmitt-trigger": () => {
    const r = run(example("schmitt-trigger"), 3e-3, 1e-6);
    const [t, vin, vout] = [r.time, r.nodeVoltages.in, r.nodeVoltages.out];
    const switches = (up: boolean) =>
      t.flatMap((u, k) =>
        u > 0.5e-3 &&
        k > 0 &&
        (up ? vout[k - 1] < 2.5 && vout[k] >= 2.5 : vout[k - 1] >= 2.5 && vout[k] < 2.5)
          ? [vin[k]]
          : [],
      );
    // Thresholds from the divider with 100 kΩ (plus the 1 kΩ pull-up) to the output.
    const high = (5 / 10e3 + 5 / 101e3) / (2 / 10e3 + 1 / 101e3);
    const low = 5 / 10e3 / (2 / 10e3 + 1 / 100e3);
    expect(switches(false).length).toBeGreaterThan(1);
    for (const v of switches(false)) expect(v).toBeCloseTo(high, 1);
    for (const v of switches(true)) expect(v).toBeCloseTo(low, 1);
  },

  "opamp-non-inverting": () => {
    const s = example("opamp-non-inverting");
    const r = run(s, 4e-3, 2e-6);
    const [vin, vout] = [after(r, "in", 2e-3), after(r, net(s, "U1", "out"), 2e-3)];
    // Gain 1 + 47k / 10k on a 0.5 V peak, in phase.
    expect(amplitude(vout)).toBeCloseTo(0.5 * 5.7, 2);
    expect(vout[vin.indexOf(Math.max(...vin))]).toBeCloseTo(2.85, 1);
  },

  "voltage-follower": () => {
    const s = example("voltage-follower");
    // Loaded divider: 100k over (100k ‖ 1k ‖ the meter's 10M).
    const low = 1 / (1 / 100e3 + 1 / 1e3 + 1 / 10e6);
    expect(meter(s, "VM1")).toBeCloseTo((12 * low) / (100e3 + low), 3);
    expect(meter(s, "VM2")).toBeCloseTo(6, 2);
  },

  "summing-amplifier": () => {
    const s = example("summing-amplifier");
    const out = after(run(s, 6e-3, 2e-6), net(s, "U1", "out"), 2e-3);
    // −10k · (2 V / 10k + 1 V sin / 20k): −2 V with a 0.5 V swing.
    expect(mean(out)).toBeCloseTo(-2, 2);
    expect(amplitude(out)).toBeCloseTo(0.5, 2);
  },

  "difference-amplifier": () => {
    const s = example("difference-amplifier");
    expect(meter(s, "VM1")).toBeCloseTo(10 * (2.2 - 2), 2);
    // Common mode: both inputs 1 V higher, same output.
    expect(meter(edit(s, { V1: { volts: 3 }, V2: { volts: 3.2 } }), "VM1")).toBeCloseTo(2, 2);
  },

  "opamp-integrator": () => {
    const s = example("opamp-integrator");
    const out = net(s, "U1", "out");
    const r = fromZero(s, 22e-3, 5e-6);
    // 1 V / (10k · 100 nF) = 1 V/ms down while the input is high (20 to 21 ms)
    // and up while it is low: 1 V per half period. Within 1 %, the room the 1 MΩ
    // bleed's slow pull to centre (−0.4 V / 0.1 s, so 4 mV per ms here) needs.
    const v = r.time.flatMap((t, k) => (t >= 20e-3 && t <= 21e-3 ? [trace(r, out)[k]] : []));
    expect(v[0] - v[v.length - 1]).toBeGreaterThan(0.99);
    expect(v[0] - v[v.length - 1]).toBeLessThan(1.01);
    const w = after(r, out, 21e-3);
    expect(Math.max(...w) - Math.min(...w)).toBeGreaterThan(0.99);
    expect(Math.max(...w) - Math.min(...w)).toBeLessThan(1.01);
  },

  "sallen-key-lowpass": () => {
    const s = example("sallen-key-lowpass");
    // Unity-gain Sallen-Key: w0 = 1 / (R sqrt(C1 C2)), Q = sqrt(C1 / C2) / 2.
    const f0 = 1 / (2 * Math.PI * 10e3 * Math.sqrt(22e-9 * 10e-9));
    const q = Math.sqrt(22 / 10) / 2;
    const h = (f: number) => 1 / Math.hypot(1 - (f / f0) ** 2, f / f0 / q);
    for (const f of [100, 1e3, 10e3]) expect(gainAt(s, f) / h(f), `${f} Hz`).toBeCloseTo(1, 2);
  },

  "comparator-led": () => {
    const s = example("comparator-led");
    const lit = (position: number) => new Bench(edit(s, { RV1: { position } })).until(1e-3).lit("D1");
    // Reference 2.5 V: the wiper at 2.4 V leaves the LED dark, at 2.6 V lights it.
    expect([0.3, 0.48, 0.52, 0.7].map(lit)).toEqual([false, false, true, true]);
  },

  "bridge-in-amp": () => {
    const s = example("bridge-in-amp");
    const at = (temp: number) => {
      const t = edit(s, { TH1: { temp } });
      const ntc = 10e3 * Math.exp(3950 * (1 / (temp + 273.15) - 1 / 298.15));
      return [meter(t, "VM1"), (1 + 50e3 / 10e3) * (2.5 - (5 * ntc) / (10e3 + ntc))];
    };
    for (const temp of [25, 30, 40]) {
      const [got, want] = at(temp);
      expect(got, `${temp} °C`).toBeCloseTo(want, 2);
    }
  },

  "precision-rectifier": () => {
    const s = example("precision-rectifier");
    const r = run(s, 4e-3, 1e-6);
    const [vin, vout] = [after(r, "in", 1e-3), after(r, net(s, "D2", "cathode"), 1e-3)];
    // Out = −in for negative inputs, 0 otherwise, with no diode drop lost.
    expect(vout[vin.indexOf(Math.min(...vin))]).toBeCloseTo(0.3, 2);
    expect(vout[vin.indexOf(Math.max(...vin))]).toBeCloseTo(0, 2);
    expect(Math.min(...vout)).toBeGreaterThan(-0.01);
  },
});
