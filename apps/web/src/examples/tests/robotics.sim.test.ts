import { DC_MOTORS } from "@/parts/motors";
import { expect } from "vitest";
import type { Schematic } from "@/editor/model";
import { Bench, at, average, duty, edit, example, net, period, rises, run, simulates, solve } from "./sim";

/** No-load speed (rad/s) of the motor presets at their rated voltage. */
/** Rated no-load speeds of the presets (`DC_MOTORS` in parts/motors.tsx). */
const RPM = Object.fromEntries(DC_MOTORS.map((m) => [m.name, m.rpm])) as Record<
  "130" | "tt" | "rs385",
  number
>;
const rad = (rpm: number) => (rpm * 2 * Math.PI) / 60;
/**
 * Speed of a preset motor without load at `volts`, a straight line in the voltage: no-load speed at
 * the rated voltage, zero where the winding drops all of it at the dry friction's current (95 % of
 * the no-load current). That drop at the no-load current is 4 % of the rated voltage for the
 * RS-385 (0.2 A of 5 A stall), 5 % for the others.
 */
const noLoad = (model: keyof typeof RPM, volts: number, rated: number) => {
  const start = 0.95 * (model === "rs385" ? 0.04 : 0.05) * rated;
  return (rad(RPM[model]) * (volts - start)) / (rated - start);
};

/** Shaft speed (rad/s) of motor `m` at the end of a `t` s run of `s`, sampled every `dt`. */
function speedAfter(s: Schematic, t: number, m = "M1", dt = 1e-3) {
  return at(run(s, t, dt), `${m}:w`, t);
}

/** A two-input bridge: shaft speed after `t` s for each setting of changeover switches S1 and S2. */
function bridge(id: string, t: number) {
  const s = example(id);
  return (s1: number, s2: number) => speedAfter(edit(s, { S1: { on: s1 }, S2: { on: s2 } }), t);
}

/**
 * A short run of a PWM-driven low-side motor from rest (its current is then
 * continuous): the switch's duty cycle and the motor's average voltage after `t0`.
 */
function pwm(s: Schematic, drain: string, vcc: number, tstop = 12e-3, t0 = 2e-3) {
  const r = run(s, tstop, 2e-6);
  return { r, on: 1 - duty(r, drain, vcc / 2, t0), vm: vcc - average(r, drain, t0) };
}

/** Average motor voltage at duty `d` from `vcc`: on, the full supply; off, the flyback diode's −0.3 V. */
const pwmVolts = (d: number, vcc: number) => d * vcc - (1 - d) * 0.3;

simulates("Robotics", {
  "motor-and-servo": () => {
    const s = example("motor-and-servo");
    expect(speedAfter(s, 0.3)).toBeCloseTo(0, 3);
    const r = run(edit(s, { S1: { closed: 1 } }), 0.3, 1e-3);
    // An ideal 3 V battery: the 130 motor reaches its full no-load speed.
    expect(at(r, "M1:w", 0.3) / rad(11500)).toBeCloseTo(1, 2);
    // RV1 turns the servo from near one end to near the other; the angle node reads 0.01 V per degree.
    const angle = (position: number) =>
      at(run(edit(s, { RV1: { position } }), 0.8, 1e-3), "SV1:angle", 0.8) * 100;
    const [left, middle, right] = [0, 0.5, 1].map(angle);
    expect(left).toBeLessThan(15);
    expect(middle).toBeGreaterThan(75);
    expect(middle).toBeLessThan(105);
    expect(right).toBeGreaterThan(165);
  },

  "motor-driver-transistor": () => {
    const s = example("motor-driver-transistor");
    expect(speedAfter(s, 0.5)).toBeCloseTo(0, 3);
    const b = new Bench(edit(s, { S1: { closed: 1 } }), 1e-4).until(0.6);
    const vce = b.pinV("Q1", "collector");
    // A saturated Darlington drops at least one VBE plus a VCE(sat).
    expect(vce).toBeGreaterThan(0.6);
    expect(vce).toBeLessThan(1.1);
    expect(b.v("M1:w") / noLoad("tt", 6 - vce, 6)).toBeCloseTo(1, 2);
    // Switch off: the coil current carries on through D1, so the collector stops a diode drop above 6 V.
    b.set("S1", 0);
    let peak = 0;
    for (let k = 0; k < 250; k++) peak = Math.max(peak, b.for(20e-6).pinV("Q1", "collector"));
    expect(peak).toBeGreaterThan(6.3);
    expect(peak).toBeLessThan(7.2);
  },

  "pwm-motor-speed": () => {
    const s = example("pwm-motor-speed");
    const drain = net(s, "Q1", "drain");
    for (const d of [25, 75]) {
      const { on, vm } = pwm(edit(s, { FG1: { duty: d } }), drain, 12);
      expect(on, `duty ${d} %`).toBeCloseTo(d / 100, 2);
      expect(vm, `motor voltage at ${d} %`).toBeCloseTo(pwmVolts(d / 100, 12), 0);
    }
    // At 50 % the motor settles (5 time constants) to the speed its average voltage gives.
    const r = run(s, 0.25, 4e-6);
    const vm = 12 - average(r, drain, 0.2);
    expect(vm).toBeCloseTo(pwmVolts(0.5, 12), 0);
    expect(average(r, "M1:w", 0.2) / noLoad("rs385", vm, 12)).toBeCloseTo(1, 1);
  },

  "h-bridge-switches": () => {
    const speed = bridge("h-bridge-switches", 0.5);
    const w0 = rad(RPM.tt);
    expect(speed(0, 0) / w0).toBeCloseTo(0, 3);
    expect(speed(0, 1) / w0).toBeCloseTo(1, 2);
    expect(speed(1, 0) / w0).toBeCloseTo(-1, 2);
    expect(speed(1, 1) / w0).toBeCloseTo(0, 3);
  },

  "mosfet-h-bridge": () => {
    const speed = bridge("mosfet-h-bridge", 0.35);
    const w0 = rad(RPM.rs385);
    expect(speed(0, 0) / w0).toBeCloseTo(0, 3);
    // Two conducting MOSFETs of tens of mΩ lose well under 1 % of 12 V at no-load current.
    expect(speed(0, 1) / w0).toBeCloseTo(1, 1);
    expect(speed(0, 1) / w0).toBeGreaterThan(0.98);
    expect(speed(1, 0) / w0).toBeLessThan(-0.98);
    expect(speed(1, 1) / w0).toBeCloseTo(0, 3);
    // No shoot-through: the supply carries only the motor's few hundred mA.
    const b = new Bench(edit(example("mosfet-h-bridge"), { S2: { on: 1 } }), 1e-3).until(0.35);
    expect(Math.abs(b.current("V1"))).toBeLessThan(0.5);
  },

  "relay-motor-switch": () => {
    const s = example("relay-motor-switch");
    expect(speedAfter(s, 0.5)).toBeCloseTo(0, 3);
    // The relay contact is ideal: the 6 V battery's full voltage reaches the motor.
    expect(speedAfter(edit(s, { S1: { closed: 1 } }), 0.5) / rad(200)).toBeCloseTo(1, 2);
  },

  "stepper-motor-steps": () => {
    const r = run(example("stepper-motor-steps"), 0.401, 1e-4);
    // 500 words/s: 200 half-steps by 0.401 s, 360° / 4096 each.
    expect(at(r, "ST1:angle", 0.401) * 100).toBeCloseTo((200 * 360) / 4096, 1);
    // A steady 500 half-steps/s is 44° per second.
    expect((at(r, "ST1:angle", 0.401) - at(r, "ST1:angle", 0.201)) * 100).toBeCloseTo((100 * 360) / 4096, 1);
  },

  "solenoid-kicker": () => {
    const b = new Bench(example("solenoid-kicker"), 1e-4).until(0.05);
    const i = () => b.current("L1");
    expect(i()).toBeLessThan(1e-3);
    // A 10 ms press; the one-shot then holds the solenoid for 1.1 RC.
    b.set("SW1", 1).for(10e-3).set("SW1", 0);
    const t0 = 0.05;
    b.until(0.1);
    // 12 V across 24 Ω, less the IRF540N's few tens of mV.
    expect(i()).toBeGreaterThan(0.47);
    expect(i()).toBeLessThan(0.51);
    while (i() > 0.15 && b.time < 0.3) b.for(0.5e-3);
    expect((b.time - t0) / (1.1 * 10e3 * 10e-6)).toBeCloseTo(1, 1);
    b.until(0.4);
    expect(i()).toBeLessThan(1e-3);
  },

  "line-follower-brain": () => {
    const s = example("line-follower-brain");
    const w0 = rad(RPM.tt);
    const speeds = (left: number, right: number) => {
      const r = run(edit(s, { LDR1: { lux: left }, LDR2: { lux: right } }), 0.6, 2e-3);
      return [at(r, "M1:w", 0.6) / w0, at(r, "M2:w", 0.6) / w0];
    };
    // White under both: 5.3 V on each comparator's + input, above the 3.6 V reference.
    for (const w of speeds(200, 200)) expect(w).toBeGreaterThan(0.95);
    // Over the line (5 lx): 2.3 V, below it; that side's motor stops.
    const [l, r] = speeds(5, 200);
    expect(l).toBeCloseTo(0, 2);
    expect(r).toBeGreaterThan(0.95);
    const [l2, r2] = speeds(200, 5);
    expect(l2).toBeGreaterThan(0.95);
    expect(r2).toBeCloseTo(0, 2);
  },

  "light-seeker-brain": () => {
    const s = example("light-seeker-brain");
    const speeds = (left: number, right: number) => {
      const r = run(edit(s, { LDR1: { lux: left }, LDR2: { lux: right } }), 0.6, 2e-3);
      return [
        ["M1", "Q1"],
        ["M2", "Q2"],
      ].map(([m, q]) => {
        const vm = at(r, net(s, m, 1), 0.6);
        const w = at(r, `${m}:w`, 0.6);
        // A Darlington follower: the motor sits two VBE below the base.
        if (vm > 1) {
          const drop = at(r, net(s, q, "base"), 0.6) - vm;
          expect(drop, `${m} follower drop`).toBeGreaterThan(1.2);
          expect(drop, `${m} follower drop`).toBeLessThan(1.7);
          expect(w / noLoad("tt", vm, 6), `${m} speed`).toBeCloseTo(1, 1);
        }
        return w;
      });
    };
    const [a, b] = speeds(100, 100);
    expect(a / rad(200)).toBeGreaterThan(0.3);
    expect(a / b).toBeCloseTo(1, 2);
    // Light on the left eye only: the right motor runs, the left one barely turns, so the robot turns left.
    const [left, right] = speeds(1000, 10);
    expect(right / rad(200)).toBeGreaterThan(0.6);
    expect(right / left).toBeGreaterThan(10);
  },

  "bumper-stop-switch": () => {
    const s = example("bumper-stop-switch");
    const b = new Bench(s, 1e-4).until(0.1);
    expect(b.current("M1")).toBeLessThan(1e-4);
    b.set("SW1", 1).for(20e-3).set("SW1", 0).until(0.55);
    // Latched: the motor gets 6 V less the thyristor's ~1 V.
    const vak = b.pinV("Q1", "anode");
    expect(vak).toBeGreaterThan(0.8);
    expect(vak).toBeLessThan(1.3);
    const w = b.v("M1:w");
    expect(w / noLoad("tt", 6 - vak, 6)).toBeCloseTo(1, 1);
    // The bumper opens for 20 ms: the current stops and the thyristor turns off for good.
    b.set("S1", 1).for(20e-3).set("S1", 0).until(0.65);
    expect(b.current("M1")).toBeLessThan(1e-4);
    expect(b.v("M1:w")).toBeLessThan(w);
    b.until(0.8);
    expect(b.current("M1")).toBeLessThan(1e-4);
  },

  "robot-battery-monitor": () => {
    const s = example("robot-battery-monitor");
    // Trips where vbat · 10k / 26k = 2.495 V: 6.49 V.
    const trip = 2.495 * (26 / 10);
    expect(solve(s).nodeVoltages.ref).toBeCloseTo(2.495, 1);
    for (const [volts, on] of [
      [8.4, false],
      [7.4, false],
      [trip + 0.1, false],
      [trip - 0.1, true],
      [6.0, true],
    ] as const) {
      expect(new Bench(edit(s, { BAT1: { volts } }), 1e-4).for(1e-3).lit("D1"), `${volts} V`).toBe(on);
    }
  },

  "555-motor-speed": () => {
    const s = example("555-motor-speed");
    const [drain, out] = [net(s, "Q1", "drain"), net(s, "U1", "out")];
    for (const position of [0.2, 0.5, 0.8]) {
      const { r, on, vm } = pwm(edit(s, { RV1: { position } }), drain, 12);
      // Charge through 1k + position × 100k, discharge through the rest.
      const d = (1e3 + position * 100e3) / 101e3;
      expect(on, `duty at ${position}`).toBeCloseTo(d, 1);
      expect(vm, `motor voltage at ${position}`).toBeCloseTo(pwmVolts(d, 12), 0);
      // Each half moves the 2.2 nF across a third of 12 V with a diode drop in the
      // way: ln(7.4 / 3.4) = 0.78 RC, so 1 / (0.78 · 101k · 2.2n) = 5.8 kHz at any setting.
      const f = 1 / period(rises(r, out, 6, 2e-3));
      expect(f / (1 / (0.78 * 101e3 * 2.2e-9)), `frequency at ${position}`).toBeCloseTo(1, 1);
    }
  },
});
