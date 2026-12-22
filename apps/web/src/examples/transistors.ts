/**
 * BJTs, MOSFETs, JFETs and thyristors as switches and amplifiers.
 * Add an example here and its simulation check in `tests/transistors.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { PartKind } from "@/parts/registry";
import type { Example } from "./types";
import { Sketch } from "./build";

/** The supply rail's height in every example here. */
const RAIL = 100;

/** V1 at the left with the supply rail along the top through `taps`, left to right. */
function supplied(file: string, volts: number, ...taps: Pt[]): Sketch {
  return new Sketch(file)
    .add("V1", "dcVoltage", [160, 260], { params: { volts } })
    .wire("V1.1", [160, RAIL], ...taps)
    .ground("V1.2");
}

/** Wires each pin straight up to the supply rail. */
const toRail = (sketch: Sketch, ...pins: string[]) =>
  pins.reduce((t, pin) => t.wire(pin, [t.pin(pin)[0], RAIL]), sketch);

interface LowSide {
  volts: number;
  input: "switch" | "pushButton";
  /** Base or gate resistor, and the optional pull-down behind it (Ω). */
  rIn: number;
  pull?: number;
  q: [PartKind, string];
  led: string;
  rLed: number;
}

/**
 * A low-side switch: S1 from the rail through R1 into Q1's base or gate, R2
 * pulling it down, and an LED with R3 from the rail into the collector or drain.
 */
function lowSide(file: string, d: LowSide): Sketch {
  const sketch = supplied(file, d.volts, [260, RAIL], [500, RAIL])
    .add("S1", d.input, [260, 220], { rot: 1 })
    .add("R1", "resistor", [340, 360], { params: { ohms: d.rIn } })
    .add("Q1", d.q[0], [480, 360], { model: d.q[1] })
    .add("R3", "resistor", [500, 160], { rot: 1, params: { ohms: d.rLed } })
    .add("LED1", "led", [500, 260], { rot: 1, model: d.led })
    .wire("S1.2", [260, 360], "R1.1")
    .wire("R1.2", "Q1.2")
    .ground("Q1.3")
    .wire("R3.2", "LED1.anode")
    .wire("LED1.cathode", "Q1.1");
  toRail(sketch, "S1.1", "R3.1");
  if (d.pull)
    sketch
      .add("R2", "resistor", [400, 420], { rot: 1, params: { ohms: d.pull } })
      .wire([400, 360], "R2.1")
      .ground("R2.2");
  return sketch.probes("Q1.2", "Q1.1");
}

export const TRANSISTORS: Example[] = [
  {
    id: "npn-led-driver",
    title: "NPN transistor as a switch",
    description:
      "Close S1: about 0.4 mA into the base of a 2N2222A switches 9 mA through the LED. Open it and R2 holds the base at 0 V, so the transistor and the LED are off.",
    category: "Transistors",
    keywords: "npn bjt transistor switch low side led driver base resistor saturation",
    level: "basic",
    tags: ["bjt", "switch", "led"],
    caption: [
      "A small base current through R1 lets Q1 sink the LED's much larger current.",
      "Open S1 and R2 holds the base at 0 V.",
    ],
    build: () =>
      lowSide("npn-led-driver.mcusim", {
        volts: 5,
        input: "switch",
        rIn: 10e3,
        pull: 100e3,
        q: ["npn", "2N2222A"],
        led: "Red",
        rLed: 330,
      }).done(),
  },
  {
    id: "pnp-high-side-switch",
    title: "PNP transistor as a high-side switch",
    description:
      "A 2N3906 sits between the supply and the load. Close S1 to pull its base low and the LED lights; open it and R2 pulls the base up to the emitter, so it turns off.",
    category: "Transistors",
    keywords: "pnp bjt transistor high side switch source load 2n3906 led",
    level: "basic",
    tags: ["bjt", "pnp", "switch"],
    caption: [
      "S1 pulls Q1's base low through R1 and the PNP feeds the LED from the rail.",
      "Open S1 and R2 lifts the base to the emitter: Q1 turns off.",
    ],
    build: () => {
      const sketch = supplied("pnp-high-side-switch.mcusim", 5, [300, RAIL], [400, RAIL])
        .add("Q1", "pnp", [320, 200], { rot: 2, model: "2N3906" })
        .add("R2", "resistor", [400, 160], { rot: 1, params: { ohms: 47e3 } })
        .add("R1", "resistor", [480, 200], { params: { ohms: 10e3 } })
        .add("S1", "switch", [560, 260], { rot: 1 })
        .add("R3", "resistor", [300, 300], { rot: 1, params: { ohms: 330 } })
        .add("LED1", "led", [300, 400], { rot: 1, model: "Green" })
        .wire("Q1.base", "R2.2", "R1.1")
        .wire("R1.2", [560, 200], "S1.1")
        .ground("S1.2")
        .wire("Q1.collector", "R3.1")
        .wire("R3.2", "LED1.anode")
        .ground("LED1.cathode");
      return toRail(sketch, "Q1.emitter", "R2.1").probes("Q1.base", "Q1.collector").done();
    },
  },
  {
    id: "common-emitter",
    title: "Common-emitter amplifier",
    description:
      "A 2N3904 biased by a 47k / 10k divider amplifies a 100 mV, 1 kHz sine about 4.5 times (set by RC / RE) and inverts it.",
    category: "Transistors",
    keywords: "bjt transistor npn gain bias coupling capacitor small signal oscilloscope",
    level: "intermediate",
    tags: ["bjt", "amplifier", "bias"],
    caption: [
      "R1 and R2 bias the base; RC / RE sets a gain of about 4.5.",
      "The output is bigger than the input and upside down.",
    ],
    build: () => {
      const sketch = supplied("common-emitter.mcusim", 12, [420, RAIL], [520, RAIL])
        .add("FG1", "funcGen", [260, 340], { params: { freq: 1e3, amplitude: 0.1 } })
        .add("C1", "capacitor", [340, 260], { params: { farads: 1e-6 } })
        .add("R1", "resistor", [420, 180], { rot: 1, params: { ohms: 47e3 } })
        .add("R2", "resistor", [420, 340], { rot: 1, params: { ohms: 10e3 } })
        .add("Q1", "npn", [500, 260], { model: "2N3904" })
        .add("RC", "resistor", [520, 160], { rot: 1, params: { ohms: 4.7e3 } })
        .add("RE", "resistor", [520, 360], { rot: 1, params: { ohms: 1e3 } })
        .add("C2", "capacitor", [620, 220], { params: { farads: 1e-6 } })
        .add("RL", "resistor", [700, 300], { rot: 1, params: { ohms: 100e3 } })
        .wire("FG1.out", [260, 260], "C1.1")
        .ground("FG1.com")
        .wire("C1.2", [420, 260], "Q1.base")
        .wire("R1.2", [420, 260], "R2.1")
        .ground("R2.2")
        .wire("RC.2", "Q1.collector", "C2.1")
        .wire("Q1.emitter", "RE.1")
        .ground("RE.2")
        .wire("C2.2", [700, 220], "RL.1")
        .ground("RL.2")
        .label([260, 260], "in", 3)
        .label([700, 220], "out", 3);
      return toRail(sketch, "R1.1", "RC.1").probes("in", "out").done();
    },
  },
  {
    id: "emitter-follower",
    title: "Emitter follower (common collector)",
    description:
      "The emitter of a 2N3904 follows its base 0.65 V lower, so a 1 V, 1 kHz sine comes out at almost the same size (gain about 0.98) and in phase, now able to drive a 1 kΩ load.",
    category: "Transistors",
    keywords: "emitter follower common collector buffer bjt unity gain impedance",
    level: "intermediate",
    tags: ["bjt", "buffer", "amplifier"],
    caption: [
      "The emitter follows the base 0.65 V lower: gain just under 1, in phase.",
      "Q1 supplies the current, so the 1 kΩ load hardly loads the source.",
    ],
    build: () => {
      const sketch = supplied("emitter-follower.mcusim", 12, [420, RAIL], [520, RAIL])
        .add("FG1", "funcGen", [260, 340], { params: { freq: 1e3, amplitude: 1 } })
        .add("C1", "capacitor", [340, 260], { params: { farads: 10e-6 } })
        .add("R1", "resistor", [420, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("R2", "resistor", [420, 340], { rot: 1, params: { ohms: 10e3 } })
        .add("Q1", "npn", [500, 260], { model: "2N3904" })
        .add("RE", "resistor", [520, 380], { rot: 1, params: { ohms: 1e3 } })
        .add("C2", "capacitor", [620, 300], { params: { farads: 10e-6 } })
        .add("RL", "resistor", [700, 380], { rot: 1, params: { ohms: 1e3 } })
        .wire("FG1.out", [260, 260], "C1.1")
        .ground("FG1.com")
        .wire("C1.2", [420, 260], "Q1.base")
        .wire("R1.2", [420, 260], "R2.1")
        .ground("R2.2")
        .wire("Q1.emitter", "RE.1")
        .ground("RE.2")
        .wire("Q1.emitter", "C2.1")
        .wire("C2.2", [700, 300], "RL.1")
        .ground("RL.2")
        .label([260, 260], "in", 3)
        .label([700, 300], "out", 3);
      return toRail(sketch, "R1.1", "Q1.collector").probes("in", "out").settings({ window: 3e-3 }).done();
    },
  },
  {
    id: "darlington-touch-switch",
    title: "Darlington touch switch",
    description:
      "Hold S1, a finger bridging the touch plate through about 1 MΩ of skin: some 7 µA reaches the BC517 Darlington, and its gain of tens of thousands lights the LED with 14 mA. R2 keeps it off when nobody touches.",
    category: "Transistors",
    keywords: "darlington touch switch bc517 high gain sensor finger skin resistance",
    level: "intermediate",
    tags: ["darlington", "bjt", "touch"],
    caption: [
      "Hold S1: a few µA through the 1 MΩ skin are enough for the Darlington's huge gain.",
      "R2 keeps the base low when nobody touches.",
    ],
    build: () =>
      lowSide("darlington-touch-switch.mcusim", {
        volts: 9,
        input: "pushButton",
        rIn: 1e6,
        pull: 1e6,
        q: ["darlington", "BC517"],
        led: "Yellow",
        rLed: 470,
      })
        .note([180, 520], "S1 + R1: a finger on the touch plate", { size: 14, color: "grey" })
        .done(),
  },
  {
    id: "current-mirror",
    title: "BJT current mirror",
    description:
      "Q1 turns the 1.1 mA that R1 sets into a base voltage, and the matched Q2 copies that current into the load. Turn RV1 from 2 kΩ to 8 kΩ: AM2 moves by under 10 %, where a resistor alone would change fourfold.",
    category: "Transistors",
    keywords: "current mirror matched transistors current source early effect bjt",
    level: "advanced",
    tags: ["bjt", "current-src", "mirror"],
    caption: [
      "R1 sets the current in Q1; the matched Q2 copies it into RV1.",
      "Turn RV1 and AM2 barely moves.",
    ],
    build: () => {
      const sketch = supplied("current-mirror.mcusim", 12, [280, RAIL], [480, RAIL])
        .add("R1", "resistor", [280, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("AM1", "ammeter", [280, 280], { rot: 1 })
        .add("Q1", "npn", [260, 400], { model: "2N3904" })
        .add("RV1", "potentiometer", [480, 180], { rot: 1 })
        .add("AM2", "ammeter", [480, 300], { rot: 1 })
        .add("Q2", "npn", [460, 400], { model: "2N3904" })
        .wire("R1.2", "AM1.1")
        .wire("AM1.2", [280, 340], "Q1.collector")
        .wire("Q1.base", [220, 340], [280, 340])
        .wire([280, 340], [360, 340], [360, 400], "Q2.base")
        .ground("Q1.emitter")
        .wire("RV1.end 2", [480, 240], "AM2.1")
        .wire("RV1.wiper", [520, 240], [480, 240])
        .wire("AM2.2", "Q2.collector")
        .ground("Q2.emitter");
      return toRail(sketch, "R1.1", "RV1.end 1").probes("i:AM1", "i:AM2").done();
    },
  },
  {
    id: "constant-current-led",
    title: "Constant-current LED driver",
    description:
      "Q2 turns Q1 down as soon as R4 drops one VBE (about 0.66 V), holding the three LEDs at 20 mA. Change V1 from 12 V to 24 V: the current hardly moves.",
    category: "Transistors",
    keywords: "constant current source led driver two transistor regulator sense resistor",
    level: "advanced",
    tags: ["bjt", "current-src", "led"],
    caption: [
      "When R4 drops one VBE, Q2 turns on and pulls Q1's base down.",
      "That holds the LEDs at about 20 mA, whatever V1 is.",
    ],
    build: () => {
      const sketch = supplied("constant-current-led.mcusim", 12, [300, RAIL], [440, RAIL])
        .add("LED1", "led", [300, 160], { rot: 1, model: "Red" })
        .add("LED2", "led", [300, 240], { rot: 1, model: "Red" })
        .add("LED3", "led", [300, 320], { rot: 1, model: "Red" })
        .add("Q1", "npn", [280, 480], { model: "2N2222A" })
        .add("R4", "resistor", [300, 600], { rot: 1, params: { ohms: 33 } })
        .add("R1", "resistor", [440, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("Q2", "npn", [420, 540], { model: "2N3904" })
        .wire("LED1.cathode", "LED2.anode")
        .wire("LED2.cathode", "LED3.anode")
        .wire("LED3.cathode", "Q1.collector")
        .wire("Q1.emitter", [300, 540], "R4.1")
        .wire([300, 540], "Q2.base")
        .label([300, 540], "sense", 2)
        // Q2's collector holds Q1's base down.
        .wire("R1.2", [440, 400], "Q2.collector")
        .wire([440, 400], [220, 400], [220, 480], "Q1.base")
        .ground("Q2.emitter")
        .ground("R4.2");
      return toRail(sketch, "R1.1", "LED1.anode").probes("sense", "i:LED1").done();
    },
  },
  {
    id: "mosfet-switch",
    title: "MOSFET as a switch",
    description:
      "Close S1 to put 5 V on the gate of a 2N7000 and the LED lights; the gate draws no current, so R1 drops nothing. Open S1 and R2 discharges the gate.",
    category: "Transistors",
    keywords: "mosfet n channel switch gate threshold 2n7000 low side led",
    level: "basic",
    tags: ["mosfet", "switch", "led"],
    caption: [
      "S1 puts 5 V on the gate; the gate draws no current, so R1 drops nothing.",
      "Open S1 and R2 discharges the gate.",
    ],
    build: () =>
      lowSide("mosfet-switch.mcusim", {
        volts: 5,
        input: "switch",
        rIn: 100,
        pull: 100e3,
        q: ["nmos", "2N7000"],
        led: "Blue",
        rLed: 100,
      }).done(),
  },
  {
    id: "p-mosfet-high-side",
    title: "P-MOSFET high-side switch",
    description:
      "A 5 V logic signal (S1) turns on Q1, which pulls the gate of the IRF9540N down from 12 V and connects the load to the 12 V rail. Open S1 and R2 pulls the gate back up: the load is off.",
    category: "Transistors",
    keywords: "p channel mosfet high side switch level shift irf9540n logic 12 v",
    level: "intermediate",
    tags: ["mosfet", "high-side", "switch"],
    caption: [
      "The 5 V signal from S1 turns Q1 on, which pulls M1's gate down from 12 V.",
      "M1 then connects the LED to the 12 V rail.",
    ],
    build: () => {
      const sketch = supplied("p-mosfet-high-side.mcusim", 12, [300, RAIL], [400, RAIL])
        .add("M1", "pmos", [320, 200], { rot: 2, model: "IRF9540N" })
        .add("R2", "resistor", [400, 160], { rot: 1, params: { ohms: 10e3 } })
        .add("Q1", "npn", [680, 300], { model: "2N3904" })
        .add("V2", "dcVoltage", [420, 400], { params: { volts: 5 } })
        .add("S1", "switch", [460, 300])
        .add("R1", "resistor", [560, 300], { params: { ohms: 10e3 } })
        .add("R3", "resistor", [300, 300], { rot: 1, params: { ohms: 680 } })
        .add("LED1", "led", [300, 400], { rot: 1, model: "White" })
        .wire("M1.gate", "R2.2", [700, 200], "Q1.collector")
        .wire("V2.1", "S1.1")
        .ground("V2.2")
        .wire("S1.2", "R1.1")
        .wire("R1.2", "Q1.base")
        .ground("Q1.emitter")
        .wire("M1.drain", "R3.1")
        .wire("R3.2", "LED1.anode")
        .ground("LED1.cathode")
        .label([560, 200], "gate", 3)
        .label([300, 250], "out", 2);
      return toRail(sketch, "M1.source", "R2.1").probes("gate", "out").done();
    },
  },
  {
    id: "jfet-current-limiter",
    title: "JFET current limiter",
    description:
      "A 2N5457 with 100 Ω from source to gate regulates its own current to about 1.6 mA, so the LED's current stays put whether V1 is 9 V or 24 V. A plain resistor would let it triple.",
    category: "Transistors",
    keywords: "jfet current limiter regulator diode constant current 2n5457 self bias",
    level: "advanced",
    tags: ["jfet", "current-src", "led"],
    caption: [
      "R1 between source and gate biases J1 so it passes about 1.6 mA.",
      "Change V1 from 9 V to 24 V: AM1 hardly moves.",
    ],
    build: () => {
      const sketch = supplied("jfet-current-limiter.mcusim", 12, [320, RAIL])
        .add("AM1", "ammeter", [320, 160], { rot: 1 })
        .add("J1", "njf", [300, 240], { model: "2N5457" })
        .add("R1", "resistor", [320, 340], { rot: 1, params: { ohms: 100 } })
        .add("LED1", "led", [320, 460], { rot: 1, model: "Green" })
        .wire("AM1.2", "J1.drain")
        .wire("J1.source", "R1.1")
        .wire("J1.gate", [260, 400], [320, 400])
        .wire("R1.2", [320, 400], "LED1.anode")
        .ground("LED1.cathode");
      return toRail(sketch, "AM1.1").probes("i:AM1").done();
    },
  },
  {
    id: "transistor-not-gate",
    title: "Transistor NOT gate",
    description:
      "One NPN makes an inverter: with S1 open the input is low, Q1 is off and the output (and its LED) is high. Close S1 and Q1 pulls the output down to about 0.1 V.",
    category: "Transistors",
    keywords: "not gate inverter rtl resistor transistor logic npn truth table",
    level: "basic",
    tags: ["logic", "bjt", "inverter"],
    caption: [
      "Input a low: Q1 is off and RC pulls y high. Input a high: Q1 pulls y to 0.1 V.",
      "The LED shows y.",
    ],
    build: () => {
      const sketch = supplied("transistor-not-gate.mcusim", 5, [260, RAIL], [480, RAIL])
        .add("S1", "switch", [260, 200], { rot: 1 })
        .add("R2", "resistor", [260, 360], { rot: 1, params: { ohms: 10e3 } })
        .add("R1", "resistor", [340, 300], { params: { ohms: 10e3 } })
        .add("Q1", "npn", [460, 300], { model: "2N3904" })
        .add("RC", "resistor", [480, 160], { rot: 1, params: { ohms: 1e3 } })
        .add("R3", "resistor", [600, 300], { rot: 1, params: { ohms: 2.2e3 } })
        .add("LED1", "led", [600, 400], { rot: 1, model: "Red" })
        .wire("S1.2", "R2.1")
        .wire([260, 300], "R1.1")
        .ground("R2.2")
        .wire("R1.2", "Q1.base")
        .ground("Q1.emitter")
        .wire("RC.2", "Q1.collector")
        .wire([480, 240], [600, 240], "R3.1")
        .wire("R3.2", "LED1.anode")
        .ground("LED1.cathode")
        .label([260, 300], "a", 2)
        .label([560, 240], "y", 3);
      return toRail(sketch, "S1.1", "RC.1").logic("a", "y").done();
    },
  },
  {
    id: "igbt-power-switch",
    title: "IGBT switching a 48 V load",
    description:
      "A 15 V, 1 kHz gate pulse switches an FGA25N120 IGBT that carries 4.7 A through a 10 Ω load. On, it drops about 1 V; off, the collector rises to 48 V.",
    category: "Transistors",
    keywords: "igbt power switch gate drive pwm fga25n120 inverter collector emitter",
    level: "advanced",
    tags: ["igbt", "power", "switch"],
    caption: [
      "The 15 V pulse on the gate turns Q1 on and off 1000 times a second.",
      "On, 4.7 A flows through RL; off, the collector rises to 48 V.",
    ],
    build: () => {
      const sketch = supplied("igbt-power-switch.mcusim", 48, [440, RAIL])
        .add("V2", "pulseVoltage", [260, 360], {
          params: { v1: 0, v2: 15, period: 1e-3, width: 0.5e-3 },
        })
        .add("RG", "resistor", [320, 280], { params: { ohms: 22 } })
        .add("Q1", "igbt", [420, 280], { model: "FGA25N120" })
        .add("RL", "resistor", [440, 160], { rot: 1, params: { ohms: 10 } })
        .wire("V2.1", [260, 280], "RG.1")
        .ground("V2.2")
        .wire("RG.2", "Q1.gate")
        .wire("RL.2", "Q1.collector")
        .ground("Q1.emitter")
        .label([260, 280], "drive", 3)
        .label([440, 220], "collector", 0);
      return toRail(sketch, "RL.1").probes("drive", "collector").settings({ window: 3e-3 }).done();
    },
  },
  {
    id: "scr-latch",
    title: "SCR latch",
    description:
      "Tap S1 and a short gate pulse fires the BT151; the LED stays on after you let go, because the SCR holds itself on while its current is above 7 mA. Tap S2: it takes the current, the SCR drops out, and the LED goes dark when you let go.",
    category: "Transistors",
    keywords: "scr thyristor latch holding current gate trigger bt151 reset",
    level: "advanced",
    tags: ["scr", "thyristor", "latch"],
    caption: [
      "Tap S1 and the SCR latches: the LED stays on after you let go.",
      "Tap S2 to take its current away and it drops out.",
    ],
    build: () => {
      const sketch = supplied("scr-latch.mcusim", 12, [260, RAIL], [460, RAIL])
        .add("S1", "pushButton", [260, 200], { rot: 1 })
        .add("R2", "resistor", [340, 400], { params: { ohms: 1e3 } })
        .add("R3", "resistor", [380, 460], { rot: 1, params: { ohms: 1e3 } })
        .add("R1", "resistor", [460, 160], { rot: 1, params: { ohms: 470 } })
        .add("LED1", "led", [460, 260], { rot: 1, model: "Red" })
        .add("Q1", "scr", [460, 380], { rot: 1, model: "BT151-500R" })
        .add("S2", "pushButton", [580, 380], { rot: 1 })
        .wire("S1.2", [260, 400], "R2.1")
        .wire("R2.2", "Q1.gate")
        .wire("R2.2", "R3.1")
        .ground("R3.2")
        .wire("R1.2", "LED1.anode")
        .wire("LED1.cathode", "Q1.anode")
        .wire([460, 320], [580, 320], "S2.1")
        .ground("S2.2")
        .ground("Q1.cathode")
        .note([180, 200], "S1 fires", { size: 14, color: "grey" })
        .note([600, 400], "S2 resets", { size: 14, color: "grey" });
      return toRail(sketch, "S1.1", "R1.1").probes("Q1.anode", "i:LED1").done();
    },
  },
  {
    id: "relay-driver",
    title: "Transistor relay driver",
    description:
      "S1 turns on a 2N2222A that energises a 5 V relay; the contact moves from the red LED (NC) to the green one (NO). D1 catches the coil's kick when it turns off.",
    category: "Transistors",
    keywords: "relay coil bjt switch flyback freewheeling diode npn transistor contact",
    level: "intermediate",
    tags: ["relay", "bjt", "flyback"],
    caption: [
      "S1 turns Q1 on, the coil pulls in and the contact moves from red (NC) to green (NO).",
      "D1 catches the coil's kick when Q1 turns off.",
    ],
    build: () => {
      const sketch = supplied(
        "relay-driver.mcusim",
        5,
        [280, RAIL],
        [540, RAIL],
        [640, RAIL],
        [740, RAIL],
        [840, RAIL],
      )
        .add("S1", "switch", [280, 140], { rot: 1, params: { closed: 1 } })
        .add("R1", "resistor", [360, 280], { params: { ohms: 1e3 } })
        .add("R2", "resistor", [440, 340], { rot: 1, params: { ohms: 10e3 } })
        .add("Q1", "npn", [520, 280], { model: "2N2222A" })
        .add("D1", "diode", [540, 140], { rot: 3, model: "1N4148" })
        .add("K1", "relay", [620, 280])
        .add("R3", "resistor", [740, 140], { rot: 1, params: { ohms: 220 } })
        .add("D2", "led", [740, 220], { rot: 1, model: "Green" })
        .add("R4", "resistor", [840, 140], { rot: 1, params: { ohms: 220 } })
        .add("D3", "led", [840, 220], { rot: 1, model: "Red" })
        .wire("S1.2", [280, 280], "R1.1")
        .wire("R1.2", [440, 280], "Q1.base")
        .wire([440, 280], "R2.1")
        .ground("R2.2")
        .ground("Q1.emitter")
        .wire("D1.anode", "Q1.collector")
        .wire("D1.anode", [600, 180], "K1.coil 1")
        .wire("K1.common", [620, 340])
        .ground([620, 340])
        .wire("K1.NO", [640, 340], [740, 340], "D2.cathode")
        .wire("K1.NC", [600, 380], [840, 380], "D3.cathode");
      return toRail(sketch, "K1.coil 2").probes("Q1.collector").done();
    },
  },
  {
    id: "astable-multivibrator",
    title: "Two-transistor flasher (astable multivibrator)",
    description:
      "Each transistor's turn-on kicks the other's base below 0 V through a 10 µF capacitor, which then recharges through 47 kΩ: the two LEDs take turns, about 1.7 times a second.",
    category: "Transistors",
    keywords: "astable multivibrator flasher oscillator two transistor led blink cross coupled",
    level: "intermediate",
    tags: ["oscillator", "bjt", "led"],
    caption: [
      "When one transistor turns on, its capacitor kicks the other's base below 0 V.",
      "That base recovers through 47 kΩ, so the LEDs take turns.",
    ],
    build: () => {
      const sketch = supplied(
        "astable-multivibrator.mcusim",
        9,
        [320, RAIL],
        [420, RAIL],
        [600, RAIL],
        [700, RAIL],
      );
      // One side per transistor: collector LED, base resistor, and the capacitor from the other side.
      for (const { n, x, led } of [
        { n: 1, x: 420, led: "Red" },
        { n: 2, x: 700, led: "Green" },
      ]) {
        const [q, rb, c] = [`Q${n}`, `RB${n}`, `C${n}`];
        sketch
          .add(`R${n}`, "resistor", [x, 160], { rot: 1, params: { ohms: 470 } })
          .add(`LED${n}`, "led", [x, 280], { rot: 1, model: led })
          .add(q, "npn", [x - 20, 400], { model: "2N3904" })
          .add(rb, "resistor", [x - 100, 240], { rot: 1, params: { ohms: 47e3 } })
          .add(c, "capacitor", [x - 160, 340], { params: { farads: 10e-6 } })
          .wire(`R${n}.2`, `LED${n}.anode`)
          .wire(`LED${n}.cathode`, [x, 340], `${q}.collector`)
          .wire(`${rb}.2`, [x - 100, 340], [x - 100, 400], `${q}.base`)
          .wire(`${c}.2`, [x - 100, 340])
          .ground(`${q}.emitter`);
        toRail(sketch, `R${n}.1`, `${rb}.1`);
      }
      return (
        sketch
          .wire([420, 340], "C2.1")
          // Q2's collector goes back under both transistors to C1.
          .wire([700, 340], [760, 340], [760, 480], [200, 480], [200, 340], "C1.1")
          .probes("Q1.collector", "Q2.collector")
          .settings({ start: "zero", speed: 1, window: 3 })
          .done()
      );
    },
  },
];
