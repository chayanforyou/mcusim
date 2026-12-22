/**
 * Oscillators and timers: the 555, relaxation and gate oscillators.
 * Add an example here and its simulation check in `tests/timers.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";
import { powered, rails } from "./kit";

/**
 * A 555 astable `U<n>` at `at`: RA<n> from the supply rail to DIS, RB<n> on to THR/TRIG, timing
 * capacitor C<n>; f = 1 / (ln 2 · (RA + 2 RB) · C). The supply rail runs at `o.rail` (default
 * y − 160, level with RA<n>'s top) through `rail(at, o.rail)`, drawn by the caller; RA<n>,
 * RESET and VCC reach it by wires. With `ctrlCap` (default), 10 nF CC<n> decouples CTRL, else the
 * caller wires CTRL. `cap` names the timing capacitor's net.
 */
function astable(
  sketch: Sketch,
  n: number,
  [x, y]: Pt,
  ra: number,
  rb: number,
  c: number,
  o: { ctrlCap?: boolean; cap?: string; rail?: number } = {},
): Sketch {
  const [u, rA, rB, cT] = [`U${n}`, `RA${n}`, `RB${n}`, `C${n}`];
  const top = o.rail ?? y - 160;
  sketch
    .add(u, "timer555", [x, y], { model: "NE555" })
    .add(rA, "resistor", [x - 140, y - 120], { rot: 1, params: { ohms: ra } })
    .add(rB, "resistor", [x - 140, y + 20], { rot: 1, params: { ohms: rb } })
    .add(cT, "capacitor", [x - 80, y + 140], { rot: 1, params: { farads: c } })
    .wire(`${rA}.1`, [x - 140, top])
    .wire(`${u}.reset`, [x - 60, top])
    .wire(`${u}.vcc`, [x, top])
    .ground(`${u}.gnd`)
    .wire(`${rA}.2`, `${rB}.1`)
    .wire(`${rB}.1`, `${u}.dis`)
    .wire(`${rB}.2`, [x - 80, y + 60], [x - 80, y], `${u}.thr`)
    .wire([x - 80, y + 20], `${u}.trig`)
    .wire([x - 80, y + 60], `${cT}.1`)
    .ground(`${cT}.2`);
  if (o.ctrlCap ?? true)
    sketch
      .add(`CC${n}`, "capacitor", [x + 100, y + 60], { rot: 1, params: { farads: 10e-9 } })
      .wire(`${u}.ctrl`, `CC${n}.1`)
      .ground(`CC${n}.2`);
  return o.cap ? sketch.label([x - 80, y + 80], o.cap, 2) : sketch;
}

/** Where the supply rail at `top` meets astable `U<n>` at `at`, left to right: RA<n>, RESET, VCC. */
const rail = ([x, y]: Pt, top = y - 160): Pt[] => [
  [x - 140, top],
  [x - 60, top],
  [x, top],
];

export const TIMERS: Example[] = [
  {
    id: "astable-555",
    title: "555 astable LED flasher",
    description:
      "An NE555 with 1 kΩ, 10 kΩ and 47 µF runs at about 1.5 Hz, f = 1.44 / ((RA + 2 RB) C), and flashes an LED.",
    category: "Timers",
    keywords: "555 timer oscillator astable blink flasher led multivibrator",
    level: "basic",
    tags: ["555", "oscillator", "led"],
    caption: [
      "RA and RB charge C1; the 555 empties it through RB.",
      "The output flashes the LED about 1.5 times a second.",
    ],
    build: () =>
      new Sketch("astable-555.mcusim")
        .add("V1", "dcVoltage", [160, 280], { params: { volts: 9 } })
        .add("RA", "resistor", [260, 140], { rot: 1, params: { ohms: 1e3 } })
        .add("RB", "resistor", [260, 280], { rot: 1, params: { ohms: 10e3 } })
        .add("C1", "capacitor", [320, 400], { rot: 1, params: { farads: 47e-6 } })
        .add("U1", "timer555", [400, 260], { model: "NE555" })
        .add("C2", "capacitor", [500, 320], { rot: 1, params: { farads: 10e-9 } })
        .add("R3", "resistor", [560, 240], { params: { ohms: 470 } })
        .add("D1", "led", [640, 300], { rot: 1, model: "Red" })
        .wire("V1.1", [160, 100], "RA.1", [340, 100], [400, 100])
        .wire("U1.reset", [340, 100])
        .wire("U1.vcc", [400, 100])
        .ground("V1.2")
        .wire("RA.2", "RB.1")
        .wire("RB.1", "U1.dis")
        .wire("RB.2", [320, 320], [320, 260], "U1.thr")
        .wire([320, 280], "U1.trig")
        .wire([320, 320], "C1.1")
        .ground("C1.2")
        .ground("U1.gnd")
        .wire("U1.ctrl", "C2.1")
        .ground("C2.2")
        .wire("U1.out", "R3.1")
        .wire("R3.2", [640, 240], "D1.anode")
        .ground("D1.cathode")
        .label([320, 340], "cap", 2)
        .label([500, 240], "out", 3)
        .probes("cap", "out")
        .settings({ speed: 1, window: 2 })
        .done(),
  },
  {
    id: "opamp-relaxation-oscillator",
    title: "Op-amp relaxation oscillator",
    supplyLabels: "rail wires to V+ and V- would cross the feedback network",
    description:
      "A TL072 Schmitt trigger (two 10 kΩ, switching at about ±5.2 V) charges 100 nF through 10 kΩ back and forth: T = 2 RC ln 3, about 450 Hz. Watch the capacitor ramp between the two thresholds.",
    category: "Timers",
    keywords: "relaxation oscillator astable square wave opamp schmitt trigger rc tl072 hysteresis",
    level: "advanced",
    tags: ["opamp", "oscillator", "square"],
    caption: [
      "U1 flips its output each time C1 reaches the threshold R1 and R2 set.",
      "C1 ramps up and down between the two thresholds.",
    ],
    build: () => {
      const sketch = new Sketch("opamp-relaxation-oscillator.mcusim")
        // A 1 mV input offset, as a real TL072 has, tips it off the balance point at power-on.
        .add("U1", "opamp", [440, 260], { model: "TL072", params: { VOS: 1e-3 } })
        .add("C1", "capacitor", [320, 300], { rot: 1, params: { farads: 100e-9 } })
        .add("RT", "resistor", [440, 160], { params: { ohms: 10e3 } })
        .add("R1", "resistor", [460, 380], { params: { ohms: 10e3 } })
        .add("R2", "resistor", [400, 460], { rot: 1, params: { ohms: 10e3 } })
        .wire("U1.2", [320, 240], "C1.1")
        .ground("C1.2")
        .wire([360, 240], [360, 160], "RT.1")
        .wire("RT.2", [520, 160], [520, 260])
        .wire("U1.1", "R2.1")
        .ground("R2.2")
        .wire("R1.1", [400, 380])
        .wire("R1.2", [520, 380], [520, 260])
        .label([320, 240], "cap", 2);
      // Rail wires to V+ and V- would cross RT and R1, so the op-amp takes its supplies by label.
      powered(sketch, "U1");
      sketch.wire("U1.3", [520, 260]).label([520, 260], "out", 0).probes("out", "cap");
      return rails(sketch, [180, 140]).done();
    },
  },
  {
    id: "monostable-555",
    title: "555 one-shot timer",
    description:
      "Press the button: the NE555 lights the LED for 1.1 · R · C = 1.1 s (100 kΩ, 10 µF), whether the press is short or long. Pressing again while it runs changes nothing.",
    category: "Timers",
    keywords: "555 monostable one shot timer pulse delay push button trigger led",
    level: "intermediate",
    tags: ["555", "monostable", "timer"],
    caption: [
      "Press SW1: the output goes high for 1.1 · RT · C1, about 1.1 s.",
      "Pressing again while it is high changes nothing.",
    ],
    build: () =>
      new Sketch("monostable-555.mcusim")
        .add("V1", "dcVoltage", [80, 280], { params: { volts: 9 } })
        .add("R2", "resistor", [180, 140], { rot: 1, params: { ohms: 10e3 } })
        .add("RT", "resistor", [260, 140], { rot: 1, params: { ohms: 100e3 } })
        .add("C1", "capacitor", [260, 320], { rot: 1, params: { farads: 10e-6 } })
        .add("U1", "timer555", [400, 260], { model: "NE555" })
        .add("SW1", "pushButton", [320, 460], { rot: 1 })
        .add("C2", "capacitor", [500, 320], { rot: 1, params: { farads: 10e-9 } })
        .add("R3", "resistor", [560, 240], { params: { ohms: 470 } })
        .add("D1", "led", [640, 300], { rot: 1, model: "Red" })
        .wire("V1.1", [80, 100], "R2.1", "RT.1", [340, 100], [400, 100])
        .wire("U1.reset", [340, 100])
        .wire("U1.vcc", [400, 100])
        .ground("V1.2")
        .wire("RT.2", "C1.1")
        .ground("C1.2")
        .wire([260, 240], "U1.dis")
        .wire([260, 260], "U1.thr")
        .wire("U1.trig", [320, 280], "SW1.1")
        .wire("R2.2", [180, 400], [320, 400])
        .ground("SW1.2")
        .ground("U1.gnd")
        .wire("U1.ctrl", "C2.1")
        .ground("C2.2")
        .wire("U1.out", "R3.1")
        .wire("R3.2", [640, 240], "D1.anode")
        .ground("D1.cathode")
        .label([260, 220], "cap", 2)
        .label([500, 240], "out", 3)
        .probes("cap", "out")
        .settings({ speed: 1, window: 3 })
        .done(),
  },
  {
    id: "tone-555-buzzer",
    title: "555 tone on a buzzer",
    description:
      "An NE555 astable at about 1 kHz (1 kΩ, 6.8 kΩ, 100 nF) drives a passive buzzer through 10 µF, which passes the tone and blocks DC. The counter reads the pitch; change RB to retune it.",
    category: "Timers",
    keywords: "555 astable tone audio buzzer passive beeper frequency counter coupling capacitor",
    level: "basic",
    tags: ["555", "buzzer", "tone"],
    caption: [
      "The 555 runs at about 1 kHz; C2 passes the tone to the buzzer and blocks DC.",
      "FC1 reads the pitch: change RB1 to retune it.",
    ],
    build: () => {
      const sketch = new Sketch("tone-555-buzzer.mcusim")
        .add("V1", "dcVoltage", [160, 280], { params: { volts: 9 } })
        .add("C2", "capacitor", [540, 240], { params: { farads: 10e-6 } })
        .add("BZ1", "buzzer", [620, 300], { rot: 1, model: "passive" })
        .add("FC1", "freqCounter", [560, 140], { params: { gate: 0.1 } })
        .ground("V1.2");
      return astable(sketch, 1, [400, 260], 1e3, 6.8e3, 100e-9)
        .wire("V1.1", [160, 100], ...rail([400, 260]))
        .wire("U1.out", "C2.1")
        .wire("C2.2", [620, 240], "BZ1.1")
        .ground("BZ1.2")
        .wire([480, 240], [480, 140], "FC1.in")
        .label([480, 180], "out", 0)
        .label([600, 240], "tone", 3)
        .probes("out", "tone")
        .done();
    },
  },
  {
    id: "siren-555",
    title: "Two-555 siren",
    description:
      "A slow 555 (about 1.4 Hz) swings the control voltage of a fast one through 10 kΩ, and 47 µF smooths the steps into glides: the tone wails between about 1.3 and 1.7 kHz. Watch the counter rise and fall.",
    category: "Timers",
    keywords: "555 siren wail control voltage modulation two timers buzzer frequency modulation",
    level: "advanced",
    tags: ["555", "siren", "modulation"],
    caption: [
      "U1 runs slowly; R3 and C3 smooth its output into a glide on U2's control pin.",
      "U2's tone rises and falls with it: watch FC1.",
    ],
    build: () => {
      const sketch = new Sketch("siren-555.mcusim")
        .add("V1", "dcVoltage", [160, 280], { params: { volts: 9 } })
        .add("R3", "resistor", [560, 240], { params: { ohms: 10e3 } })
        .add("C3", "capacitor", [1040, 320], { rot: 1, params: { farads: 47e-6 } })
        .add("C4", "capacitor", [1080, 240], { params: { farads: 10e-6 } })
        .add("BZ1", "buzzer", [1160, 300], { rot: 1, model: "passive" })
        .add("FC1", "freqCounter", [1080, 140], { params: { gate: 0.02 } })
        .ground("V1.2");
      astable(sketch, 1, [400, 260], 10e3, 47e3, 10e-6);
      return astable(sketch, 2, [940, 260], 1e3, 4.7e3, 100e-9, { ctrlCap: false })
        .wire("V1.1", [160, 100], ...rail([400, 260]), ...rail([940, 260]))
        .wire("U1.out", "R3.1")
        .wire("R3.2", [620, 240], [620, 480], [1100, 480], [1100, 280], "C3.1")
        .wire("C3.1", "U2.ctrl")
        .ground("C3.2")
        .wire("U2.out", "C4.1")
        .wire("C4.2", [1160, 240], "BZ1.1")
        .ground("BZ1.2")
        .wire([1020, 240], [1020, 140], "FC1.in")
        .label([1100, 380], "ctrl", 0)
        .label([1020, 180], "tone", 0)
        .probes("ctrl", "tone")
        .settings({ speed: 0.2, window: 1 })
        .done();
    },
  },
  {
    id: "ujt-oscillator",
    title: "UJT relaxation oscillator",
    description:
      "47 kΩ charges 1 µF until the 2N2646 fires at about 0.65 of the supply plus a diode drop, then the capacitor dumps through B1: a sawtooth on the capacitor and short pulses on the 47 Ω, about 24 times a second.",
    category: "Timers",
    keywords: "ujt unijunction 2n2646 relaxation oscillator sawtooth pulse intrinsic standoff ratio",
    level: "advanced",
    tags: ["ujt", "oscillator", "sawtooth"],
    caption: [
      "RE charges C1 until Q1 fires and empties it through R1.",
      "The scope shows the sawtooth on C1 and the pulses on R1.",
    ],
    build: () =>
      new Sketch("ujt-oscillator.mcusim")
        .add("V1", "dcVoltage", [160, 280], { params: { volts: 12 } })
        .add("RE", "resistor", [300, 140], { rot: 1, params: { ohms: 47e3 } })
        .add("C1", "capacitor", [300, 320], { rot: 1, params: { farads: 1e-6 } })
        .add("Q1", "ujt", [400, 260])
        .add("R2", "resistor", [420, 140], { rot: 1, params: { ohms: 470 } })
        .add("R1", "resistor", [420, 380], { rot: 1, params: { ohms: 47 } })
        .wire("V1.1", [160, 100], "RE.1", "R2.1")
        .ground("V1.2")
        .wire("RE.2", "C1.1")
        .wire("C1.1", "Q1.emitter")
        .ground("C1.2")
        .wire("R2.2", "Q1.B2")
        .wire("Q1.B1", "R1.1")
        .ground("R1.2")
        .label([300, 240], "cap", 2)
        .label([420, 320], "pulse", 0)
        .probes("cap", "pulse")
        .settings({ window: 0.2, speed: 0.1 })
        .done(),
  },
  {
    id: "two-gate-oscillator",
    title: "Two-gate RC oscillator",
    description:
      "A NAND and an inverter with 100 kΩ and 2.2 µF blink the LED every 0.58 s once the switch is closed: 2 RC ln(5.6 / 1.5) with these gates' 30 % / 70 % input levels and input clamp diodes 0.6 V beyond the 5 V rails. Open the switch to stop it.",
    category: "Timers",
    keywords: "cmos gate oscillator rc astable nand inverter gated enable logic clock 4011 4069 blink",
    level: "intermediate",
    tags: ["logic", "oscillator", "rc"],
    caption: [
      "Close SW1 to start it: the gates flip each time C1 charges through R1.",
      "Open SW1 to stop it.",
    ],
    build: () =>
      new Sketch("two-gate-oscillator.mcusim")
        .add("V1", "dcVoltage", [60, 340], { params: { volts: 5 } })
        .add("SW1", "switch", [160, 300])
        .add("R3", "resistor", [240, 380], { rot: 1, params: { ohms: 100e3 } })
        .add("U1", "gate", [300, 240], { model: "nand" })
        .add("U2", "gate", [440, 240], { model: "not" })
        .add("U3", "gate", [600, 320], { model: "not" })
        .add("R1", "resistor", [300, 160], { params: { ohms: 100e3 } })
        .add("C1", "capacitor", [360, 80], { params: { farads: 2.2e-6 } })
        .add("R2", "resistor", [700, 320], { params: { ohms: 330 } })
        .add("D1", "led", [780, 380], { rot: 1, model: "Green" })
        .wire("V1.1", "SW1.1")
        .ground("V1.2")
        .wire("SW1.2", [240, 300])
        .wire("U1.2", [240, 260], "R3.1")
        .ground("R3.2")
        .wire("U1.1", [220, 220])
        .wire("U1.3", "U2.1")
        .wire("U2.2", [520, 240])
        .wire([380, 240], [380, 320], "U3.1")
        .wire([220, 220], [220, 160], "R1.1")
        .wire("R1.2", [360, 160], [360, 240])
        .wire([220, 160], [220, 80], "C1.1")
        .wire("C1.2", [520, 80], [520, 240])
        .wire("U3.2", "R2.1")
        .wire("R2.2", [780, 320], "D1.anode")
        .ground("D1.cathode")
        .label([220, 220], "x", 2)
        .label([500, 240], "out", 1)
        .probes("x", "out")
        .settings({ speed: 1, window: 2 })
        .done(),
  },
  {
    id: "vco-sweep",
    title: "VCO frequency sweep",
    description:
      "A slow 0 to 5 V triangle tunes a VCO from 200 Hz to 2 kHz and back: f = 200 Hz + 360 Hz per volt. Watch the counter follow the control voltage.",
    category: "Timers",
    keywords: "vco voltage controlled oscillator sweep frequency modulation 4046 triangle counter",
    level: "intermediate",
    tags: ["vco", "sweep", "frequency"],
    caption: [
      "FG1's slow triangle tunes U1 from 200 Hz to 2 kHz and back.",
      "FC1 follows the frequency; the scope shows the output and the control voltage.",
    ],
    build: () =>
      new Sketch("vco-sweep.mcusim")
        .add("FG1", "funcGen", [240, 300], { params: { wave: 2, freq: 0.5, amplitude: 2.5, offset: 2.5 } })
        .add("U1", "vco", [400, 240], { params: { fmin: 200, fmax: 2000, vcc: 5 } })
        .add("FC1", "freqCounter", [580, 240], { params: { gate: 0.05 } })
        .wire("FG1.out", [240, 220], "U1.VIN")
        .ground("FG1.com")
        .wire("U1.OUT", "FC1.in")
        .label([240, 220], "vin", 2)
        .label([500, 240], "out", 1)
        .probes("out", "vin")
        .done(),
  },
  {
    id: "relay-flasher-555",
    title: "555 relay flasher",
    description:
      "A 555 at about 1 Hz switches a relay through a 2N2222A; the diode catches the coil's kick at turn-off. The contacts light the green LED on NO and the red one on NC in turn.",
    category: "Timers",
    keywords: "555 relay flasher transistor driver flyback diode changeover contacts no nc led",
    level: "intermediate",
    tags: ["555", "relay", "flasher"],
    caption: [
      "The 555 switches Q1, which drives the relay coil; D1 absorbs the coil's spike.",
      "The changeover contact lights D2 and D3 in turn.",
    ],
    // One band under the supply rail, left to right: supply, 555, driver, relay, LEDs. The LEDs
    // hang from the rail and the relay's contacts take one of them to ground.
    build: () =>
      new Sketch("relay-flasher-555.mcusim")
        .add("V1", "dcVoltage", [120, 180], { params: { volts: 12 } })
        .add("RA1", "resistor", [240, 120], { rot: 1, params: { ohms: 10e3 } })
        .add("RB1", "resistor", [240, 240], { rot: 1, params: { ohms: 68e3 } })
        .add("C1", "capacitor", [240, 340], { rot: 1, params: { farads: 10e-6 } })
        .add("U1", "timer555", [400, 220], { model: "NE555" })
        .add("CC1", "capacitor", [500, 280], { rot: 1, params: { farads: 10e-9 } })
        .add("R3", "resistor", [580, 200], { params: { ohms: 1e3 } })
        .add("Q1", "npn", [680, 260], { model: "2N2222A" })
        .add("D1", "diode", [700, 120], { rot: 3, model: "1N4148" })
        .add("K1", "relay", [780, 260])
        .add("R4", "resistor", [880, 120], { rot: 1, params: { ohms: 1e3 } })
        .add("D2", "led", [880, 200], { rot: 1, model: "Green" })
        .add("R5", "resistor", [980, 120], { rot: 1, params: { ohms: 1e3 } })
        .add("D3", "led", [980, 200], { rot: 1, model: "Red" })
        .wire("V1.1", [120, 80], "RA1.1", [340, 80], [400, 80], "D1.cathode", [800, 80], "R4.1", "R5.1")
        .wire("V1.2", [120, 240])
        .ground([120, 240])
        // Timing: RA1 and RB1 charge C1, DIS empties it through RB1.
        .wire("RA1.2", "RB1.1", "U1.dis")
        .wire("RB1.2", "C1.1")
        .wire("RB1.2", [300, 280], [300, 240], [300, 220], "U1.thr")
        .wire([300, 240], "U1.trig")
        .wire("C1.2", [240, 400])
        .ground([240, 400])
        .wire([340, 80], "U1.reset")
        .wire([400, 80], "U1.vcc")
        .wire("U1.gnd", [400, 320])
        .ground([400, 320])
        .wire("U1.ctrl", "CC1.1")
        .wire("CC1.2", [500, 340])
        .ground([500, 340])
        // Driver: Q1 pulls the coil down, D1 catches its kick.
        .wire("U1.out", "R3.1")
        .wire("R3.2", [620, 260], "Q1.base")
        .wire("Q1.emitter", [700, 320])
        .ground([700, 320])
        .wire("D1.anode", "Q1.collector")
        .wire("D1.anode", [760, 160], "K1.coil 1")
        .wire([800, 80], "K1.coil 2")
        .wire("K1.common", [780, 320])
        .ground([780, 320])
        .wire("K1.NO", [800, 320], [880, 320], "D2.cathode")
        .wire("K1.NC", [760, 360], [980, 360], "D3.cathode")
        .label("RB1.2", "cap", 2)
        .label([700, 200], "coil", 2)
        .probes("cap", "coil")
        .settings({ speed: 1, window: 3 })
        .done(),
  },
];
