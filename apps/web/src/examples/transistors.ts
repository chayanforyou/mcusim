/**
 * BJTs, MOSFETs, JFETs and thyristors as switches and amplifiers.
 * Add an example here and its simulation check in `tests/transistors.sim.test.ts`.
 */
import type { PartKind } from "@/parts/registry";
import type { Example } from "./types";
import { Sketch } from "./build";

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
 * A low-side switch: S1 from "vcc" through R1 into Q1's base or gate, R2
 * pulling it down, and an LED with R3 from "vcc" into the collector or drain.
 */
function lowSide(file: string, d: LowSide): Sketch {
  const s = new Sketch(file)
    .add("V1", "dcVoltage", [80, 260], { params: { volts: d.volts } })
    .add("S1", d.input, [200, 340])
    .add("R1", "resistor", [300, 340], { params: { ohms: d.rIn } })
    .add("Q1", d.q[0], [400, 340], { model: d.q[1] })
    .add("R3", "resistor", [420, 140], { rot: 1, params: { ohms: d.rLed } })
    .add("LED1", "led", [420, 240], { rot: 1, model: d.led })
    .label("V1.1", "vcc")
    .ground("V1.2")
    .label("S1.1", "vcc")
    .wire("S1.2", "R1.1")
    .wire("R1.2", "Q1.2")
    .ground("Q1.3")
    .label("R3.1", "vcc")
    .wire("R3.2", "LED1.anode")
    .wire("LED1.cathode", "Q1.1");
  if (d.pull)
    s.add("R2", "resistor", [340, 420], { rot: 1, params: { ohms: d.pull } })
      .wire("R1.2", "R2.1")
      .ground("R2.2");
  return s;
}

/** A scope on the right whose channels A and B show nets `a` and `b`. */
const scope = (s: Sketch, at: [number, number], a: string, b: string) =>
  s.add("OSC1", "scope", at).label("OSC1.A", a).label("OSC1.B", b).ground("OSC1.REF");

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
    build: () =>
      new Sketch("pnp-high-side-switch.mcusim")
        .add("V1", "dcVoltage", [80, 300], { params: { volts: 5 } })
        .add("Q1", "pnp", [300, 240], { rot: 2, model: "2N3906" })
        .add("R2", "resistor", [360, 160], { rot: 1, params: { ohms: 47e3 } })
        .add("R1", "resistor", [400, 240], { params: { ohms: 10e3 } })
        .add("S1", "switch", [520, 240])
        .add("R3", "resistor", [280, 360], { rot: 1, params: { ohms: 330 } })
        .add("LED1", "led", [280, 480], { rot: 1, model: "Green" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("Q1.emitter", "vcc")
        .label("R2.1", "vcc")
        .wire("Q1.base", "R1.1")
        .wire("R2.2", "R1.1")
        .wire("R1.2", "S1.1")
        .wire("S1.2", [600, 240])
        .ground([600, 240])
        .wire("Q1.collector", "R3.1")
        .wire("R3.2", "LED1.anode")
        .ground("LED1.cathode")
        .done(),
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
    build: () =>
      new Sketch("common-emitter.mcusim")
        .add("V1", "dcVoltage", [80, 240], { params: { volts: 12 } })
        .add("R1", "resistor", [380, 160], { rot: 1, params: { ohms: 47e3 } })
        .add("RC", "resistor", [480, 160], { rot: 1, params: { ohms: 4.7e3 } })
        .add("Q1", "npn", [460, 260], { model: "2N3904" })
        .add("R2", "resistor", [380, 340], { rot: 1, params: { ohms: 10e3 } })
        .add("RE", "resistor", [480, 340], { rot: 1, params: { ohms: 1e3 } })
        .add("C1", "capacitor", [320, 260], { params: { farads: 1e-6 } })
        .add("FG1", "funcGen", [160, 340], { params: { freq: 1e3, amplitude: 0.1 } })
        .add("C2", "capacitor", [560, 200], { params: { farads: 1e-6 } })
        .add("RL", "resistor", [640, 300], { rot: 1, params: { ohms: 100e3 } })
        .add("OSC1", "scope", [800, 280])
        .wire("V1.1", [80, 120], "R1.1")
        .wire("R1.1", "RC.1")
        .wire("RC.2", "Q1.collector")
        .wire("R1.2", [380, 260], "Q1.base")
        .wire([380, 260], "R2.1")
        .wire("C1.2", [380, 260])
        .wire("FG1.out", [160, 260], "C1.1")
        .wire("RC.2", "C2.1")
        .wire("C2.2", [640, 200], "RL.1")
        .wire("V1.2", [80, 420], [160, 420], [380, 420], [480, 420], [640, 420], "RL.2")
        .wire("FG1.com", [160, 420])
        .wire("R2.2", [380, 420])
        .wire("RE.2", [480, 420])
        .ground([320, 420])
        .label([160, 260], "in")
        .label([640, 200], "out")
        .label("OSC1.A", "in")
        .label("OSC1.B", "out")
        .ground("OSC1.REF")
        .done(),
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
    build: () =>
      scope(
        new Sketch("emitter-follower.mcusim")
          .add("V1", "dcVoltage", [80, 240], { params: { volts: 12 } })
          .add("R1", "resistor", [380, 160], { rot: 1, params: { ohms: 10e3 } })
          .add("Q1", "npn", [460, 260], { model: "2N3904" })
          .add("R2", "resistor", [380, 340], { rot: 1, params: { ohms: 10e3 } })
          .add("RE", "resistor", [480, 360], { rot: 1, params: { ohms: 1e3 } })
          .add("C1", "capacitor", [320, 260], { params: { farads: 10e-6 } })
          .add("FG1", "funcGen", [160, 340], { params: { freq: 1e3, amplitude: 1 } })
          .add("C2", "capacitor", [560, 300], { params: { farads: 10e-6 } })
          .add("RL", "resistor", [640, 380], { rot: 1, params: { ohms: 1e3 } })
          .wire("V1.1", [80, 120], "R1.1")
          .wire("R1.1", [480, 120], "Q1.collector")
          .wire("R1.2", [380, 260], "Q1.base")
          .wire([380, 260], "R2.1")
          .wire("C1.2", [380, 260])
          .wire("FG1.out", [160, 260], "C1.1")
          .wire("Q1.emitter", "C2.1")
          .wire("Q1.emitter", "RE.1")
          .wire("C2.2", [640, 300], "RL.1")
          .wire("V1.2", [80, 440], [160, 440], [380, 440], [480, 440], [640, 440], "RL.2")
          .wire("FG1.com", [160, 440])
          .wire("R2.2", [380, 440])
          .wire("RE.2", [480, 440])
          .ground([320, 440])
          .label([160, 260], "in", 3)
          .label([640, 300], "out", 3),
        [840, 300],
        "in",
        "out",
      )
        .settings({ window: 3e-3 })
        .done(),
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
        .note([120, 500], "S1 + R1: a finger on the touch plate", { size: 14, color: "grey" })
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
    build: () =>
      new Sketch("current-mirror.mcusim")
        .add("V1", "dcVoltage", [80, 280], { params: { volts: 12 } })
        .add("R1", "resistor", [240, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("AM1", "ammeter", [240, 300], { rot: 1 })
        .add("Q1", "npn", [220, 420], { model: "2N3904" })
        .add("RV1", "potentiometer", [440, 180], { rot: 1 })
        .add("AM2", "ammeter", [440, 300], { rot: 1 })
        .add("Q2", "npn", [420, 420], { model: "2N3904" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("R1.1", "vcc")
        .wire("R1.2", "AM1.1")
        .wire("AM1.2", [240, 360], "Q1.collector")
        .wire("Q1.base", [180, 360], [240, 360])
        .wire([240, 360], [300, 360], [300, 420], "Q2.base")
        .ground("Q1.emitter")
        .label("RV1.end 1", "vcc")
        .wire("RV1.end 2", [440, 240], "AM2.1")
        .wire("RV1.wiper", [480, 240], [440, 240])
        .wire("AM2.2", "Q2.collector")
        .ground("Q2.emitter")
        .done(),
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
    build: () =>
      new Sketch("constant-current-led.mcusim")
        .add("V1", "dcVoltage", [80, 300], { params: { volts: 12 } })
        .add("R1", "resistor", [300, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("LED1", "led", [420, 100], { rot: 1, model: "Red" })
        .add("LED2", "led", [420, 200], { rot: 1, model: "Red" })
        .add("LED3", "led", [420, 300], { rot: 1, model: "Red" })
        .add("Q1", "npn", [400, 400], { model: "2N2222A" })
        .add("R4", "resistor", [420, 520], { rot: 1, params: { ohms: 33 } })
        .add("Q2", "npn", [280, 500], { model: "2N3904" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("R1.1", "vcc")
        .label("LED1.anode", "vcc")
        .wire("LED1.cathode", "LED2.anode")
        .wire("LED2.cathode", "LED3.anode")
        .wire("LED3.cathode", "Q1.collector")
        .wire("R1.2", [300, 400], "Q1.base")
        .wire("Q2.collector", [300, 400])
        .wire("Q1.emitter", [420, 460], "R4.1")
        .label([420, 460], "sense", 0)
        .label("Q2.base", "sense")
        .ground("Q2.emitter")
        .ground("R4.2")
        .done(),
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
    build: () =>
      new Sketch("p-mosfet-high-side.mcusim")
        .add("V1", "dcVoltage", [80, 300], { params: { volts: 12 } })
        .add("V2", "dcVoltage", [180, 300], { params: { volts: 5 } })
        .add("M1", "pmos", [300, 240], { rot: 2, model: "IRF9540N" })
        .add("R2", "resistor", [360, 160], { rot: 1, params: { ohms: 10e3 } })
        .add("S1", "switch", [420, 340])
        .add("R1", "resistor", [520, 340], { params: { ohms: 10e3 } })
        .add("Q1", "npn", [620, 340], { model: "2N3904" })
        .add("R3", "resistor", [280, 360], { rot: 1, params: { ohms: 680 } })
        .add("LED1", "led", [280, 480], { rot: 1, model: "White" })
        .label("V1.1", "12v")
        .ground("V1.2")
        .label("V2.1", "5v")
        .ground("V2.2")
        .label("M1.source", "12v")
        .label("R2.1", "12v")
        .wire("M1.gate", [360, 240], [640, 240], "Q1.collector")
        .wire([360, 240], "R2.2")
        .label("S1.1", "5v")
        .wire("S1.2", "R1.1")
        .wire("R1.2", "Q1.base")
        .ground("Q1.emitter")
        .wire("M1.drain", "R3.1")
        .wire("R3.2", "LED1.anode")
        .ground("LED1.cathode")
        .label([500, 240], "gate", 3)
        .label([280, 300], "out", 0)
        .done(),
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
    build: () =>
      new Sketch("jfet-current-limiter.mcusim")
        .add("V1", "dcVoltage", [80, 260], { params: { volts: 12 } })
        .add("AM1", "ammeter", [300, 80], { rot: 1 })
        .add("J1", "njf", [280, 200], { model: "2N5457" })
        .add("R1", "resistor", [300, 300], { rot: 1, params: { ohms: 100 } })
        .add("LED1", "led", [300, 440], { rot: 1, model: "Green" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("AM1.1", "vcc")
        .wire("AM1.2", "J1.drain")
        .wire("J1.source", "R1.1")
        .wire("J1.gate", [240, 360], [300, 360])
        .wire("R1.2", [300, 360], "LED1.anode")
        .ground("LED1.cathode")
        .done(),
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
    build: () =>
      new Sketch("transistor-not-gate.mcusim")
        .add("V1", "dcVoltage", [80, 260])
        .add("S1", "switch", [200, 300])
        .add("R2", "resistor", [260, 380], { rot: 1, params: { ohms: 10e3 } })
        .add("R1", "resistor", [320, 300], { params: { ohms: 10e3 } })
        .add("Q1", "npn", [420, 300], { model: "2N3904" })
        .add("RC", "resistor", [440, 180], { rot: 1, params: { ohms: 1e3 } })
        .add("R3", "resistor", [540, 300], { rot: 1, params: { ohms: 2.2e3 } })
        .add("LED1", "led", [540, 420], { rot: 1, model: "Red" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("S1.1", "vcc")
        .wire("S1.2", [260, 300], "R1.1")
        .wire([260, 300], "R2.1")
        .ground("R2.2")
        .wire("R1.2", "Q1.base")
        .ground("Q1.emitter")
        .label("RC.1", "vcc")
        .wire("RC.2", [440, 240], "Q1.collector")
        .wire([440, 240], [540, 240], "R3.1")
        .wire("R3.2", "LED1.anode")
        .ground("LED1.cathode")
        .label([260, 300], "a", 3)
        .label([500, 240], "y", 3)
        .done(),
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
    build: () =>
      scope(
        new Sketch("igbt-power-switch.mcusim")
          .add("V1", "dcVoltage", [80, 240], { params: { volts: 48 } })
          .add("RL", "resistor", [400, 160], { rot: 1, params: { ohms: 10 } })
          .add("Q1", "igbt", [380, 280], { model: "FGA25N120" })
          .add("V2", "pulseVoltage", [180, 360], {
            params: { v1: 0, v2: 15, period: 1e-3, width: 0.5e-3 },
          })
          .add("RG", "resistor", [260, 280], { params: { ohms: 22 } })
          .label("V1.1", "vcc")
          .ground("V1.2")
          .label("RL.1", "vcc")
          .wire("RL.2", [400, 220], "Q1.collector")
          .ground("Q1.emitter")
          .wire("V2.1", [180, 280], "RG.1")
          .wire("RG.2", "Q1.gate")
          .ground("V2.2")
          .label([180, 280], "drive", 3)
          .label([400, 220], "collector", 0),
        [640, 300],
        "drive",
        "collector",
      )
        .settings({ window: 3e-3 })
        .done(),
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
    build: () =>
      new Sketch("scr-latch.mcusim")
        .add("V1", "dcVoltage", [80, 260], { params: { volts: 12 } })
        .add("R1", "resistor", [400, 140], { rot: 1, params: { ohms: 470 } })
        .add("LED1", "led", [400, 240], { rot: 1, model: "Red" })
        .add("Q1", "scr", [400, 360], { rot: 1, model: "BT151-500R" })
        .add("S1", "pushButton", [180, 380])
        .add("R2", "resistor", [280, 380], { params: { ohms: 1e3 } })
        .add("R3", "resistor", [340, 460], { rot: 1, params: { ohms: 1e3 } })
        .add("S2", "pushButton", [500, 360], { rot: 1 })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("R1.1", "vcc")
        .wire("R1.2", "LED1.anode")
        .wire("LED1.cathode", [400, 300], "Q1.anode")
        .wire([400, 300], [500, 300], "S2.1")
        .ground("S2.2")
        .ground("Q1.cathode")
        .label("S1.1", "vcc")
        .wire("S1.2", "R2.1")
        .wire("R2.2", [340, 380], "Q1.gate")
        .wire([340, 380], "R3.1")
        .ground("R3.2")
        .note([140, 420], "S1 fires", { size: 14, color: "grey" })
        .note([520, 400], "S2 resets", { size: 14, color: "grey" })
        .done(),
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
    build: () =>
      new Sketch("relay-driver.mcusim")
        .add("V1", "dcVoltage", [80, 240], { params: { volts: 5 } })
        .add("S1", "switch", [200, 340], { params: { closed: 1 } })
        .add("R1", "resistor", [300, 340], { params: { ohms: 1e3 } })
        .add("R2", "resistor", [340, 420], { rot: 1, params: { ohms: 10e3 } })
        .add("Q1", "npn", [400, 340], { model: "2N2222A" })
        .add("K1", "relay", [460, 200])
        .add("D1", "diode", [340, 200], { rot: 3, model: "1N4148" })
        .add("R3", "resistor", [640, 120], { params: { ohms: 220 } })
        .add("D2", "led", [720, 200], { rot: 1, model: "Green" })
        .add("R4", "resistor", [640, 60], { params: { ohms: 220 } })
        .add("D3", "led", [800, 140], { rot: 1, model: "Red" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("S1.1", "vcc")
        .wire("S1.2", "R1.1")
        .wire("R1.2", "Q1.base")
        .wire("R1.2", "R2.1")
        .ground("R2.2")
        .ground("Q1.emitter")
        .wire("K1.coil 2", "Q1.collector")
        .wire("D1.cathode", "K1.coil 1")
        .wire("D1.anode", "K1.coil 2")
        .label("D1.cathode", "vcc", 3)
        .label("K1.common", "vcc", 1)
        .wire("K1.NO", [540, 120], "R3.1")
        .wire("R3.2", [720, 120], "D2.anode")
        .ground("D2.cathode")
        .wire("K1.NC", [500, 60], "R4.1")
        .wire("R4.2", [800, 60], "D3.anode")
        .ground("D3.cathode")
        .done(),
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
    build: () => {
      const s = new Sketch("astable-multivibrator.mcusim")
        .add("V1", "dcVoltage", [80, 300], { params: { volts: 9 } })
        .label("V1.1", "vcc")
        .ground("V1.2");
      // One side per transistor: collector LED, base resistor, and the capacitor from the other side.
      for (const { n, x, led } of [
        { n: 1, x: 420, led: "Red" },
        { n: 2, x: 700, led: "Green" },
      ]) {
        const [q, rb, c] = [`Q${n}`, `RB${n}`, `C${n}`];
        s.add(`R${n}`, "resistor", [x, 160], { rot: 1, params: { ohms: 470 } })
          .add(`LED${n}`, "led", [x, 280], { rot: 1, model: led })
          .add(q, "npn", [x - 20, 400], { model: "2N3904" })
          .add(rb, "resistor", [x - 100, 240], { rot: 1, params: { ohms: 47e3 } })
          .add(c, "capacitor", [x - 160, 340], { params: { farads: 10e-6 } })
          .label(`R${n}.1`, "vcc")
          .label(`${rb}.1`, "vcc")
          .wire(`R${n}.2`, `LED${n}.anode`)
          .wire(`LED${n}.cathode`, [x, 340], `${q}.collector`)
          .wire(`${rb}.2`, [x - 100, 340], [x - 100, 400], `${q}.base`)
          .wire(`${c}.2`, [x - 100, 340])
          .ground(`${q}.emitter`);
      }
      return s
        .wire([420, 340], "C2.1")
        .label("C1.1", "c2")
        .wire([700, 340], [760, 340])
        .label([760, 340], "c2")
        .settings({ start: "zero", speed: 1 })
        .done();
    },
  },
];
