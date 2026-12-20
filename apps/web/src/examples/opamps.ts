/**
 * Op-amp amplifiers, filters, comparators and their relatives.
 * Add an example here and its simulation check in `tests/opamps.sim.test.ts`.
 */
import type { Example } from "./types";
import { Sketch } from "./build";
import { powered, rails } from "./kit";

/** Why the op-amp examples whose feedback runs over the top keep their supplies on labels. */
const LOOP_OVER_SUPPLY = "the feedback loop over the op-amp encloses V+; a rail wire would cross it";

export const OP_AMPS: Example[] = [
  {
    id: "opamp-inverting",
    title: "Op-amp inverting amplifier",
    description:
      "A TL072 on ±12 V with 10 kΩ in and 100 kΩ feedback: gain −10, so a 0.5 V sine comes out at 5 V, inverted.",
    category: "Op amps",
    keywords: "operational amplifier opamp gain feedback inverting tl072 split supply",
    level: "intermediate",
    tags: ["opamp", "gain", "feedback"],
    supplyLabels: LOOP_OVER_SUPPLY,
    caption: [
      "RIN and RF set the gain to −RF / RIN = −10.",
      "The 0.5 V sine comes out ten times larger and upside down.",
    ],
    build: () =>
      new Sketch("opamp-inverting.mcusim")
        .add("U1", "opamp", [400, 200], { model: "TL072" })
        .add("RIN", "resistor", [280, 180], { params: { ohms: 10e3 } })
        .add("RF", "resistor", [400, 100], { params: { ohms: 100e3 } })
        .add("FG1", "funcGen", [160, 240], { params: { freq: 1e3, amplitude: 0.5 } })
        .add("V2", "dcVoltage", [20, 160], { params: { volts: 12 } })
        .add("V3", "dcVoltage", [20, 280], { params: { volts: 12 } })
        .wire("FG1.out", [160, 180], "RIN.1")
        .wire("RIN.2", "U1.2")
        .wire([340, 180], [340, 100], "RF.1")
        .wire("U1.3", [480, 200], [480, 100], "RF.2")
        .wire("U1.1", [340, 220], [340, 260])
        .ground([340, 260])
        .ground("FG1.com")
        .label("U1.4", "vcc")
        .label("U1.5", "vee")
        .label("V2.1", "vcc")
        .label("V3.2", "vee")
        .wire("V2.2", "V3.1")
        .wire([20, 220], [80, 220])
        .ground([80, 220])
        .label([160, 180], "in", 3)
        .label([480, 200], "out")
        .probes("in", "out")
        .done(),
  },
  {
    id: "schmitt-trigger",
    title: "Comparator with hysteresis",
    description:
      "An LM393 Schmitt trigger: 100 kΩ positive feedback splits the switching point into 2.62 V rising and 2.38 V falling, so a slow or noisy triangle gives clean edges.",
    category: "Op amps",
    keywords: "schmitt trigger comparator lm393 hysteresis threshold open collector pull-up",
    level: "intermediate",
    tags: ["comparator", "hysteresis", "lm393"],
    caption: [
      "R2 feeds part of the output back, so U1 switches at 2.62 V rising and 2.38 V falling.",
      "A slow triangle in gives clean, fast edges out.",
    ],
    build: () =>
      new Sketch("schmitt-trigger.mcusim")
        .add("V1", "dcVoltage", [80, 280], { params: { volts: 5 } })
        .add("R3", "resistor", [160, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("FG1", "funcGen", [220, 260], { params: { wave: 2, freq: 1e3, amplitude: 1, offset: 2.5 } })
        .add("U1", "comparator", [480, 240], { model: "LM393" })
        .add("R4", "resistor", [420, 460], { rot: 1, params: { ohms: 10e3 } })
        .add("R2", "resistor", [480, 360], { params: { ohms: 100e3 } })
        .add("R1", "resistor", [560, 160], { rot: 1, params: { ohms: 1e3 } })
        .wire("V1.1", [80, 100], [160, 100], [480, 100], [560, 100], "R1.1")
        .wire([160, 100], "R3.1")
        .wire("U1.4", [480, 100])
        .ground("V1.2")
        .wire("FG1.out", "U1.2")
        .ground("FG1.com")
        // R3 reaches the + input round FG1, so it does not cross the input wire.
        .wire("R3.2", [160, 400], [420, 400])
        .wire("U1.1", [420, 260], "R4.1")
        .wire("R2.1", [420, 360])
        .ground("R4.2")
        .ground("U1.5")
        .wire("R1.2", [560, 240])
        .wire("U1.3", [560, 240], [560, 360], "R2.2")
        .wire([560, 240], [640, 240])
        .label([300, 220], "in", 3)
        .label([640, 240], "out")
        .probes("in", "out")
        .done(),
  },
  {
    id: "opamp-non-inverting",
    title: "Op-amp non-inverting amplifier",
    description:
      "Gain 1 + RF / RG = 1 + 47k / 10k = 5.7: a 0.5 V sine comes out at 2.85 V, in phase with the input. Change RF and watch the scope.",
    category: "Op amps",
    keywords: "operational amplifier opamp gain feedback non-inverting tl072 high input impedance",
    level: "basic",
    tags: ["opamp", "gain", "feedback"],
    supplyLabels: LOOP_OVER_SUPPLY,
    caption: [
      "RF and RG set the gain to 1 + RF / RG = 5.7, with the output in phase.",
      "Change RF and watch the scope.",
    ],
    build: () => {
      const s = new Sketch("opamp-non-inverting.mcusim")
        .add("U1", "opamp", [400, 220], { model: "TL072" })
        .add("RG", "resistor", [280, 200], { params: { ohms: 10e3 } })
        .add("RF", "resistor", [400, 120], { params: { ohms: 47e3 } })
        .add("FG1", "funcGen", [300, 340], { params: { freq: 1e3, amplitude: 0.5 } })
        .wire("FG1.out", [300, 240], "U1.1")
        .wire("U1.2", "RG.2")
        .wire("RG.1", [220, 200], [220, 220])
        .ground([220, 220])
        .wire([340, 200], [340, 120], "RF.1")
        .wire("RF.2", [480, 120], [480, 220])
        .ground("FG1.com")
        .label([300, 240], "in", 2);
      powered(s, "U1");
      s.wire("U1.3", [480, 220]).label([480, 220], "out", 0).probes("out", "in");
      return rails(s, [100, 120]).done();
    },
  },
  {
    id: "voltage-follower",
    title: "Voltage follower (buffer)",
    description:
      "Two identical 100k / 100k dividers feed 1 kΩ loads. Wired straight, the load drags 6 V down to 0.12 V; through a TL072 follower it gets the full 6 V.",
    category: "Op amps",
    keywords: "voltage follower buffer unity gain loading output impedance opamp tl072 divider",
    level: "basic",
    tags: ["opamp", "buffer", "loading"],
    supplyLabels: "the follower's feedback loop encloses V+, so U1 takes vcc by label",
    caption: [
      "Wired straight, the 1 kΩ load drags the 100k / 100k divider down to 0.12 V.",
      "Through the follower U1 the same load gets the full 6 V.",
    ],
    build: () => {
      const s = new Sketch("voltage-follower.mcusim")
        .add("V1", "dcVoltage", [80, 260], { params: { volts: 12 } })
        .add("R1", "resistor", [200, 180], { rot: 1, params: { ohms: 100e3 } })
        .add("R2", "resistor", [200, 300], { rot: 1, params: { ohms: 100e3 } })
        .add("RL1", "resistor", [280, 300], { rot: 1, params: { ohms: 1e3 } })
        .add("VM1", "voltmeter", [360, 300], { rot: 1 })
        .add("R3", "resistor", [460, 180], { rot: 1, params: { ohms: 100e3 } })
        .add("R4", "resistor", [460, 300], { rot: 1, params: { ohms: 100e3 } })
        .add("U1", "opamp", [580, 220], { model: "TL072" })
        .add("RL2", "resistor", [700, 300], { rot: 1, params: { ohms: 1e3 } })
        .add("VM2", "voltmeter", [780, 300], { rot: 1 })
        .wire("V1.1", [80, 60], [200, 60], [460, 60])
        .wire([200, 60], "R1.1")
        .wire([460, 60], "R3.1")
        .label([460, 60], "vcc", 0)
        .ground("V1.2")
        .wire("R1.2", "R2.1")
        .wire([200, 240], [280, 240], "RL1.1")
        .wire([280, 240], [360, 240], "VM1.1")
        .wire("R3.2", "R4.1")
        .wire([460, 240], "U1.1")
        .wire("U1.2", [520, 200], [520, 100], [640, 100], [640, 220])
        .wire("U1.3", [700, 220], "RL2.1")
        .wire([700, 220], [780, 220], "VM2.1")
        .label("U1.4", "vcc")
        .ground("U1.5")
        .label([320, 240], "direct", 3)
        .label([740, 220], "buffered", 3)
        .probes("direct", "buffered");
      for (const id of ["R2", "RL1", "VM1", "R4", "RL2", "VM2"]) s.ground(`${id}.2`);
      return s.done();
    },
  },
  {
    id: "summing-amplifier",
    title: "Summing amplifier",
    description:
      "Out = −RF · (V1 / R1 + V2 / R2): 2 V DC through 10 kΩ plus a 1 V sine through 20 kΩ gives a 0.5 V sine riding on −2 V. Change either input and watch the sum move.",
    category: "Op amps",
    keywords: "summing amplifier adder mixer inverting opamp tl072 weighted sum audio mixer",
    level: "intermediate",
    tags: ["opamp", "adder", "mixer"],
    supplyLabels: LOOP_OVER_SUPPLY,
    caption: [
      "U1 adds the two inputs, each weighted by RF over its own resistor.",
      "Out = −(2 V + half the sine): a small sine riding on −2 V.",
    ],
    build: () => {
      const s = new Sketch("summing-amplifier.mcusim")
        .add("U1", "opamp", [440, 240], { model: "TL072" })
        .add("V1", "dcVoltage", [120, 180], { params: { volts: 2 } })
        .add("FG1", "funcGen", [200, 300], { params: { freq: 500, amplitude: 1 } })
        .add("R1", "resistor", [280, 140], { params: { ohms: 10e3 } })
        .add("R2", "resistor", [280, 220], { params: { ohms: 20e3 } })
        .add("RF", "resistor", [440, 80], { params: { ohms: 10e3 } })
        .wire("V1.1", "R1.1")
        .ground("V1.2")
        .wire("FG1.out", [200, 220], "R2.1")
        .ground("FG1.com")
        .wire("R2.2", "U1.2")
        .wire("R1.2", [360, 140], [360, 220])
        .wire([360, 140], [360, 80], "RF.1")
        .wire("RF.2", [520, 80], [520, 240])
        .wire("U1.1", [380, 260])
        .ground([380, 260])
        .label([200, 220], "in", 2);
      powered(s, "U1");
      s.wire("U1.3", [520, 240]).label([520, 240], "out", 0).probes("out", "in");
      return rails(s, [0, 120]).done();
    },
  },
  {
    id: "difference-amplifier",
    title: "Difference amplifier",
    description:
      "Out = 100k / 10k · (V2 − V1): 2.2 V and 2.0 V give 2.0 V. Raise both inputs by the same amount and the output stays put: only the difference is amplified.",
    category: "Op amps",
    keywords: "difference amplifier differential subtractor common mode rejection opamp tl072",
    level: "intermediate",
    tags: ["opamp", "differential", "cmrr"],
    supplyLabels: LOOP_OVER_SUPPLY,
    caption: [
      "Out = 10 × (V2 − V1): inputs 0.2 V apart give 2 V.",
      "Raise both inputs by the same amount and the output does not move.",
    ],
    build: () => {
      const s = new Sketch("difference-amplifier.mcusim")
        .add("U1", "opamp", [440, 240], { model: "TL072" })
        .add("V1", "dcVoltage", [120, 260], { params: { volts: 2 } })
        .add("V2", "dcVoltage", [220, 320], { params: { volts: 2.2 } })
        .add("R1", "resistor", [320, 220], { params: { ohms: 10e3 } })
        .add("R2", "resistor", [440, 140], { params: { ohms: 100e3 } })
        .add("R3", "resistor", [320, 260], { params: { ohms: 10e3 } })
        .add("R4", "resistor", [380, 340], { rot: 1, params: { ohms: 100e3 } })
        .add("VM1", "voltmeter", [600, 300], { rot: 1 })
        .wire("V1.1", "R1.1")
        .ground("V1.2")
        .wire("V2.1", [220, 260], "R3.1")
        .ground("V2.2")
        .wire("R1.2", "U1.2")
        .wire([380, 220], [380, 140], "R2.1")
        .wire("R2.2", [520, 140], [520, 240])
        .wire("R3.2", "U1.1")
        .wire([380, 260], "R4.1")
        .ground("R4.2")
        .wire("U1.3", [600, 240], "VM1.1")
        .ground("VM1.2")
        .label([560, 240], "out", 3)
        .probes("out");
      powered(s, "U1");
      return rails(s, [0, 100]).done();
    },
  },
  {
    id: "opamp-integrator",
    title: "Op-amp integrator",
    description:
      "A ±1 V, 500 Hz square into 10 kΩ and 100 nF ramps the output at 1 V per ms, a 1 V peak-to-peak triangle. The 1 MΩ across the capacitor stops drift to a rail and slowly pulls the triangle to centre.",
    category: "Op amps",
    keywords: "integrator opamp capacitor ramp triangle square wave miller tl072 drift",
    level: "advanced",
    tags: ["opamp", "integrator", "triangle"],
    supplyLabels: LOOP_OVER_SUPPLY,
    caption: [
      "R1 and C1 turn the square wave into a triangle, ramping 1 V per ms.",
      "RB keeps the output from drifting to a rail.",
    ],
    build: () => {
      const s = new Sketch("opamp-integrator.mcusim")
        .add("U1", "opamp", [440, 240], { model: "TL072" })
        .add("FG1", "funcGen", [200, 300], { params: { wave: 1, freq: 500, amplitude: 1 } })
        .add("R1", "resistor", [320, 220], { params: { ohms: 10e3 } })
        .add("C1", "capacitor", [440, 140], { params: { farads: 100e-9 } })
        .add("RB", "resistor", [440, 80], { params: { ohms: 1e6 } })
        .wire("FG1.out", [200, 220], "R1.1")
        .ground("FG1.com")
        .wire("R1.2", "U1.2")
        .wire([380, 220], [380, 140], "C1.1")
        .wire([380, 140], [380, 80], "RB.1")
        .wire("RB.2", [520, 80], [520, 240])
        .wire("C1.2", [520, 140])
        .wire("U1.1", [380, 260])
        .ground([380, 260])
        .label([200, 220], "in", 2)
        .settings({ window: 10e-3, start: "zero" });
      powered(s, "U1");
      s.wire("U1.3", [520, 240]).label([520, 240], "out", 0).probes("out", "in");
      return rails(s, [60, 120]).done();
    },
  },
  {
    id: "sallen-key-lowpass",
    title: "Active low-pass filter (Sallen-Key)",
    description:
      "A unity-gain Sallen-Key with 10 kΩ, 10 kΩ, 22 nF and 10 nF: flat below about 1 kHz, falling 40 dB per decade above. Set the generator to 100 Hz, 1 kHz and 10 kHz and compare.",
    category: "Op amps",
    keywords: "active filter low pass sallen key second order butterworth cutoff opamp tl072",
    level: "intermediate",
    tags: ["opamp", "filter", "low-pass"],
    supplyLabels: LOOP_OVER_SUPPLY,
    caption: [
      "Two RC stages with feedback through C1: flat below about 1 kHz, then falling fast.",
      "Set FG1 to 100 Hz, 1 kHz and 10 kHz and compare the output with the input.",
    ],
    build: () => {
      const s = new Sketch("sallen-key-lowpass.mcusim")
        .add("U1", "opamp", [520, 240], { model: "TL072" })
        .add("FG1", "funcGen", [160, 320], { params: { freq: 1e3, amplitude: 1 } })
        .add("R1", "resistor", [280, 260], { params: { ohms: 10e3 } })
        .add("R2", "resistor", [400, 260], { params: { ohms: 10e3 } })
        .add("C1", "capacitor", [440, 120], { params: { farads: 22e-9 } })
        .add("C2", "capacitor", [460, 320], { rot: 1, params: { farads: 10e-9 } })
        .wire("FG1.out", [160, 260], "R1.1")
        .ground("FG1.com")
        .wire("R1.2", "R2.1")
        .wire("R2.2", "U1.1")
        .wire([460, 260], "C2.1")
        .ground("C2.2")
        .wire([340, 260], [340, 120], "C1.1")
        .wire("C1.2", [600, 120], [600, 240])
        .wire("U1.2", [460, 220], [460, 140], [600, 140])
        .label([160, 260], "in", 2);
      powered(s, "U1");
      s.wire("U1.3", [600, 240]).label([600, 240], "out", 0).probes("out", "in");
      return rails(s, [40, 120]).settings({ speed: 0.01 }).done();
    },
  },
  {
    id: "comparator-led",
    title: "Comparator turns on an LED",
    description:
      "An LM393 compares the potentiometer with a 2.5 V reference. Drag the wiper past half way: the output pulls low and the LED lights.",
    category: "Op amps",
    keywords: "comparator lm393 threshold reference open collector led potentiometer level detector",
    level: "basic",
    tags: ["comparator", "threshold", "led"],
    caption: [
      "U1 compares RV1's wiper (in) with the 2.5 V reference that R1 and R2 make (ref).",
      "Drag the wiper past half way: the output pulls low and D1 lights.",
    ],
    build: () =>
      new Sketch("comparator-led.mcusim")
        .add("V1", "dcVoltage", [80, 320], { params: { volts: 5 } })
        .add("R1", "resistor", [160, 240], { rot: 1, params: { ohms: 10e3 } })
        .add("R2", "resistor", [160, 360], { rot: 1, params: { ohms: 10e3 } })
        // Upright: end 2 up to the rail, end 1 down to ground, the wiper hooked under to U1.
        .add("RV1", "potentiometer", [300, 180], { rot: 3, params: { ohms: 10e3, position: 0.3 } })
        .add("U1", "comparator", [440, 280], { model: "LM393" })
        .add("R3", "resistor", [520, 140], { rot: 1, params: { ohms: 330 } })
        .add("D1", "led", [520, 240], { rot: 1, model: "Red" })
        .wire("V1.1", [80, 100], [160, 100], [300, 100], [440, 100], [520, 100], "R3.1")
        .wire([160, 100], "R1.1")
        .wire([300, 100], "RV1.3")
        .wire("U1.4", [440, 100])
        .ground("V1.2")
        .wire("R1.2", "R2.1")
        .ground("R2.2")
        .wire([160, 300], "U1.1")
        .ground("RV1.1")
        .wire("RV1.2", [220, 180], [220, 260], "U1.2")
        .ground("U1.5")
        .wire("R3.2", "D1.anode")
        .wire("U1.3", "D1.cathode")
        .label([360, 260], "in", 3)
        .label([360, 300], "ref", 1)
        .probes("in", "ref")
        .done(),
  },
  {
    id: "bridge-in-amp",
    title: "Sensor bridge and instrumentation amplifier",
    description:
      "A thermistor bridge balances at 25 °C. An INA128 with RG = 10 kΩ (gain 6) amplifies only the difference between the two arms: 1.63 V at 30 °C. Drag the temperature.",
    category: "Op amps",
    keywords: "instrumentation amplifier in-amp ina128 wheatstone bridge ntc thermistor differential gain",
    level: "advanced",
    tags: ["in-amp", "bridge", "sensor"],
    caption: [
      "R1, R2, R3 and TH1 form a bridge that balances at 25 °C.",
      "U1 amplifies only the difference a − b, six times: drag TH1's temperature.",
    ],
    build: () => {
      const s = new Sketch("bridge-in-amp.mcusim")
        .add("VP", "dcVoltage", [0, 160], { params: { volts: 12 } })
        .add("VN", "dcVoltage", [0, 280], { params: { volts: 12 } })
        .add("V1", "dcVoltage", [100, 260], { params: { volts: 5 } })
        .add("R1", "resistor", [220, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("R2", "resistor", [220, 300], { rot: 1, params: { ohms: 10e3 } })
        .add("R3", "resistor", [340, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("TH1", "ntc", [340, 300], { rot: 1, params: { temp: 30 } })
        .add("U1", "inAmp", [600, 260], { model: "INA128" })
        .add("RG", "resistor", [460, 260], { rot: 1, params: { ohms: 10e3 } })
        .add("VM1", "voltmeter", [760, 300], { rot: 1 })
        .wire("V1.1", [100, 100], [340, 100], "R3.1")
        .wire([220, 100], "R1.1")
        .wire("V1.2", [100, 380], [340, 380], "TH1.2")
        .wire("R2.2", [220, 380])
        .ground([100, 380])
        .wire("R1.2", "R2.1")
        .wire("R3.2", "TH1.1")
        .wire([220, 240], [260, 240])
        .label([260, 240], "a")
        .wire([340, 240], [380, 240])
        .label([380, 240], "b")
        .label("U1.2", "a")
        .label("U1.1", "b")
        .wire("U1.3", "RG.1")
        .wire("U1.4", "RG.2")
        .wire("U1.6", [620, 320], [660, 320])
        .ground([660, 320])
        // ±12 V for U1: the positive rail along the top, the negative one along the bottom.
        .wire("VP.1", [0, 60], [600, 60], "U1.7")
        .wire("VN.2", [0, 440], [600, 440], "U1.8")
        .wire("VP.2", "VN.1")
        .wire([0, 220], [40, 220])
        .ground([40, 220])
        .wire("U1.5", "VM1.1")
        .ground("VM1.2")
        .label([720, 260], "out", 3)
        .probes("b", "out");
      return s.done();
    },
  },
  {
    id: "precision-rectifier",
    title: "Precision half-wave rectifier",
    description:
      "A 0.3 V sine is far below a diode's 0.6 V drop, yet with the diodes inside the TL072's feedback loop the negative half-waves come out flipped and full size, 0.3 V.",
    category: "Op amps",
    keywords: "precision rectifier superdiode ideal diode half wave opamp tl072 1n4148 small signal",
    level: "advanced",
    tags: ["opamp", "rectifier", "diode"],
    supplyLabels: LOOP_OVER_SUPPLY,
    caption: [
      "D1 and D2 sit inside U1's feedback loop, so their 0.6 V drop does not count.",
      "Negative half-waves come out flipped and full size; positive ones are blocked.",
    ],
    build: () => {
      const s = new Sketch("precision-rectifier.mcusim")
        .add("U1", "opamp", [440, 260], { model: "TL072" })
        .add("FG1", "funcGen", [200, 320], { params: { freq: 1e3, amplitude: 0.3 } })
        .add("R1", "resistor", [320, 240], { params: { ohms: 10e3 } })
        .add("D1", "diode", [440, 160], { model: "1N4148" })
        .add("R2", "resistor", [480, 100], { params: { ohms: 10e3 } })
        .add("D2", "diode", [560, 260], { model: "1N4148" })
        .wire("FG1.out", [200, 240], "R1.1")
        .ground("FG1.com")
        .wire("R1.2", "U1.2")
        .wire([380, 240], [380, 160], "D1.anode")
        .wire([380, 160], [380, 100], "R2.1")
        .wire("D1.cathode", [500, 160], [500, 260])
        .wire("U1.3", "D2.anode")
        .wire("R2.2", [640, 100], [640, 260])
        .wire("U1.1", [380, 280])
        .ground([380, 280])
        .label([200, 240], "in", 2);
      powered(s, "U1");
      s.wire("D2.cathode", [640, 260]).label([640, 260], "out", 0).probes("out", "in");
      return rails(s, [60, 120]).done();
    },
  },
];
