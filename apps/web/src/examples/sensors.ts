/**
 * Sensors read by analog circuits: light, temperature, motion, gas, moisture, distance.
 * Add an example here and its simulation check in `tests/sensors.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { PartKind } from "@/parts/registry";
import type { Example } from "./types";
import { Sketch } from "./build";

/** A DC supply at `at` with its + pin labelled `net` and its − pin grounded. */
const supply = (s: Sketch, at: Pt, volts = 5, net = "vcc", id = "V1") =>
  s.add(id, "dcVoltage", at, { params: { volts } }).label(`${id}.1`, net).ground(`${id}.2`);

/**
 * An LED and its series resistor hanging from `vcc` above point `[x, y]`
 * (a transistor's collector or a comparator's output), wired down to it.
 */
function ledFrom(s: Sketch, [x, y]: Pt, ohms: number, model = "Red", led = "D1", res = "R3") {
  return s
    .add(res, "resistor", [x, y - 180], { rot: 1, params: { ohms } })
    .add(led, "led", [x, y - 80], { rot: 1, model })
    .label(`${res}.1`, "vcc")
    .wire(`${res}.2`, `${led}.anode`)
    .wire(`${led}.cathode`, [x, y]);
}

/**
 * A three-pin sensor module (VCC, OUT, GND along its bottom edge) at `[x, y]`:
 * VCC goes to a `vcc` label on the left, GND to a ground on the right, and
 * OUT is wired down to `[x, y + 60]`, where the caller carries it on.
 */
function module3(s: Sketch, id: string, kind: PartKind, [x, y]: Pt, params?: Record<string, number>) {
  return s
    .add(id, kind, [x, y], { params })
    .wire(`${id}.1`, [x - 20, y + 40], [x - 60, y + 40])
    .label([x - 60, y + 40], "vcc", 2)
    .wire(`${id}.3`, [x + 20, y + 20], [x + 60, y + 20])
    .ground([x + 60, y + 20])
    .wire(`${id}.2`, [x, y + 60]);
}

/** `top` over a 10 kΩ resistor across 5 V, the middle read by a voltmeter and labelled `out`. */
function dividerMeter(name: string, kind: PartKind, params: Record<string, number>) {
  const id = kind === "ldr" ? "LDR1" : "TH1";
  return supply(new Sketch(name), [80, 260])
    .add(id, kind, [240, 200], { rot: 1, params })
    .add("R1", "resistor", [240, 320], { rot: 1, params: { ohms: 10e3 } })
    .add("VM1", "voltmeter", [360, 300], { rot: 1 })
    .label(`${id}.1`, "vcc")
    .wire(`${id}.2`, "R1.1")
    .ground("R1.2")
    .wire([240, 260], "VM1.1")
    .ground("VM1.2")
    .label([240, 260], "out", 2)
    .done();
}

/** A comparator at `at` powered from `vcc`, with nets `minus` and `plus` on its inputs. */
const comparator = (s: Sketch, at: Pt, minus: string, plus: string) =>
  s
    .add("U1", "comparator", at, { model: "LM393" })
    .label("U1.2", minus)
    .label("U1.1", plus)
    .label("U1.4", "vcc")
    .ground("U1.5");

/** A potentiometer across 5 V at `at` (end 1 grounded), its wiper labelled `net`. */
const setPoint = (s: Sketch, at: Pt, position: number, net = "set") =>
  s
    .add("RV1", "potentiometer", at, { params: { ohms: 10e3, position } })
    .ground("RV1.1")
    .label("RV1.3", "vcc")
    .label("RV1.2", net);

export const SENSORS: Example[] = [
  {
    id: "ldr-light-divider",
    title: "Light sensor divider",
    description:
      "An LDR over a 10 kΩ resistor gives a voltage that rises with light: 2.5 V at 10 lx, where the LDR is also 10 kΩ. Drag the LDR's light slider and read the meter.",
    category: "Sensors",
    keywords: "ldr photoresistor light sensor voltage divider lux voltmeter",
    level: "basic",
    tags: ["ldr", "divider", "light"],
    build: () => dividerMeter("ldr-light-divider.mcusim", "ldr", { lux: 10 }),
  },
  {
    id: "ldr-night-light",
    title: "LDR night light",
    description:
      "In daylight the LDR holds Q1's base below 0.6 V. Drag the LDR's slider toward dark: below about 15 lx Q1 turns on and the LED lights.",
    category: "Sensors",
    keywords: "ldr photoresistor dark activated night lamp npn transistor switch automatic",
    level: "basic",
    tags: ["ldr", "bjt", "led"],
    hint: "Drag LDR1's light slider toward dark",
    build: () =>
      ledFrom(
        supply(new Sketch("ldr-night-light.mcusim"), [80, 260])
          .add("R1", "resistor", [240, 200], { rot: 1, params: { ohms: 47e3 } })
          .add("LDR1", "ldr", [240, 320], { rot: 1, params: { lux: 100 } })
          .add("R2", "resistor", [340, 260], { params: { ohms: 4.7e3 } })
          .add("Q1", "npn", [440, 260], { model: "2N3904" })
          .label("R1.1", "vcc")
          .wire("R1.2", "LDR1.1")
          .ground("LDR1.2")
          .wire([240, 260], "R2.1")
          .wire("R2.2", "Q1.base")
          .ground("Q1.emitter"),
        [460, 220],
        330,
      ).done(),
  },
  {
    id: "ntc-thermometer",
    title: "NTC thermometer",
    description:
      "A 10 kΩ NTC thermistor over 10 kΩ gives 2.5 V at 25 °C; warmer, its resistance falls and the voltage rises (3.7 V at 50 °C). Drag the thermistor's temperature slider.",
    category: "Sensors",
    keywords: "ntc thermistor temperature sensor divider b3950 voltmeter",
    level: "basic",
    tags: ["ntc", "temperature", "divider"],
    build: () => dividerMeter("ntc-thermometer.mcusim", "ntc", { temp: 25 }),
  },
  {
    id: "over-temperature-alarm",
    title: "Over-temperature alarm",
    description:
      "An LM393 compares the NTC divider with RV1's set point (3.5 V, about 45 °C). Drag the thermistor above it: the output lets go, Q1 turns on and the buzzer and LED come on.",
    category: "Sensors",
    keywords: "ntc thermistor comparator lm393 threshold set point buzzer alarm overheat",
    level: "intermediate",
    tags: ["comparator", "ntc", "alarm"],
    hint: "Drag TH1 above about 45 °C",
    build: () =>
      ledFrom(
        setPoint(
          comparator(
            supply(new Sketch("over-temperature-alarm.mcusim"), [80, 300]),
            [400, 300],
            "set",
            "temp",
          ),
          [220, 480],
          0.7,
        )
          .add("TH1", "ntc", [220, 200], { rot: 1 })
          .add("R1", "resistor", [220, 320], { rot: 1, params: { ohms: 10e3 } })
          .label("TH1.1", "vcc")
          .wire("TH1.2", "R1.1")
          .ground("R1.2")
          .label([220, 260], "temp", 2)
          .add("R2", "resistor", [480, 220], { rot: 1, params: { ohms: 10e3 } })
          .add("R4", "resistor", [540, 300], { params: { ohms: 4.7e3 } })
          .add("Q1", "npn", [640, 300], { model: "2N2222A" })
          .add("BZ1", "buzzer", [660, 200], { rot: 1, model: "active" })
          .label("R2.1", "vcc")
          .wire("U1.out", "R4.1")
          .wire("R2.2", [480, 300])
          .wire("R4.2", "Q1.base")
          .ground("Q1.emitter")
          .label("BZ1.1", "vcc")
          .wire("BZ1.2", "Q1.collector"),
        [760, 260],
        330,
      )
        .wire([760, 260], "Q1.collector")
        .done(),
  },
  {
    id: "photodiode-amplifier",
    title: "Photodiode amplifier",
    description:
      "A transimpedance amplifier: the photodiode's 50 nA per lux flows through the 100 kΩ feedback resistor, so out = 5 mV per lux while the diode sits at 0 V. Drag the light slider and read the meter.",
    category: "Sensors",
    keywords: "photodiode transimpedance tia op-amp tl072 light current to voltage feedback bpw34",
    level: "advanced",
    tags: ["photodiode", "op-amp", "tia"],
    build: () =>
      supply(new Sketch("photodiode-amplifier.mcusim"), [80, 200])
        .add("V2", "dcVoltage", [80, 360])
        .wire("V2.1", [80, 300], [140, 300])
        .ground([140, 300])
        .label("V2.2", "vee")
        .add("D1", "photodiode", [220, 340], { rot: 3, params: { lux: 100 } })
        .add("U1", "opamp", [400, 320], { model: "TL072" })
        .add("RF", "resistor", [400, 200], { params: { ohms: 100e3 } })
        .add("CF", "capacitor", [400, 140], { params: { farads: 10e-12 } })
        .add("VM1", "voltmeter", [520, 400], { rot: 1 })
        .ground("D1.anode")
        .wire("D1.cathode", "U1.2")
        .wire("U1.1", [320, 340], [320, 380])
        .ground([320, 380])
        .label("U1.4", "vcc")
        .label("U1.5", "vee")
        .wire("U1.2", "RF.1", "CF.1")
        .wire("U1.out", "RF.2", "CF.2")
        .wire("U1.out", [520, 320], "VM1.1")
        .ground("VM1.2")
        .label([520, 320], "out")
        .done(),
  },
  {
    id: "pir-motion-light",
    title: "PIR motion light",
    description:
      "Click the PIR module while running to signal motion: its 3.3 V output turns Q1 on and the white LED lights. A real module keeps its output high for a set time after the last movement.",
    category: "Sensors",
    keywords: "pir motion sensor hc-sr501 presence lamp npn transistor automatic light",
    level: "basic",
    tags: ["pir", "motion", "bjt"],
    build: () =>
      ledFrom(
        module3(supply(new Sketch("pir-motion-light.mcusim"), [80, 280]), "U1", "pir", [240, 240])
          .add("R1", "resistor", [360, 300], { params: { ohms: 1e3 } })
          .add("Q1", "npn", [460, 300], { model: "2N2222A" })
          .wire([240, 300], "R1.1")
          .wire("R1.2", "Q1.base")
          .ground("Q1.emitter"),
        [480, 260],
        100,
        "White",
      ).done(),
  },
  {
    id: "door-alarm",
    title: "Door alarm",
    description:
      "S1 stands in for a reed switch, held closed by the door's magnet. Open S1 (the door opens) and R2 turns Q1 on, sounding the buzzer.",
    category: "Sensors",
    keywords: "door alarm reed switch magnet buzzer npn transistor security intruder",
    level: "basic",
    tags: ["alarm", "switch", "buzzer"],
    build: () =>
      supply(new Sketch("door-alarm.mcusim"), [80, 260])
        .add("R1", "resistor", [240, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("S1", "switch", [240, 300], { rot: 1, params: { closed: 1 } })
        .add("R2", "resistor", [320, 240], { params: { ohms: 4.7e3 } })
        .add("Q1", "npn", [440, 240], { model: "2N2222A" })
        .add("BZ1", "buzzer", [460, 120], { rot: 1, model: "active" })
        .label("R1.1", "vcc")
        .wire("R1.2", "S1.1")
        .ground("S1.2")
        .wire([240, 240], "R2.1")
        .wire("R2.2", "Q1.base")
        .ground("Q1.emitter")
        .label("BZ1.1", "vcc")
        .wire("BZ1.2", "Q1.collector")
        .note([160, 400], "S1: the reed switch", { size: 14 })
        .done(),
  },
  {
    id: "gas-alarm",
    title: "Gas alarm",
    description:
      "The MQ-2 module's output rises with gas. Above RV1's 2.0 V (about 420 ppm) the LM393 output goes low and lights the LED; drag the sensor's ppm slider up from clean air.",
    category: "Sensors",
    keywords: "gas sensor mq-2 smoke lpg comparator lm393 threshold alarm led",
    level: "intermediate",
    tags: ["gas", "comparator", "alarm"],
    hint: "Drag U2's gas slider up past about 420 ppm",
    build: () =>
      ledFrom(
        setPoint(
          comparator(
            module3(supply(new Sketch("gas-alarm.mcusim"), [80, 300]), "U2", "gasSensor", [240, 260], {
              ppm: 100,
            }).label([240, 320], "gas", 1),
            [460, 320],
            "gas",
            "set",
          ),
          [240, 460],
          0.4,
        ),
        [580, 320],
        1e3,
      )
        .wire("U1.out", [580, 320])
        .done(),
  },
  {
    id: "dry-soil-alert",
    title: "Dry soil alert",
    description:
      "Wet soil conducts and holds the BC517 Darlington's base low. As the probe dries (drag its moisture slider below about 30 %) the 220 kΩ resistor pulls the base up and the LED lights.",
    category: "Sensors",
    keywords: "soil moisture probe plant watering dry darlington bc517 transistor led",
    level: "intermediate",
    tags: ["soil", "darlington", "led"],
    build: () =>
      ledFrom(
        supply(new Sketch("dry-soil-alert.mcusim"), [80, 360])
          .add("R1", "resistor", [240, 300], { rot: 1, params: { ohms: 220e3 } })
          .add("SP1", "soilProbe", [240, 420], { rot: 1, params: { moisture: 60 } })
          .add("Q1", "darlington", [400, 360], { model: "BC517" })
          .label("R1.1", "vcc")
          .wire("R1.2", "SP1.1")
          .ground("SP1.2")
          .wire([240, 360], "Q1.base")
          .ground("Q1.emitter"),
        [420, 320],
        330,
      ).done(),
  },
  {
    id: "ultrasonic-distance",
    title: "Ultrasonic distance",
    description:
      "A 20 µs pulse every 60 ms triggers the HC-SR04; its echo pulse lasts the sound's round trip, 58 µs per cm (2.9 ms at 50 cm). Drag the distance slider and watch the echo width on the scope.",
    category: "Sensors",
    keywords: "hc-sr04 ultrasonic sonar range distance echo trigger pulse width oscilloscope",
    level: "intermediate",
    tags: ["ultrasonic", "pulse", "scope"],
    hint: "Drag US1's distance slider; watch the echo",
    build: () =>
      supply(new Sketch("ultrasonic-distance.mcusim"), [80, 200])
        .add("US1", "hcsr04", [320, 240])
        .add("V2", "pulseVoltage", [200, 380], {
          params: { v1: 0, v2: 5, period: 60e-3, width: 20e-6, delay: 1e-3 },
        })
        .add("OSC1", "scope", [600, 360])
        .wire("US1.VCC", [290, 260], [250, 260])
        .label([250, 260], "vcc", 2)
        .wire("US1.Trig", [310, 340], "V2.1")
        .ground("V2.2")
        .wire("US1.Echo", [330, 340], "OSC1.B")
        .wire("US1.Gnd", [350, 260], [400, 260])
        .ground([400, 260])
        .label([310, 340], "trig", 1)
        .label("OSC1.A", "trig")
        .label([440, 340], "echo", 3)
        .ground("OSC1.REF")
        .settings({ window: 5e-3 })
        .done(),
  },
];
