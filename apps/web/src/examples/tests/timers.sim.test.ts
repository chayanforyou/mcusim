import { expect } from "vitest";
import type { TranResult } from "@/engine/protocol";
import { after, at, average, Bench, example, net, period, rises, run, simulates } from "./sim";

/** Frequency of `name` from its rising edges through `level` between `t0` and `t1`. */
function freqIn(r: TranResult, name: string, level: number, t0: number, t1: number): number {
  return 1 / period(rises(r, name, level, t0).filter((t) => t <= t1));
}

/** A 555 astable's frequency, 1 / (ln 2 · (RA + 2 RB) · C). */
const f555 = (ra: number, rb: number, c: number) => 1 / (Math.LN2 * (ra + 2 * rb) * c);

simulates("Timers", {
  "astable-555": () => {
    const s = example("astable-555");
    const r = run(s, 2.6, 1e-3);
    const f = 1 / period(rises(r, net(s, "U1", "out"), 4.5), 1);
    const f0 = 1.44 / ((1e3 + 2 * 10e3) * 47e-6);
    expect(f).toBeGreaterThan(0.93 * f0);
    expect(f).toBeLessThan(1.07 * f0);
  },

  "opamp-relaxation-oscillator": () => {
    const s = example("opamp-relaxation-oscillator");
    const out = net(s, "U1", "out");
    const r = run(s, 20e-3, 1e-6);
    // T = 2 RC ln((1 + β) / (1 − β)) with β = 1/2: 2 RC ln 3. The output needs
    // about 1.6 µs to slew across, so the capacitor runs up to 3 % past the
    // thresholds (half the output swing) and the period is up to 3 % longer.
    const ratio = freqIn(r, out, 0, 5e-3, 20e-3) * 2 * 10e3 * 100e-9 * Math.log(3);
    expect(ratio).toBeGreaterThan(0.97);
    expect(ratio).toBeLessThanOrEqual(1);
    const [vout, vcap] = [after(r, out, 5e-3), after(r, "cap", 5e-3)];
    for (const turn of [Math.max(...vcap) / Math.max(...vout), Math.min(...vcap) / Math.min(...vout)]) {
      expect(turn).toBeGreaterThanOrEqual(0.5);
      expect(turn).toBeLessThan(0.5 * 1.03);
    }
  },

  "monostable-555": () => {
    const b = new Bench(example("monostable-555"), 1e-3);
    const out = () => b.pinV("U1", "out");
    expect(out()).toBeLessThan(1);
    // A 50 ms press at 0.3 s, then the pulse ends 1.1 RC = 1.1 s after the press.
    b.until(0.3).set("SW1", 1).until(0.35).set("SW1", 0);
    expect(out()).toBeGreaterThan(6);
    while (out() > 4.5 && b.time < 3) b.for(5e-3);
    expect((b.time - 0.3) / (1.1 * 100e3 * 10e-6)).toBeCloseTo(1, 1);
    expect(b.lit("D1")).toBe(false);
  },

  "tone-555-buzzer": () => {
    const s = example("tone-555-buzzer");
    const r = run(s, 20e-3, 2e-6);
    // Within the 7 % the macro-model's switching times and output stage allow (`astable-555`).
    const f = freqIn(r, net(s, "U1", "out"), 4.5, 5e-3, 20e-3);
    expect(f / f555(1e3, 6.8e3, 100e-9)).toBeGreaterThan(0.93);
    expect(f / f555(1e3, 6.8e3, 100e-9)).toBeLessThan(1.07);
    // The coupling capacitor passes the tone but no DC: the buzzer averages 0 V.
    expect(Math.abs(average(r, net(s, "BZ1", 1), 10e-3))).toBeLessThan(0.05);
    // And enough current for the buzzer to sound (5 mA either way).
    const b = new Bench(s, 1e-5).until(10e-3);
    let peak = 0;
    while (b.time < 13e-3) peak = Math.max(peak, Math.abs(b.for(2e-5).current("BZ1")));
    expect(peak).toBeGreaterThan(5e-3);
  },

  "siren-555": () => {
    const s = example("siren-555");
    const [out, ctrl] = [net(s, "U2", "out"), net(s, "U2", "ctrl")];
    const r = run(s, 0.85, 1e-5);
    // The fast 555 at control voltage Vc: charge from Vc / 2 to Vc through
    // RA + RB, discharge to Vc / 2 through RB.
    const fAt = (vc: number) =>
      1 / (100e-9 * ((1e3 + 4.7e3) * Math.log((9 - vc / 2) / (9 - vc)) + 4.7e3 * Math.LN2));
    // Slow output high (first half period 1.1 · 57k · 10 µF = 0.63 s), then low.
    const [high, low] = [
      [0.5, 0.52],
      [0.82, 0.84],
    ].map(([t0, t1]) => [freqIn(r, out, 4.5, t0, t1), fAt(at(r, ctrl, (t0 + t1) / 2))]);
    for (const [got, want] of [high, low]) expect(got / want).toBeCloseTo(1, 1);
    // A wide sweep: the control voltage glides from 6.3 V towards 4.5 V.
    expect(low[0] / high[0]).toBeGreaterThan(1.2);
  },

  "ujt-oscillator": () => {
    const s = example("ujt-oscillator");
    const r = run(s, 0.3, 2e-5);
    const cap = after(r, "cap", 0.05);
    const [vp, vv] = [Math.max(...cap), Math.min(...cap)];
    // Fires at η' VBB plus a junction drop: η' = (RB1 + 47) / (RBB + 470 + 47) of 12 V.
    const vn = (12 * (0.65 * 7e3 + 47)) / (7e3 + 470 + 47);
    expect(vp - vn).toBeGreaterThan(0.3);
    expect(vp - vn).toBeLessThan(0.8);
    // Charging from the valley to the peak through 47 kΩ sets the period.
    const t = 47e3 * 1e-6 * Math.log((12 - vv) / (12 - vp));
    // (The discharge through B1 adds well under 1 %.)
    expect(Math.abs(period(rises(r, "cap", (vp + vv) / 2, 0.05)) / t - 1)).toBeLessThan(0.02);
    // B1 sees a pulse at each discharge.
    expect(Math.max(...after(r, net(s, "Q1", "B1"), 0.05))).toBeGreaterThan(1);
  },

  "two-gate-oscillator": () => {
    const s = example("two-gate-oscillator");
    const b = new Bench(s, 1e-4);
    // Stopped while the switch is open: LED dark.
    expect(b.until(0.2).lit("D1")).toBe(false);
    b.set("SW1", 1);
    const edges: number[] = [];
    let prev = b.pinV("U2", 2);
    while (b.time < 3.2) {
      const v = b.for(1e-4).pinV("U2", 2);
      if (prev < 2.5 && v >= 2.5) edges.push(b.time);
      prev = v;
    }
    // x jumps by 5 V past a threshold, is clamped 0.6 V beyond the rail by the
    // input's protection diode and relaxes to the other threshold through R:
    // each half period is RC ln((5 + 0.6) / (5 − 0.7·5)) = RC ln(5.6 / 1.5).
    expect(period(edges, 1) / (2 * 100e3 * 2.2e-6 * Math.log(5.6 / 1.5))).toBeCloseTo(1, 2);
  },

  "vco-sweep": () => {
    const s = example("vco-sweep");
    const out = net(s, "U1", "OUT");
    const r = run(s, 1, 1e-5);
    // f = 200 Hz + 1800 Hz · VIN / 5 V, checked over three 50 ms windows.
    for (const t0 of [0.1, 0.45, 0.8]) {
      // The triangle is a straight line over each window: its middle value is the mean.
      const vin = at(r, "vin", t0 + 0.025);
      expect(freqIn(r, out, 2.5, t0, t0 + 0.05) / (200 + (1800 * vin) / 5), `${t0} s`).toBeCloseTo(1, 2);
    }
  },

  "relay-flasher-555": () => {
    const b = new Bench(example("relay-flasher-555"), 1e-3);
    const on: number[] = [];
    let prev = false;
    for (let k = 1; k <= 400; k++) {
      b.until(k * 0.01);
      const [green, red] = [b.lit("D2"), b.lit("D3")];
      // The changeover contact lights one LED at a time.
      expect(green && red).toBe(false);
      if (green && !prev) on.push(b.time);
      prev = green;
    }
    const f = 1 / period(on, 1);
    expect(f / f555(10e3, 68e3, 10e-6)).toBeGreaterThan(0.93);
    expect(f / f555(10e3, 68e3, 10e-6)).toBeLessThan(1.07);
  },
});
