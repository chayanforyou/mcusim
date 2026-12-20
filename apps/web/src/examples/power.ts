/**
 * Supplies, regulators, converters, isolation and power switching.
 * Add an example here and its simulation check in `tests/power.sim.test.ts`.
 */
import type { Example } from "./types";
import { Sketch } from "./build";

/** Gate drive for the converters: a 50 kHz, 0 to 10 V square wave high `duty` % of the time. */
const gateDrive = (duty: number) => ({ wave: 1, freq: 50e3, amplitude: 5, offset: 5, duty });

export const POWER: Example[] = [
  {
    id: "regulated-5v-supply",
    title: "Regulated 5 V mains supply",
    description:
      "Mains goes through a 20:1 transformer, a diode bridge and a 1000 µF reservoir to a 7805. The raw DC ripples by about half a volt at 50 mA, but the regulated output stays at 5 V.",
    category: "Power",
    keywords: "power supply 7805 regulator transformer bridge rectifier smoothing capacitor ripple mains",
    level: "intermediate",
    tags: ["7805", "rectifier", "ripple"],
    caption: [
      "T1 steps the mains down; the diode bridge and C1 turn it into rippling DC (raw).",
      "U1 removes the ripple and holds the output at 5 V.",
    ],
    build: () =>
      new Sketch("regulated-5v-supply.mcusim")
        .add("V1", "sineVoltage", [60, 240], { params: { amplitude: 325, freq: 50 } })
        .add("T1", "transformer", [180, 240], { params: { lp: 10, ratio: 0.05 } })
        .add("D1", "diode", [300, 160], { rot: 3, model: "1N4007" })
        .add("D2", "diode", [300, 320], { rot: 3, model: "1N4007" })
        .add("D3", "diode", [420, 160], { rot: 3, model: "1N4007" })
        .add("D4", "diode", [420, 320], { rot: 3, model: "1N4007" })
        .add("C1", "capacitor", [520, 240], { rot: 1, params: { farads: 1000e-6 } })
        .add("U1", "regulator", [600, 120], { model: "7805" })
        .add("RL", "resistor", [720, 200], { rot: 1, params: { ohms: 100 } })
        .wire("V1.1", "T1.1")
        .wire("V1.2", "T1.2")
        .ground("V1.2")
        .wire("T1.3", "D1.anode", "D2.cathode")
        .wire("T1.4", [220, 420], [500, 420], [500, 240], [420, 240])
        .wire("D3.anode", "D4.cathode")
        .wire("D1.cathode", "D3.cathode", [520, 120], "C1.1")
        .wire([520, 120], "U1.in")
        .ground("D2.anode")
        .ground("D4.anode")
        .ground("C1.2")
        .ground("U1.gnd")
        .wire("U1.out", [720, 120], "RL.1")
        .ground("RL.2")
        .label([520, 120], "raw", 3)
        .label([720, 120], "out", 3)
        .probes("raw", "out")
        .settings({ window: 0.1 })
        .done(),
  },
  {
    id: "zener-pass-transistor",
    title: "Zener and pass transistor regulator",
    description:
      "A 5.1 V zener sets the base of a TIP31C and the emitter follows one VBE lower, near 4.4 V. Close S1 to double the load: the transistor supplies the extra current, so the output barely moves.",
    category: "Power",
    keywords: "zener pass transistor emitter follower series regulator tip31 load regulation",
    level: "intermediate",
    tags: ["zener", "transistor", "regulator"],
    caption: [
      "D1 holds Q1's base at 5.1 V; the emitter follows about 0.7 V lower.",
      "Close S1 to double the load: the output barely moves.",
    ],
    build: () =>
      new Sketch("zener-pass-transistor.mcusim")
        .add("V1", "dcVoltage", [60, 240], { params: { volts: 12 } })
        .add("R1", "resistor", [180, 160], { rot: 1, params: { ohms: 470 } })
        .add("D1", "zener", [180, 280], { rot: 3, model: "1N4733A" })
        .add("Q1", "npn", [300, 160], { model: "TIP31C" })
        .add("RL1", "resistor", [320, 260], { rot: 1, params: { ohms: 100 } })
        .add("S1", "switch", [420, 240], { rot: 1 })
        .add("RL2", "resistor", [420, 340], { rot: 1, params: { ohms: 100 } })
        .add("VM1", "voltmeter", [520, 260], { rot: 1 })
        .wire("V1.1", [60, 120], "R1.1")
        .wire("R1.1", [320, 120], "Q1.collector")
        .ground("V1.2")
        .wire("R1.2", "D1.cathode")
        .wire([180, 220], [260, 220], "Q1.base")
        .ground("D1.anode")
        .label([180, 220], "ref", 2)
        .probes("ref", "out")
        .wire("Q1.emitter", "RL1.1")
        .wire("Q1.emitter", [420, 200], "S1.1")
        .wire("S1.2", "RL2.1")
        .wire([420, 200], [520, 200], "VM1.1")
        .ground("RL1.2")
        .ground("RL2.2")
        .ground("VM1.2")
        .label([420, 200], "out", 3)
        .done(),
  },
  {
    id: "ldo-3v3",
    title: "3.3 V LDO from USB 5 V",
    description:
      "An LM1117-3.3 makes 3.3 V for a 100 mA load from 5 V, with 10 µF on each side. Lower V1: below about 4.4 V the regulator runs out of headroom and the output follows the input down.",
    category: "Power",
    keywords: "ldo low dropout regulator lm1117 ams1117 3.3v usb 5v headroom",
    level: "basic",
    tags: ["ldo", "regulator", "3v3"],
    caption: [
      "U1 makes 3.3 V for the 33 Ω load from 5 V.",
      "Lower V1 below about 4.4 V and the output follows the input down.",
    ],
    build: () =>
      new Sketch("ldo-3v3.mcusim")
        .add("V1", "dcVoltage", [60, 200], { params: { volts: 5 } })
        .add("C1", "capacitor", [140, 180], { rot: 1, params: { farads: 10e-6 } })
        .add("U1", "regulator", [220, 120], { model: "LM1117-3.3" })
        .add("C2", "capacitor", [320, 180], { rot: 1, params: { farads: 10e-6 } })
        .add("RL", "resistor", [420, 180], { rot: 1, params: { ohms: 33 } })
        .add("VM1", "voltmeter", [520, 180], { rot: 1 })
        .wire("V1.1", [60, 120], "U1.in")
        .wire([140, 120], "C1.1")
        .wire("U1.out", [420, 120], "RL.1")
        .wire([320, 120], "C2.1")
        .wire([420, 120], [520, 120], "VM1.1")
        .ground("V1.2")
        .ground("C1.2")
        .ground("U1.gnd")
        .ground("C2.2")
        .ground("RL.2")
        .ground("VM1.2")
        .label([520, 120], "out", 3)
        .probes("out")
        .done(),
  },
  {
    id: "regulator-dropout",
    title: "Regulator dropout: 7805 against an LDO",
    description:
      "The input ramps from 0 to 10 V in two seconds into a 7805 and a 5 V LDO. The LDO reaches 5 V once its input passes 5.5 V; the 7805 needs about 7 V.",
    category: "Power",
    keywords: "dropout ldo 7805 linear regulator headroom ramp comparison",
    level: "intermediate",
    tags: ["dropout", "ldo", "7805"],
    caption: [
      "V1 ramps from 0 to 10 V into a 7805 (U1) and a 5 V LDO (U2).",
      "The LDO reaches 5 V once vin passes 5.5 V; the 7805 needs about 7 V.",
    ],
    build: () =>
      new Sketch("regulator-dropout.mcusim")
        .add("V1", "pwlVoltage", [60, 240], { text: "0 0, 2 10" })
        .add("U1", "regulator", [200, 160], { model: "7805" })
        .add("U2", "regulator", [200, 320], { model: "LDO 5 V" })
        .add("R1", "resistor", [320, 200], { rot: 1, params: { ohms: 100 } })
        .add("R2", "resistor", [320, 360], { rot: 1, params: { ohms: 100 } })
        .wire("V1.1", [60, 160], [120, 160])
        .wire([120, 160], "U1.in")
        .wire([120, 160], [120, 320], "U2.in")
        .ground("V1.2")
        .ground("U1.gnd")
        .ground("U2.gnd")
        .wire("U1.out", [320, 160], "R1.1")
        .wire("U2.out", [320, 320], "R2.1")
        .ground("R1.2")
        .ground("R2.2")
        .label([120, 160], "vin", 3)
        .label([320, 160], "o7805", 3)
        .label([320, 320], "o_ldo", 0)
        .probes("vin", "o7805", "o_ldo")
        .settings({ window: 2, maxStep: 2e-3 })
        .done(),
  },
  {
    id: "tl431-reference",
    title: "TL431 voltage reference",
    description:
      "With REF tied to the cathode a TL431 holds 2.495 V; a 10 kΩ / 10 kΩ divider from the cathode to REF doubles that to 4.99 V. Change V1 and both outputs stay put.",
    category: "Power",
    keywords: "tl431 shunt reference voltage reference 2.5v programmable zener divider",
    level: "basic",
    tags: ["tl431", "reference", "shunt"],
    caption: [
      "U1 alone holds 2.495 V; R3 and R4 make U2 hold twice that.",
      "Change V1: both outputs stay put.",
    ],
    build: () =>
      new Sketch("tl431-reference.mcusim")
        .add("V1", "dcVoltage", [60, 240], { params: { volts: 12 } })
        .add("R1", "resistor", [200, 160], { rot: 1, params: { ohms: 1e3 } })
        .add("U1", "tl431", [200, 260])
        .add("VM1", "voltmeter", [280, 260], { rot: 1 })
        .add("R3", "resistor", [400, 240], { rot: 1, params: { ohms: 10e3 } })
        .add("R4", "resistor", [400, 360], { rot: 1, params: { ohms: 10e3 } })
        .add("R2", "resistor", [480, 160], { rot: 1, params: { ohms: 1e3 } })
        .add("U2", "tl431", [480, 260])
        .add("VM2", "voltmeter", [560, 260], { rot: 1 })
        .wire("V1.1", [60, 120], "R1.1", [480, 120], "R2.1")
        .ground("V1.2")
        .wire("R1.2", "U1.cathode", "VM1.1")
        .wire("U1.ref", [160, 200], "R1.2")
        .ground("U1.anode")
        .ground("VM1.2")
        .wire("R2.2", "U2.cathode", "VM2.1")
        .wire("R3.1", "R2.2")
        .wire("R3.2", "R4.1")
        .wire("U2.ref", [440, 300], [400, 300])
        .ground("R4.2")
        .ground("U2.anode")
        .ground("VM2.2")
        .label("VM1.1", "ref1", 3)
        .label("VM2.1", "ref2", 3)
        .probes("ref1", "ref2")
        .done(),
  },
  {
    id: "buck-converter",
    title: "Buck converter (open loop)",
    description:
      "An IRF540N switched at 50 kHz with 45 % duty chops 12 V; the 100 µH inductor and 47 µF capacitor average it to about 5.2 V for a 10 Ω load. FG1 stands in for a floating gate driver; change its duty to move the output.",
    category: "Power",
    keywords: "buck converter step down smps switching regulator pwm inductor schottky mosfet duty",
    level: "advanced",
    tags: ["buck", "smps", "pwm"],
    caption: ["Q1 chops 12 V; L1 and C1 average it to about 5.2 V.", "Change FG1's duty to move the output."],
    build: () =>
      new Sketch("buck-converter.mcusim")
        .add("V1", "dcVoltage", [-80, 240], { params: { volts: 12 } })
        .add("FG1", "funcGen", [20, 200], { params: gateDrive(45) })
        .add("Q1", "nmos", [200, 160], { model: "IRF540N" })
        .add("D1", "diode", [220, 320], { rot: 3, model: "1N5819" })
        .add("L1", "inductor", [340, 240], { params: { henries: 100e-6 } })
        .add("C1", "capacitor", [420, 300], { rot: 1, params: { farads: 47e-6 } })
        .add("RL", "resistor", [500, 280], { rot: 1, params: { ohms: 10 } })
        .wire("V1.1", [-80, 120], "Q1.drain")
        .ground("V1.2")
        .wire("FG1.out", "Q1.gate")
        .wire("Q1.source", [220, 240])
        .wire([220, 240], "D1.cathode")
        .wire("FG1.com", [220, 240])
        .wire([220, 240], "L1.1")
        .ground("D1.anode")
        .wire("L1.2", [500, 240], "RL.1")
        .wire([420, 240], "C1.1")
        .ground("C1.2")
        .ground("RL.2")
        .label("L1.1", "sw", 3)
        .label("RL.1", "out", 3)
        .probes("sw", "out")
        .settings({ window: 5e-3, maxStep: 0.2e-6, start: "zero", speed: "max" })
        .done(),
  },
  {
    id: "boost-converter",
    title: "Boost converter (open loop)",
    description:
      "An IRF540N switched at 50 kHz with 50 % duty stores energy in the 100 µH inductor and dumps it through a Schottky diode: 5 V in gives about 9.6 V out, close to 5 V / (1 − D). Change FG1's duty to move it.",
    category: "Power",
    keywords: "boost converter step up smps switching regulator pwm inductor schottky mosfet duty",
    level: "advanced",
    tags: ["boost", "smps", "pwm"],
    caption: [
      "Q1 stores energy in L1; D1 passes it on above the input, about 9.6 V.",
      "Change FG1's duty to move the output.",
    ],
    build: () =>
      new Sketch("boost-converter.mcusim")
        .add("V1", "dcVoltage", [-80, 240], { params: { volts: 5 } })
        .add("L1", "inductor", [160, 120], { params: { henries: 100e-6 } })
        .add("FG1", "funcGen", [20, 280], { params: gateDrive(50) })
        .add("Q1", "nmos", [200, 240], { model: "IRF540N" })
        .add("D1", "diode", [300, 120], { model: "1N5819" })
        .add("C1", "capacitor", [400, 180], { rot: 1, params: { farads: 47e-6 } })
        .add("RL", "resistor", [480, 180], { rot: 1, params: { ohms: 47 } })
        .wire("V1.1", [-80, 120], "L1.1")
        .ground("V1.2")
        .wire("L1.2", [220, 120])
        .wire([220, 120], "D1.anode")
        .wire([220, 120], "Q1.drain")
        .wire("FG1.out", "Q1.gate")
        .ground("FG1.com")
        .ground("Q1.source")
        .wire("D1.cathode", [480, 120], "RL.1")
        .wire([400, 120], "C1.1")
        .ground("C1.2")
        .ground("RL.2")
        .label([220, 120], "sw", 3)
        .label([480, 120], "out", 3)
        .probes("sw", "out")
        .settings({ window: 10e-3, maxStep: 0.2e-6, start: "zero", speed: "max" })
        .done(),
  },
  {
    id: "charge-pump-doubler",
    title: "555 charge pump voltage doubler",
    description:
      "A 555 square wave lifts the bottom of C3 between 0 and about 7.3 V; D1 refills C3 from 9 V while the output is low and D2 passes the lifted charge to C4, so the output settles near 15 V.",
    category: "Power",
    keywords: "charge pump voltage doubler 555 diode capacitor switched capacitor negative supply",
    level: "intermediate",
    tags: ["555", "charge-pump", "doubler"],
    caption: [
      "The 555 lifts C3's lower end; D1 refills it from 9 V and D2 passes the lift on to C4.",
      "The output settles near 15 V.",
    ],
    build: () =>
      new Sketch("charge-pump-doubler.mcusim")
        .add("V1", "dcVoltage", [40, 240], { params: { volts: 9 } })
        .add("RA", "resistor", [100, 160], { rot: 1, params: { ohms: 1e3 } })
        .add("RB", "resistor", [100, 260], { rot: 1, params: { ohms: 10e3 } })
        .add("C1", "capacitor", [160, 360], { rot: 1, params: { farads: 10e-9 } })
        .add("U1", "timer555", [240, 240])
        .add("C2", "capacitor", [320, 320], { rot: 1, params: { farads: 10e-9 } })
        .add("C3", "capacitor", [380, 220], { params: { farads: 10e-6 } })
        .add("D1", "diode", [420, 160], { rot: 1, model: "1N4148" })
        .add("D2", "diode", [500, 220], { model: "1N4148" })
        .add("C4", "capacitor", [580, 260], { rot: 1, params: { farads: 10e-6 } })
        .add("RL", "resistor", [660, 260], { rot: 1, params: { ohms: 10e3 } })
        .add("VM1", "voltmeter", [760, 260], { rot: 1 })
        .wire("V1.1", [40, 100], [420, 100], "D1.anode")
        .wire([100, 100], "RA.1")
        .wire([220, 100], "U1.reset")
        .wire([260, 100], "U1.vcc")
        .ground("V1.2")
        .wire("RA.2", "RB.1", "U1.dis")
        .wire("U1.thr", [160, 240], [160, 300])
        .wire("U1.trig", [160, 260])
        .wire("RB.2", [160, 300], "C1.1")
        .ground("C1.2")
        .ground("U1.gnd")
        .wire("U1.ctrl", [320, 260], "C2.1")
        .ground("C2.2")
        .wire("U1.out", "C3.1")
        .wire("D1.cathode", "C3.2", "D2.anode")
        .wire("D2.cathode", "C4.1", "RL.1", [760, 220], "VM1.1")
        .ground("C4.2")
        .ground("RL.2")
        .ground("VM1.2")
        .label([320, 220], "osc", 3)
        .label([760, 220], "out", 3)
        .probes("osc", "out")
        .settings({ window: 50e-3, maxStep: 5e-6, start: "zero" })
        .done(),
  },
  {
    id: "optocoupler-isolation",
    title: "Optocoupler isolation",
    description:
      "S1 lights the infrared LED inside a PC817; its phototransistor then lets current through D1 on the 12 V side. Only light crosses the gap: no current flows from one side to the other (the simulator ties both returns to its one ground; a real board keeps them apart).",
    category: "Power",
    keywords: "optocoupler optoisolator pc817 isolation galvanic phototransistor led two supplies",
    level: "intermediate",
    tags: ["opto", "isolation", "pc817"],
    caption: [
      "Close S1: the LED inside U1 lights and its phototransistor turns D1 on.",
      "Only light crosses from the 5 V side to the 12 V side.",
    ],
    build: () =>
      new Sketch("optocoupler-isolation.mcusim")
        .add("V1", "dcVoltage", [40, 220], { params: { volts: 5 } })
        .add("S1", "switch", [120, 140])
        .add("R1", "resistor", [240, 140], { params: { ohms: 330 } })
        .add("U1", "opto", [360, 140], { model: "PC817" })
        .add("D1", "led", [480, 140], { rot: 2, model: "Green" })
        .add("R2", "resistor", [600, 140], { params: { ohms: 2.2e3 } })
        .add("V2", "dcVoltage", [680, 220], { params: { volts: 12 } })
        .wire("V1.1", [40, 140], "S1.1")
        .wire("S1.2", "R1.1")
        .wire("R1.2", "U1.A")
        .ground("U1.K")
        .ground("V1.2")
        .wire("U1.C", "D1.cathode")
        .wire("D1.anode", "R2.1")
        .wire("R2.2", [680, 140], "V2.1")
        .ground("U1.E")
        .ground("V2.2")
        // The currents on each side of the gap: in through R1, out through R2.
        .probes("i:R1", "i:R2")
        .done(),
  },
  {
    id: "solid-state-relay",
    title: "Solid-state relay switching AC",
    description:
      "Close S1 and about 8 mA through the SSR's input LED turns its output on: the 24 V AC lamp (100 Ω) gets the full sine. No contacts, no coil, and the control side stays isolated from the load.",
    category: "Power",
    keywords: "ssr solid state relay ac load lamp optical isolation switching mains",
    level: "intermediate",
    tags: ["ssr", "relay", "ac"],
    caption: [
      "Close S1: about 8 mA into K1's input switches the 24 V AC lamp on.",
      "No contacts and no coil; the control side stays isolated from the load.",
    ],
    build: () =>
      new Sketch("solid-state-relay.mcusim")
        .add("V1", "dcVoltage", [40, 220], { params: { volts: 5 } })
        .add("S1", "switch", [120, 140])
        .add("R1", "resistor", [240, 140], { params: { ohms: 470 } })
        .add("K1", "ssr", [360, 140])
        .add("RL", "resistor", [480, 220], { rot: 1, params: { ohms: 100 } })
        .add("V2", "sineVoltage", [640, 220], { params: { amplitude: 34, freq: 50 } })
        .wire("V1.1", [40, 140], "S1.1")
        .wire("S1.2", "R1.1")
        .wire("R1.2", "K1.1")
        .ground("K1.2")
        .ground("V1.2")
        .wire("K1.3", [640, 140], "V2.1")
        .wire("K1.4", [480, 160], "RL.1")
        .ground("RL.2")
        .ground("V2.2")
        .label([640, 140], "ac", 3)
        .label("RL.1", "lamp", 0)
        .probes("ac", "lamp")
        .settings({ window: 0.04 })
        .done(),
  },
  {
    id: "solar-charger",
    title: "Solar panel charging a battery",
    description:
      "A 6 V, 2 W panel charges a 4.8 V NiMH pack through a Schottky diode. Drag the sunlight slider: the charge current follows the light, and in the dark the diode stops the pack draining back.",
    category: "Power",
    keywords: "solar panel photovoltaic pv battery charging schottky blocking diode sunlight current",
    level: "basic",
    tags: ["solar", "battery", "diode"],
    caption: [
      "PV1 charges the 4.8 V pack through D1; AM1 reads the current.",
      "Drag the sunlight slider: the current follows the light, and D1 blocks it in the dark.",
    ],
    build: () =>
      new Sketch("solar-charger.mcusim")
        .add("PV1", "solar", [-20, 240])
        .add("VM1", "voltmeter", [200, 280], { rot: 1 })
        .add("D1", "diode", [300, 160], { model: "1N5819" })
        .add("AM1", "ammeter", [420, 160])
        .add("BAT1", "battery", [540, 240], { params: { volts: 4.8 } })
        .wire("PV1.+", [-20, 160], "D1.anode")
        .wire([200, 160], "VM1.1")
        .wire("D1.cathode", "AM1.+")
        .wire("AM1.2", [540, 160], "BAT1.1")
        .ground("PV1.2")
        .ground("VM1.2")
        .ground("BAT1.2")
        .label([-20, 160], "panel", 3)
        .probes("panel", "i:AM1")
        .done(),
  },
  {
    id: "cells-in-series",
    title: "Cells in series",
    description:
      "Three 1.5 V cells stacked + to − add up to 4.5 V, which drives about 96 mA through 47 Ω. The joins between the cells sit at 1.5 V and 3 V.",
    category: "Power",
    keywords: "battery cells series stack voltage add aa 1.5v pack",
    level: "basic",
    tags: ["battery", "series", "cells"],
    caption: [
      "Three 1.5 V cells stacked + to − give 4.5 V across R1.",
      "The joins between the cells sit at 1.5 V and 3 V.",
    ],
    build: () =>
      new Sketch("cells-in-series.mcusim")
        .add("BAT1", "battery", [120, 360], { params: { volts: 1.5 } })
        .add("BAT2", "battery", [120, 240], { params: { volts: 1.5 } })
        .add("BAT3", "battery", [120, 120], { params: { volts: 1.5 } })
        .add("AM1", "ammeter", [240, 40])
        .add("R1", "resistor", [360, 120], { rot: 1, params: { ohms: 47 } })
        .add("VM1", "voltmeter", [460, 120], { rot: 1 })
        .wire("BAT1.1", "BAT2.2")
        .wire("BAT2.1", "BAT3.2")
        .wire("BAT3.1", [120, 40], "AM1.1")
        .wire("AM1.2", [360, 40], "R1.1")
        .wire([360, 40], [460, 40], "VM1.1")
        .ground("BAT1.2")
        .ground("R1.2")
        .ground("VM1.2")
        .label([120, 300], "join1", 0)
        .label([120, 180], "join2", 0)
        .probes("join1", "join2")
        .done(),
  },
  // Kept from before: power stages with no matching subject in the list.
  {
    id: "half-bridge",
    title: "MOSFET half bridge with IR2104",
    description:
      "An IR2104 drives two IRF3205s from one 20 kHz logic signal, with a bootstrap supply for the high side and built-in dead time; the 10 Ω load sees a 24 V square wave.",
    category: "Power",
    keywords: "mosfet gate driver ir2104 bootstrap dead time pwm inverter motor buck switching",
    level: "advanced",
    tags: ["mosfet", "ir2104", "bootstrap"],
    supplyLabels: "VCC and SD of the IR2104 sit on either side of IN; a 12 V rail wire would cross the input",
    caption: [
      "U1 drives Q1 and Q2 in turn from FG1's 20 kHz signal; D1 and C1 power the high side.",
      "The 10 Ω load sees a 24 V square wave.",
    ],
    build: () =>
      new Sketch("half-bridge.mcusim")
        .add("U1", "ir2104", [300, 240])
        .add("Q1", "nmos", [520, 220], { model: "IRF3205" })
        .add("Q2", "nmos", [520, 360], { model: "IRF3205" })
        .add("FG1", "funcGen", [160, 320], { params: { wave: 1, freq: 20e3, amplitude: 2.5, offset: 2.5 } })
        .add("D1", "diode", [300, 120], { model: "1N4148" })
        .add("C1", "capacitor", [420, 160], { rot: 1, params: { farads: 1e-6 } })
        .add("RL", "resistor", [640, 340], { rot: 1, params: { ohms: 10 } })
        .add("V1", "dcVoltage", [-60, 240], { params: { volts: 12 } })
        .add("V2", "dcVoltage", [40, 240], { params: { volts: 24 } })
        .wire("FG1.out", [160, 220], "U1.IN")
        .ground("FG1.com")
        .label("U1.VCC", "vcc")
        .label("U1.SD", "vcc")
        .ground("U1.COM")
        .label("D1.anode", "vcc")
        .wire("D1.cathode", [380, 120], [380, 200], "U1.VB")
        .wire([380, 120], "C1.1")
        .wire("U1.HO", "Q1.gate")
        .wire("U1.VS", [440, 240], [440, 300], [540, 300])
        .wire("C1.2", [420, 240])
        .wire("Q1.source", "Q2.drain")
        .wire("U1.LO", [400, 280], [400, 360], "Q2.gate")
        .ground("Q2.source")
        .wire([540, 300], "RL.1")
        .ground("RL.2")
        .label("RL.1", "out")
        .probes("out")
        .label("V1.1", "vcc")
        .ground("V1.2")
        // The 24 V bus runs along the top to Q1's drain.
        .wire("V2.1", [40, 40], [540, 40], "Q1.drain")
        .ground("V2.2")
        .done(),
  },
  {
    id: "triac-dimmer",
    title: "TRIAC phase-control dimmer",
    description:
      "On 230 V, 50 Hz a 10 kΩ / 100 nF network fires a DB3 DIAC into a BT136 TRIAC part way through each half cycle, so the 100 Ω lamp gets only the rest. Change R2 to move the firing angle.",
    category: "Power",
    keywords: "triac diac thyristor dimmer phase angle control ac mains lamp scr",
    level: "advanced",
    tags: ["triac", "phase", "ac"],
    caption: [
      "R2 charges C1 until D1 fires Q1 part way through each half cycle.",
      "The lamp gets only the rest of the cycle: change R2 to move the firing point.",
    ],
    build: () =>
      new Sketch("triac-dimmer.mcusim")
        .add("V1", "sineVoltage", [80, 260], { params: { amplitude: 325, freq: 50 } })
        .add("RLAMP", "resistor", [200, 140], { params: { ohms: 100 } })
        .add("R2", "resistor", [360, 220], { rot: 1, params: { ohms: 10e3 } })
        .add("C1", "capacitor", [360, 340], { rot: 1, params: { farads: 100e-9 } })
        .add("D1", "diac", [400, 280], { model: "DB3" })
        .add("Q1", "triac", [480, 260], { rot: 1, model: "BT136-600" })
        .wire("V1.1", [80, 140], "RLAMP.1")
        .wire("RLAMP.2", [360, 140], [480, 140], "Q1.MT2")
        .wire("R2.1", [360, 140])
        .wire("R2.2", "D1.A1")
        .wire("D1.A1", "C1.1")
        .wire("V1.2", [80, 420], [360, 420], [480, 420], "Q1.MT1")
        .wire("C1.2", [360, 420])
        .ground([220, 420])
        .label([80, 140], "line", 3)
        .label([480, 140], "triac", 3)
        .probes("line", "triac")
        .done(),
  },
];
