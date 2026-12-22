/**
 * Resistors, capacitors, inductors and transformers in time and frequency.
 * Add an example here and its simulation check in `tests/rlc.sim.test.ts`.
 */
import type { Example } from "./types";
import { Sketch, type PartOptions } from "./build";
import type { PartKind } from "@/parts/registry";

/** A part of a `ladder`: in series along the top rail, or a shunt to the bottom rail. */
interface Rung extends PartOptions {
  id: string;
  kind: PartKind;
  shunt?: boolean;
  /** Net label for the top of a shunt (a node to watch). */
  node?: string;
}

/**
 * A source at [100, 200] feeding series parts along the top rail (y 120) and shunts down to
 * their own grounds; the scope shows the nets in `probes` (labels). The input net is "in".
 */
function ladder(name: string, source: Rung, rungs: Rung[], probes: string[]): Sketch {
  const { id: src, kind, ...so } = source;
  const sketch = new Sketch(name)
    .add(src, kind, [100, 200], so)
    .wire(`${src}.1`, [100, 120])
    .ground(`${src}.2`);
  let [x, wasShunt] = [100, false];
  for (const { id, kind, shunt, node, ...o } of rungs) {
    if (shunt) {
      x += wasShunt ? 80 : 40;
      sketch
        .add(id, kind, [x, 200], { ...o, rot: 1 })
        .wire([x - (wasShunt ? 80 : 40), 120], [x, 120], `${id}.1`)
        .ground(`${id}.2`);
      if (node) sketch.label([x, 120], node, 3);
    } else {
      sketch.add(id, kind, [x + 120, 120], o).wire([x, 120], `${id}.1`);
      x += 160;
    }
    wasShunt = !!shunt;
  }
  return sketch.label([100, 120], "in", 3).probes(...probes);
}

const funcGenRung = (params: Record<string, number>): Rung => ({ id: "FG1", kind: "funcGen", params });
const step = (period: number): Rung => ({
  id: "V1",
  kind: "pulseVoltage",
  params: { v1: 0, v2: 5, period, width: period / 2, rise: 1e-6, fall: 1e-6 },
});
const part = (id: string, kind: PartKind, params: Record<string, number>, shunt?: string): Rung => ({
  id,
  kind,
  params,
  ...(shunt !== undefined ? { shunt: true, node: shunt || undefined } : {}),
});

/** A sine source into a transformer with a resistive load; the scope on both windings. */
function transformer(
  name: string,
  volts: number,
  freq: number,
  t: Record<string, number>,
  load: number,
): Sketch {
  return new Sketch(name)
    .add("V1", "sineVoltage", [100, 200], { params: { amplitude: volts, freq } })
    .add("T1", "transformer", [260, 200], { params: t })
    .add("R1", "resistor", [420, 200], { rot: 1, params: { ohms: load } })
    .wire("V1.1", "T1.primary +")
    .ground("V1.2")
    .ground("T1.primary −")
    .wire("T1.secondary +", "R1.1")
    .ground("T1.secondary −")
    .ground("R1.2")
    .label([160, 160], "pri", 3)
    .label([360, 160], "sec", 3)
    .probes("pri", "sec")
    .settings({ window: 40e-3 });
}

export const RLC: Example[] = [
  {
    id: "rc-time-constant",
    title: "RC charge and discharge",
    description:
      "A 0/5 V square wave charges and discharges 100 nF through 10 kΩ. On the scope the capacitor reaches 63 % of the step after one time constant, RC = 1 ms.",
    category: "RLC",
    keywords: "capacitor tau exponential step response pulse oscilloscope",
    level: "basic",
    tags: ["rc", "capacitor", "scope"],
    caption: [
      "V1 steps between 0 V and 5 V; C1 charges and discharges through R1.",
      "After one time constant, RC = 1 ms, it has covered 63 % of the step.",
    ],
    build: () =>
      new Sketch("rc-time-constant.mcusim")
        .add("V1", "pulseVoltage", [100, 200], {
          params: { v1: 0, v2: 5, period: 10e-3, width: 5e-3, rise: 1e-6, fall: 1e-6 },
        })
        .add("R1", "resistor", [220, 120], { params: { ohms: 10e3 } })
        .add("C1", "capacitor", [300, 200], { rot: 1, params: { farads: 100e-9 } })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", [300, 120], "C1.1")
        .ground("V1.2")
        .ground("C1.2")
        .label([100, 120], "in", 2)
        .label([300, 120], "cap", 3)
        .probes("in", "cap")
        .done(),
  },
  {
    id: "rc-lowpass",
    title: "RC low-pass filter",
    description:
      "A 1 kHz sine into 1.6 kΩ and 100 nF, cut-off about 1 kHz: the output is 0.7 times the input and lags by 45°. Change the generator's frequency to see the filter act.",
    category: "RLC",
    keywords: "filter cutoff corner frequency attenuation phase function generator oscilloscope",
    level: "basic",
    tags: ["filter", "rc", "scope"],
    caption: [
      "R1 and C1 pass low frequencies; the corner is about 1 kHz.",
      "At 1 kHz the output is 0.7 of the input and lags it by 45°: change FG1's frequency.",
    ],
    build: () =>
      new Sketch("rc-lowpass.mcusim")
        .add("FG1", "funcGen", [100, 200], { params: { freq: 1e3, amplitude: 1 } })
        .add("R1", "resistor", [220, 120], { params: { ohms: 1.6e3 } })
        .add("C1", "capacitor", [300, 200], { rot: 1, params: { farads: 100e-9 } })
        .wire("FG1.out", [100, 120], "R1.1")
        .wire("R1.2", [300, 120], "C1.1")
        .ground("FG1.com")
        .ground("C1.2")
        .label([100, 120], "in", 2)
        .label([300, 120], "out", 3)
        .probes("in", "out")
        .done(),
  },
  {
    id: "capacitor-sizes",
    title: "Capacitor sizes",
    description:
      "One 0/5 V step charges 10, 47 and 100 µF, each through 1 kΩ. Ten times the capacitance takes ten times as long: 63 % after 10, 47 and 100 ms.",
    category: "RLC",
    keywords: "capacitance microfarad time constant charge speed tau compare",
    level: "basic",
    tags: ["capacitor", "rc", "scope"],
    caption: [
      "One step charges C1, C2 and C3, each through 1 kΩ.",
      "Ten times the capacitance takes ten times as long to charge.",
    ],
    build: () => {
      const sketch = new Sketch("capacitor-sizes.mcusim")
        .add("V1", "pulseVoltage", [100, 240], {
          params: { v1: 0, v2: 5, period: 1, width: 0.5, rise: 1e-6, fall: 1e-6 },
        })
        .wire("V1.1", [100, 120])
        .ground("V1.2");
      const xs = [240, 360, 480];
      const nets = ["c10", "c47", "c100"];
      [10e-6, 47e-6, 100e-6].forEach((farads, k) => {
        const x = xs[k];
        sketch
          .add(`R${k + 1}`, "resistor", [x, 200], { rot: 1, params: { ohms: 1e3 } })
          .add(`C${k + 1}`, "capacitor", [x, 320], { rot: 1, params: { farads } })
          .wire([k ? xs[k - 1] : 100, 120], [x, 120], `R${k + 1}.1`)
          .wire(`R${k + 1}.2`, [x, 260], `C${k + 1}.1`)
          .ground(`C${k + 1}.2`)
          .label([x, 260], nets[k]);
      });
      return sketch
        .probes(...nets)
        .settings({ window: 1 })
        .done();
    },
  },
  {
    id: "rl-circuit",
    title: "RL circuit",
    description:
      "A 5 V step into 100 mH and 100 Ω: the inductor holds the current back, so it rises over L / R = 1 ms. R1's voltage on the scope is the current times 100 Ω.",
    category: "RLC",
    keywords: "inductor coil time constant current rise l/r step response",
    level: "intermediate",
    tags: ["inductor", "rl", "scope"],
    caption: [
      "L1 holds the current back after each step: it rises over L / R = 1 ms.",
      "R1's voltage on the scope is the current times 100 Ω.",
    ],
    build: () =>
      ladder(
        "rl-circuit.mcusim",
        step(10e-3),
        [part("L1", "inductor", { henries: 100e-3 }), part("R1", "resistor", { ohms: 100 }, "vr")],
        ["in", "vr"],
      )
        .settings({ window: 10e-3 })
        .done(),
  },
  {
    id: "rc-highpass",
    title: "RC high-pass filter",
    description:
      "100 nF and 10 kΩ pass high frequencies and block DC; the corner is 160 Hz. At 100 Hz the output is about half the input and leads it; set the generator to 1 kHz and nearly all of it passes.",
    category: "RLC",
    keywords: "filter cutoff corner frequency coupling capacitor phase lead bass cut",
    level: "intermediate",
    tags: ["filter", "rc", "scope"],
    caption: [
      "C1 and R1 pass high frequencies and block DC; the corner is 160 Hz.",
      "At 100 Hz the output is about half the input and leads it. Try FG1 at 1 kHz.",
    ],
    build: () =>
      ladder(
        "rc-highpass.mcusim",
        funcGenRung({ freq: 100, amplitude: 1 }),
        [part("C1", "capacitor", { farads: 100e-9 }), part("R1", "resistor", { ohms: 10e3 }, "out")],
        ["in", "out"],
      )
        .settings({ window: 20e-3 })
        .done(),
  },
  {
    id: "rc-integrator",
    title: "RC integrator",
    description:
      "A 5 kHz square wave into 10 kΩ and 100 nF. The time constant, 1 ms, is five times the period, so the capacitor only ramps up and down a little: the output is a small triangle.",
    category: "RLC",
    keywords: "integrate square to triangle ramp averaging time constant",
    level: "intermediate",
    tags: ["rc", "integrator", "scope"],
    caption: [
      "RC is five times the square wave's period, so C1 only ramps a little each half.",
      "The output is a small triangle: the input integrated.",
    ],
    build: () =>
      ladder(
        "rc-integrator.mcusim",
        funcGenRung({ wave: 1, freq: 5e3, amplitude: 5 }),
        [part("R1", "resistor", { ohms: 10e3 }), part("C1", "capacitor", { farads: 100e-9 }, "out")],
        ["in", "out"],
      )
        .settings({ window: 1e-3, speed: 2e-3 })
        .done(),
  },
  {
    id: "rc-differentiator",
    title: "RC differentiator",
    description:
      "A 500 Hz, 0/5 V square wave through 10 nF into 10 kΩ. The time constant, 0.1 ms, is short, so only the edges get through: a +5 V spike on each rise and −5 V on each fall.",
    category: "RLC",
    keywords: "differentiate edge detector spike pulse time constant",
    level: "intermediate",
    tags: ["rc", "edges", "scope"],
    caption: [
      "RC is short, so only the input's edges get through C1.",
      "The output spikes to +5 V on each rise and −5 V on each fall.",
    ],
    build: () =>
      ladder(
        "rc-differentiator.mcusim",
        funcGenRung({ wave: 1, freq: 500, amplitude: 2.5, offset: 2.5 }),
        [part("C1", "capacitor", { farads: 10e-9 }), part("R1", "resistor", { ohms: 10e3 }, "out")],
        ["in", "out"],
      )
        .settings({ window: 4e-3 })
        .done(),
  },
  {
    id: "two-stage-rc-filter",
    title: "Two-stage RC filter",
    description:
      "Two RC low-pass stages in a row, the second ten times higher in impedance so it barely loads the first. At 5 kHz the first stage passes 30 % and the second only about 9 %.",
    category: "RLC",
    keywords: "second order low pass cascade filter attenuation roll off 40 db",
    level: "intermediate",
    tags: ["filter", "rc", "scope"],
    caption: [
      "Two RC low-pass stages in a row; the second barely loads the first.",
      "At 5 kHz mid keeps 30 % of the input and out only about 9 %.",
    ],
    build: () =>
      ladder(
        "two-stage-rc-filter.mcusim",
        funcGenRung({ freq: 5e3, amplitude: 1 }),
        [
          part("R1", "resistor", { ohms: 1e3 }),
          part("C1", "capacitor", { farads: 100e-9 }, "mid"),
          part("R2", "resistor", { ohms: 10e3 }),
          part("C2", "capacitor", { farads: 10e-9 }, "out"),
        ],
        ["in", "mid", "out"],
      )
        .settings({ window: 1e-3 })
        .done(),
  },
  {
    id: "capacitive-divider",
    title: "Capacitive divider",
    description:
      "100 nF over 220 nF divide a 10 V sine to C1 / (C1 + C2) × 10 V = 3.1 V, in phase, whatever the frequency. R1 (1 MΩ) only gives the middle a DC path.",
    category: "RLC",
    keywords: "capacitor divider ac ratio reactance attenuator",
    level: "intermediate",
    tags: ["capacitor", "divider", "ac"],
    caption: [
      "C1 and C2 divide the sine by C1 / (C1 + C2), in phase, at any frequency.",
      "R1 only gives the middle a DC path.",
    ],
    build: () =>
      ladder(
        "capacitive-divider.mcusim",
        funcGenRung({ freq: 1e3, amplitude: 10 }),
        [
          part("C1", "capacitor", { farads: 100e-9 }),
          part("C2", "capacitor", { farads: 220e-9 }, "out"),
          part("R1", "resistor", { ohms: 1e6 }, ""),
        ],
        ["in", "out"],
      )
        .settings({ window: 3e-3 })
        .done(),
  },
  {
    id: "rlc-bandpass",
    title: "RLC band-pass filter",
    description:
      "10 mH and 100 nF in series resonate at 5 kHz, where their reactances cancel and the whole input reaches the 100 Ω load. Set the generator to 2.5 kHz and only a fifth gets through (Q ≈ 3).",
    category: "RLC",
    keywords: "resonance resonant frequency series lc quality factor bandwidth tuned",
    level: "advanced",
    tags: ["filter", "resonance", "rlc"],
    caption: [
      "L1 and C1 resonate at 5 kHz, where the whole input reaches R1.",
      "Set FG1 to 2.5 kHz and only a fifth gets through.",
    ],
    build: () =>
      ladder(
        "rlc-bandpass.mcusim",
        funcGenRung({ freq: 5e3, amplitude: 1 }),
        [
          part("L1", "inductor", { henries: 10e-3 }),
          part("C1", "capacitor", { farads: 100e-9 }),
          part("R1", "resistor", { ohms: 100 }, "out"),
        ],
        ["in", "out"],
      )
        .settings({ window: 1e-3 })
        .done(),
  },
  {
    id: "transformer-step-down",
    title: "Step-down transformer",
    description:
      "230 V RMS mains on a 20:1 transformer gives about 11.5 V RMS (16 V peak) across the 100 Ω load. Change the turns ratio to get another voltage.",
    category: "RLC",
    keywords: "mains 230 v turns ratio winding primary secondary isolation",
    level: "intermediate",
    tags: ["transformer", "ac", "mains"],
    caption: [
      "T1 steps 230 V RMS mains down 20:1, to about 11.5 V RMS across R1.",
      "Change the turns ratio to get another voltage.",
    ],
    build: () => transformer("transformer-step-down.mcusim", 325, 50, { lp: 10, ratio: 0.05 }, 100).done(),
  },
  {
    id: "transformer-step-up",
    title: "Step-up transformer",
    description:
      "A 10 V peak, 50 Hz sine on a 1:10 transformer gives about 89 V peak on the secondary: ten times, less what the windings' resistance loses. The voltage goes up ten times and the current comes down ten times.",
    category: "RLC",
    keywords: "boost voltage turns ratio winding primary secondary",
    level: "intermediate",
    tags: ["transformer", "ac", "ratio"],
    caption: [
      "T1 steps a 10 V peak sine up ten times, less what its windings lose.",
      "The voltage goes up ten times and the current comes down ten times.",
    ],
    build: () => transformer("transformer-step-up.mcusim", 10, 50, { lp: 1, ratio: 10 }, 10e3).done(),
  },
  {
    id: "wheatstone-bridge",
    title: "Wheatstone bridge",
    description:
      "R3 (4.7 kΩ) is the unknown. Drag RV1 until the voltmeter across the bridge reads zero: then RV1's resistance equals R3 (at 47 % of 10 kΩ).",
    category: "RLC",
    keywords: "bridge balance null measurement unknown resistance sensor",
    level: "intermediate",
    tags: ["bridge", "resistor", "measure"],
    hint: "Drag RV1 until the voltmeter reads zero",
    caption: [
      "R1 and R3 form one divider, R2 and RV1 the other; VM1 reads the difference.",
      "It reads zero when RV1 equals R3, the unknown.",
    ],
    build: () =>
      new Sketch("wheatstone-bridge.mcusim")
        .add("V1", "dcVoltage", [100, 260], { params: { volts: 10 } })
        .add("R1", "resistor", [260, 200], { rot: 1, params: { ohms: 10e3 } })
        .add("R3", "resistor", [260, 320], { rot: 1, params: { ohms: 4.7e3 } })
        .add("R2", "resistor", [500, 200], { rot: 1, params: { ohms: 10e3 } })
        .add("RV1", "potentiometer", [500, 320], { rot: 1, params: { ohms: 10e3, position: 0.5 } })
        .add("VM1", "voltmeter", [380, 260])
        .wire("V1.1", [100, 120], [260, 120], "R1.1")
        .wire([260, 120], [500, 120], "R2.1")
        .wire("R1.2", [260, 260], "R3.1")
        .wire("R2.2", [500, 260], "RV1.end 1")
        .wire([260, 260], "VM1.1")
        .wire([500, 260], "VM1.2")
        .wire("RV1.wiper", [540, 360], "RV1.end 2")
        .ground("V1.2")
        .ground("R3.2")
        .ground("RV1.end 2")
        .label([320, 260], "a", 3)
        .label([460, 260], "b", 3)
        .probes("a", "b")
        .done(),
  },
  {
    id: "rlc-ringing",
    title: "RLC ringing",
    description:
      "A 5 V step into 22 Ω, 10 mH and 1 µF: the capacitor overshoots to about 8.5 V and rings at 1.6 kHz before settling. Raise R1 to 200 Ω (critical damping) and the ringing stops.",
    category: "RLC",
    keywords: "damped oscillation overshoot step response underdamped critical damping resonance",
    level: "intermediate",
    tags: ["rlc", "resonance", "scope"],
    caption: [
      "The step makes L1 and C1 swap energy: C1 overshoots and rings at 1.6 kHz.",
      "Raise R1 to 200 Ω (critical damping) and the ringing stops.",
    ],
    build: () =>
      ladder(
        "rlc-ringing.mcusim",
        step(10e-3),
        [
          part("R1", "resistor", { ohms: 22 }),
          part("L1", "inductor", { henries: 10e-3 }),
          part("C1", "capacitor", { farads: 1e-6 }, "cap"),
        ],
        ["in", "cap"],
      )
        .settings({ window: 10e-3 })
        .done(),
  },
];
