/**
 * Oscillators and timers: the 555, relaxation and gate oscillators.
 * Add an example here and its simulation check in `tests/timers.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";
import { powered, rails, scope } from "./kit";

/**
 * A 555 astable `U<n>` at `at` on the vcc net: RA<n> from vcc to DIS, RB<n> on
 * to THR/TRIG, timing capacitor C<n>; f = 1 / (ln 2 · (RA + 2 RB) · C). With
 * `ctrlCap`, 10 nF CC<n> decouples CTRL, else the caller wires CTRL.
 */
function astable(
  s: Sketch,
  n: number,
  [x, y]: Pt,
  ra: number,
  rb: number,
  c: number,
  ctrlCap = true,
): Sketch {
  const [u, rA, rB, cT] = [`U${n}`, `RA${n}`, `RB${n}`, `C${n}`];
  s.add(u, "timer555", [x, y], { model: "NE555" })
    .add(rA, "resistor", [x - 140, y - 120], { rot: 1, params: { ohms: ra } })
    .add(rB, "resistor", [x - 140, y + 20], { rot: 1, params: { ohms: rb } })
    .add(cT, "capacitor", [x - 80, y + 140], { rot: 1, params: { farads: c } })
    .label(`${rA}.1`, "vcc")
    .label(`${u}.reset`, "vcc")
    .label(`${u}.vcc`, "vcc")
    .ground(`${u}.gnd`)
    .wire(`${rA}.2`, `${rB}.1`)
    .wire(`${rB}.1`, `${u}.dis`)
    .wire(`${rB}.2`, [x - 80, y + 60], [x - 80, y], `${u}.thr`)
    .wire([x - 80, y + 20], `${u}.trig`)
    .wire([x - 80, y + 60], `${cT}.1`)
    .ground(`${cT}.2`);
  if (ctrlCap)
    s.add(`CC${n}`, "capacitor", [x + 100, y + 60], { rot: 1, params: { farads: 10e-9 } })
      .wire(`${u}.ctrl`, `CC${n}.1`)
      .ground(`CC${n}.2`);
  return s;
}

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
    build: () =>
      new Sketch("astable-555.mcusim")
        .add("V1", "dcVoltage", [80, 260], { params: { volts: 9 } })
        .add("RA", "resistor", [260, 140], { rot: 1, params: { ohms: 1e3 } })
        .add("RB", "resistor", [260, 280], { rot: 1, params: { ohms: 10e3 } })
        .add("C1", "capacitor", [320, 400], { rot: 1, params: { farads: 47e-6 } })
        .add("U1", "timer555", [400, 260], { model: "NE555" })
        .add("C2", "capacitor", [500, 360], { rot: 1, params: { farads: 10e-9 } })
        .add("R3", "resistor", [560, 240], { params: { ohms: 470 } })
        .add("D1", "led", [640, 320], { rot: 1, model: "Red" })
        .wire("V1.1", [80, 100], "RA.1", [380, 100], [420, 100])
        .wire("U1.reset", [380, 100])
        .wire("U1.vcc", [420, 100])
        .wire("RA.2", "RB.1")
        .wire("RB.1", "U1.dis")
        .wire("RB.2", [320, 320], [320, 260], "U1.thr")
        .wire([320, 280], "U1.trig")
        .wire([320, 320], "C1.1")
        .wire("U1.ctrl", [500, 280], "C2.1")
        .wire("U1.out", "R3.1")
        .wire("R3.2", [640, 240], "D1.anode")
        .wire("V1.2", [80, 480], [320, 480], [400, 480], [500, 480], [640, 480], "D1.cathode")
        .wire("C1.2", [320, 480])
        .wire("U1.gnd", [400, 480])
        .wire("C2.2", [500, 480])
        .ground([180, 480])
        .label([320, 320], "cap")
        .settings({ speed: 1 })
        .done(),
  },
  {
    id: "opamp-relaxation-oscillator",
    title: "Op-amp relaxation oscillator",
    description:
      "A TL072 Schmitt trigger (two 10 kΩ, switching at about ±5.2 V) charges 100 nF through 10 kΩ back and forth: T = 2 RC ln 3, about 450 Hz. Watch the capacitor ramp between the two thresholds.",
    category: "Timers",
    keywords: "relaxation oscillator astable square wave opamp schmitt trigger rc tl072 hysteresis",
    level: "advanced",
    tags: ["opamp", "oscillator", "square"],
    build: () => {
      const s = new Sketch("opamp-relaxation-oscillator.mcusim")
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
      powered(s, "U1");
      scope(s, [720, 320], "cap").wire("U1.3", "OSC1.A");
      return rails(s, [840, 120]).done();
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
    build: () =>
      new Sketch("monostable-555.mcusim")
        .add("V1", "dcVoltage", [100, 300], { params: { volts: 9 } })
        .add("U1", "timer555", [400, 260], { model: "NE555" })
        .add("RT", "resistor", [260, 140], { rot: 1, params: { ohms: 100e3 } })
        .add("C1", "capacitor", [260, 320], { rot: 1, params: { farads: 10e-6 } })
        .add("R2", "resistor", [200, 400], { params: { ohms: 10e3 } })
        .add("SW1", "pushButton", [320, 460], { rot: 1 })
        .add("C2", "capacitor", [500, 320], { rot: 1, params: { farads: 10e-9 } })
        .add("R3", "resistor", [560, 240], { params: { ohms: 470 } })
        .add("D1", "led", [640, 300], { rot: 1, model: "Red" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("RT.1", "vcc")
        .label("U1.reset", "vcc")
        .label("U1.vcc", "vcc")
        .ground("U1.gnd")
        .wire("RT.2", "C1.1")
        .ground("C1.2")
        .wire([260, 240], "U1.dis")
        .wire([260, 260], "U1.thr")
        .wire("U1.trig", [320, 280], "SW1.1")
        .ground("SW1.2")
        .label("R2.1", "vcc")
        .wire("R2.2", [320, 400])
        .wire("U1.ctrl", "C2.1")
        .ground("C2.2")
        .wire("U1.out", "R3.1")
        .wire("R3.2", [640, 240], "D1.anode")
        .ground("D1.cathode")
        .settings({ speed: 1 })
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
    build: () => {
      const s = new Sketch("tone-555-buzzer.mcusim")
        .add("V1", "dcVoltage", [120, 300], { params: { volts: 9 } })
        .add("C2", "capacitor", [540, 240], { params: { farads: 10e-6 } })
        .add("BZ1", "buzzer", [620, 300], { rot: 1, model: "passive" })
        .add("FC1", "freqCounter", [560, 160], { params: { gate: 0.1 } })
        .label("V1.1", "vcc")
        .ground("V1.2");
      return astable(s, 1, [400, 260], 1e3, 6.8e3, 100e-9)
        .wire("U1.out", "C2.1")
        .wire("C2.2", [620, 240], "BZ1.1")
        .ground("BZ1.2")
        .wire([480, 240], [480, 160], "FC1.in")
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
    build: () => {
      const s = new Sketch("siren-555.mcusim")
        .add("V1", "dcVoltage", [120, 300], { params: { volts: 9 } })
        .add("R3", "resistor", [560, 240], { params: { ohms: 10e3 } })
        .add("C3", "capacitor", [1040, 320], { rot: 1, params: { farads: 47e-6 } })
        .add("C4", "capacitor", [1080, 240], { params: { farads: 10e-6 } })
        .add("BZ1", "buzzer", [1160, 300], { rot: 1, model: "passive" })
        .add("FC1", "freqCounter", [1080, 160], { params: { gate: 0.02 } })
        .label("V1.1", "vcc")
        .ground("V1.2");
      astable(s, 1, [400, 260], 10e3, 47e3, 10e-6);
      return astable(s, 2, [940, 260], 1e3, 4.7e3, 100e-9, false)
        .wire("U1.out", "R3.1")
        .wire("R3.2", [620, 240], [620, 480], [1100, 480], [1100, 280], "C3.1")
        .wire("C3.1", "U2.ctrl")
        .ground("C3.2")
        .wire("U2.out", "C4.1")
        .wire("C4.2", [1160, 240], "BZ1.1")
        .ground("BZ1.2")
        .wire([1020, 240], [1020, 160], "FC1.in")
        .settings({ speed: 0.2 })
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
    build: () =>
      new Sketch("ujt-oscillator.mcusim")
        .add("V1", "dcVoltage", [100, 300], { params: { volts: 12 } })
        .add("RE", "resistor", [300, 180], { rot: 1, params: { ohms: 47e3 } })
        .add("C1", "capacitor", [300, 360], { rot: 1, params: { farads: 1e-6 } })
        .add("Q1", "ujt", [400, 260])
        .add("R2", "resistor", [420, 140], { rot: 1, params: { ohms: 470 } })
        .add("R1", "resistor", [420, 380], { rot: 1, params: { ohms: 47 } })
        .add("OSC1", "scope", [600, 320])
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("RE.1", "vcc")
        .wire("RE.2", "C1.1")
        .ground("C1.2")
        .wire([300, 280], "Q1.emitter")
        .label("R2.1", "vcc")
        .wire("R2.2", "Q1.B2")
        .wire("Q1.B1", "R1.1")
        .ground("R1.2")
        .label([300, 280], "cap", 2)
        .label("OSC1.A", "cap")
        .wire([420, 320], "OSC1.B")
        .ground("OSC1.REF")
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
    build: () =>
      new Sketch("two-gate-oscillator.mcusim")
        .add("V1", "dcVoltage", [80, 420], { params: { volts: 5 } })
        .add("SW1", "switch", [160, 300])
        .add("R3", "resistor", [240, 380], { rot: 1, params: { ohms: 100e3 } })
        .add("U1", "gate", [300, 240], { model: "nand" })
        .add("U2", "gate", [440, 240], { model: "not" })
        .add("U3", "gate", [600, 320], { model: "not" })
        .add("R1", "resistor", [300, 160], { params: { ohms: 100e3 } })
        .add("C1", "capacitor", [360, 80], { params: { farads: 2.2e-6 } })
        .add("R2", "resistor", [700, 320], { params: { ohms: 330 } })
        .add("D1", "led", [780, 380], { rot: 1, model: "Green" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("SW1.1", "vcc")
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
        .settings({ speed: 1 })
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
    build: () =>
      new Sketch("vco-sweep.mcusim")
        .add("FG1", "funcGen", [240, 300], { params: { wave: 2, freq: 0.5, amplitude: 2.5, offset: 2.5 } })
        .add("U1", "vco", [400, 240], { params: { fmin: 200, fmax: 2000, vcc: 5 } })
        .add("FC1", "freqCounter", [580, 240], { params: { gate: 0.05 } })
        .add("OSC1", "scope", [640, 420])
        .wire("FG1.out", [240, 220], "U1.VIN")
        .ground("FG1.com")
        .wire("U1.OUT", "FC1.in")
        .wire([480, 240], [480, 360], "OSC1.A")
        .label([240, 220], "vin", 2)
        .label("OSC1.B", "vin")
        .ground("OSC1.REF")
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
    build: () => {
      const s = new Sketch("relay-flasher-555.mcusim")
        .add("V1", "dcVoltage", [120, 300], { params: { volts: 12 } })
        .add("R3", "resistor", [520, 240], { params: { ohms: 1e3 } })
        .add("Q1", "npn", [620, 240], { model: "2N2222A" })
        .add("D1", "diode", [640, 120], { rot: 3, model: "1N4148" })
        .add("K1", "relay", [760, 120])
        .add("R4", "resistor", [880, 140], { rot: 1, params: { ohms: 1e3 } })
        .add("D2", "led", [880, 240], { rot: 1, model: "Green" })
        .add("R5", "resistor", [960, 140], { rot: 1, params: { ohms: 1e3 } })
        .add("D3", "led", [960, 240], { rot: 1, model: "Red" })
        .label("V1.1", "vcc")
        .ground("V1.2");
      return astable(s, 1, [400, 260], 10e3, 68e3, 10e-6)
        .wire("U1.out", "R3.1")
        .wire("R3.2", "Q1.base")
        .ground("Q1.emitter")
        .wire("D1.anode", "Q1.collector")
        .wire("Q1.collector", [720, 200], "K1.2")
        .wire("D1.cathode", "K1.1")
        .label("D1.cathode", "vcc")
        .wire("K1.3", [820, 200])
        .label([820, 200], "vcc", 1)
        .wire("K1.5", [880, 80], "R4.1")
        .wire("R4.2", "D2.anode")
        .ground("D2.cathode")
        .wire("K1.4", [800, 40], [960, 40], "R5.1")
        .wire("R5.2", "D3.anode")
        .ground("D3.cathode")
        .settings({ speed: 1 })
        .done();
    },
  },
];
