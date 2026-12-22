/**
 * Sensors read by analog circuits: light, temperature, motion, gas, moisture, distance.
 * Add an example here and its simulation check in `tests/sensors.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { PartKind } from "@/parts/registry";
import type { Example } from "./types";
import { Sketch } from "./build";

/** The supply rail's height: every supply pin reaches it by a wire. */
const RAIL = 100;

/** A 5 V source `V1` at `at`, its − pin grounded; the caller runs its + pin up to the rail. */
const source = (sketch: Sketch, at: Pt) =>
  sketch.add("V1", "dcVoltage", at, { params: { volts: 5 } }).ground("V1.2");

/**
 * An LED D1 and its series resistor R3 hanging from the rail at x (R3's top is on the rail, for
 * the caller's rail wire to end on), D1's cathode wired down to `[x, y]` (a transistor's
 * collector or a comparator's output, y >= 280).
 */
function ledFrom(sketch: Sketch, [x, y]: Pt, ohms: number, model = "Red") {
  sketch
    .add("R3", "resistor", [x, RAIL + 40], { rot: 1, params: { ohms } })
    .add("D1", "led", [x, RAIL + 140], { rot: 1, model })
    .wire("R3.2", "D1.anode");
  return y > RAIL + 180 ? sketch.wire("D1.cathode", [x, y]) : sketch;
}

/**
 * A three-pin sensor module (VCC, OUT, GND along its bottom edge) at `[x, y]`: VCC is wired round
 * the left of the module up to the rail at x − 60 (a corner of the caller's rail wire), GND to a
 * ground on the right, and OUT down to `[x, y + 60]`, where the caller carries it on.
 */
function module3(sketch: Sketch, id: string, kind: PartKind, [x, y]: Pt, params?: Record<string, number>) {
  return sketch
    .add(id, kind, [x, y], { params })
    .wire(`${id}.1`, [x - 20, y + 40], [x - 60, y + 40], [x - 60, RAIL])
    .wire(`${id}.3`, [x + 20, y + 20], [x + 60, y + 20])
    .ground([x + 60, y + 20])
    .wire(`${id}.2`, [x, y + 60]);
}

/** `top` over a 10 kΩ resistor across 5 V, the middle read by a voltmeter and labelled `out`. */
function dividerMeter(name: string, kind: PartKind, params: Record<string, number>) {
  const id = kind === "ldr" ? "LDR1" : "TH1";
  return source(new Sketch(name), [80, 260])
    .add(id, kind, [240, 200], { rot: 1, params })
    .add("R1", "resistor", [240, 320], { rot: 1, params: { ohms: 10e3 } })
    .add("VM1", "voltmeter", [360, 300], { rot: 1 })
    .wire("V1.1", [80, 160], `${id}.1`)
    .wire(`${id}.2`, "R1.1")
    .ground("R1.2")
    .wire([240, 260], "VM1.1")
    .ground("VM1.2")
    .label([240, 260], "out", 2)
    .probes("out")
    .done();
}

/** An LM393 `U1` at `at`, ground on V−, with nets `minus` and `plus` on its inputs; V+ is the caller's. */
const comparator = (sketch: Sketch, at: Pt, minus: string, plus: string) =>
  sketch
    .add("U1", "comparator", at, { model: "LM393" })
    .label("U1.2", minus)
    .label("U1.1", plus)
    .ground("U1.5");

/** A potentiometer across 5 V at `at`: end 1 grounded, the wiper's net `net` on a flag up; end 2 is the caller's. */
const setPoint = (sketch: Sketch, at: Pt, position: number, net = "set") =>
  sketch
    .add("RV1", "potentiometer", at, { params: { ohms: 10e3, position }, nameSide: "below" })
    .ground("RV1.1")
    .label("RV1.2", net, 3);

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
    caption: [
      "LDR1 and R1 divide 5 V: more light, lower LDR1's resistance and a higher out.",
      "Drag LDR1's light slider and read VM1.",
    ],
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
    caption: [
      "In daylight LDR1 holds Q1's base below 0.6 V.",
      "Drag LDR1 toward dark: below about 15 lx Q1 turns on and D1 lights.",
    ],
    build: () =>
      ledFrom(
        source(new Sketch("ldr-night-light.mcusim"), [80, 300])
          .add("R1", "resistor", [240, 280], { rot: 1, params: { ohms: 47e3 } })
          .add("LDR1", "ldr", [240, 400], { rot: 1, params: { lux: 100 } })
          .add("R2", "resistor", [320, 340], { params: { ohms: 4.7e3 } })
          .add("Q1", "npn", [440, 340], { model: "2N3904" })
          .wire("R1.2", "LDR1.1")
          .ground("LDR1.2")
          .wire([240, 340], "R2.1")
          .wire("R2.2", "Q1.base")
          .ground("Q1.emitter"),
        [460, 300],
        330,
      )
        .wire("V1.1", [80, RAIL], [240, RAIL], "R3.1")
        .wire([240, RAIL], "R1.1")
        .label([240, 340], "sense", 2)
        .probes("sense")
        .done(),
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
    caption: [
      "TH1 and R1 divide 5 V: 2.5 V at 25 °C, more as TH1 warms up.",
      "Drag TH1's temperature slider and read VM1.",
    ],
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
    caption: [
      "U1 compares the NTC divider (temp) with RV1's set point (set), about 45 °C.",
      "Above it Q1 turns on the buzzer and D1.",
    ],
    build: () =>
      ledFrom(
        setPoint(
          comparator(
            source(new Sketch("over-temperature-alarm.mcusim"), [80, 320]),
            [480, 320],
            "set",
            "temp",
          ),
          [360, 240],
          0.7,
        )
          .add("TH1", "ntc", [180, 240], { rot: 1 })
          .add("R1", "resistor", [180, 360], { rot: 1, params: { ohms: 10e3 } })
          .wire("TH1.2", "R1.1")
          .ground("R1.2")
          .label([180, 300], "temp", 0)
          .add("R2", "resistor", [560, 220], { rot: 1, params: { ohms: 10e3 } })
          .add("R4", "resistor", [620, 320], { params: { ohms: 4.7e3 } })
          .add("Q1", "npn", [720, 320], { model: "2N2222A" })
          .add("BZ1", "buzzer", [740, 200], { rot: 1, model: "active" })
          .wire("U1.out", [560, 320], "R4.1")
          .wire("R2.2", [560, 320])
          .wire("R4.2", "Q1.base")
          .ground("Q1.emitter")
          .wire("BZ1.2", "Q1.collector"),
        [840, 280],
        330,
      )
        .wire("V1.1", [80, RAIL], [180, RAIL], [400, RAIL], [480, RAIL], [560, RAIL], [740, RAIL], "R3.1")
        .wire([180, RAIL], "TH1.1")
        .wire("RV1.3", [400, RAIL])
        .wire("U1.4", [480, RAIL])
        .wire("R2.1", [560, RAIL])
        .wire("BZ1.1", [740, RAIL])
        .wire("D1.cathode", "Q1.collector")
        .probes("temp", "set")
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
    supplyLabels: "the feedback loop over the op-amp encloses V+; a rail wire would cross it",
    caption: [
      "D1's light current flows through RF, so out rises 5 mV per lux.",
      "U1 holds D1 at 0 V: drag the light slider and read VM1.",
    ],
    build: () =>
      source(new Sketch("photodiode-amplifier.mcusim"), [80, 200])
        .label("V1.1", "vcc")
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
        .probes("out")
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
    caption: [
      "Click U1 while running to signal motion.",
      "Its output turns Q1 on and the white LED D1 lights.",
    ],
    build: () =>
      ledFrom(
        module3(source(new Sketch("pir-motion-light.mcusim"), [80, 300]), "U1", "pir", [240, 240])
          .add("R1", "resistor", [360, 340], { params: { ohms: 1e3 } })
          .add("Q1", "npn", [460, 340], { model: "2N2222A" })
          .wire([240, 300], [240, 340], "R1.1")
          .wire("R1.2", "Q1.base")
          .ground("Q1.emitter"),
        [480, 300],
        100,
        "White",
      )
        .wire("V1.1", [80, RAIL], [180, RAIL], "R3.1")
        .label([280, 340], "motion", 1)
        .probes("motion")
        .done(),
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
    caption: [
      "S1 stands in for a reed switch, held closed by the door's magnet.",
      "Open S1: R2 turns Q1 on and the buzzer sounds.",
    ],
    build: () =>
      source(new Sketch("door-alarm.mcusim"), [80, 260])
        .add("R1", "resistor", [240, 180], { rot: 1, params: { ohms: 10e3 } })
        .add("S1", "switch", [240, 300], { rot: 1, params: { closed: 1 } })
        .add("R2", "resistor", [320, 240], { params: { ohms: 4.7e3 } })
        .add("Q1", "npn", [440, 240], { model: "2N2222A" })
        .add("BZ1", "buzzer", [460, 140], { rot: 1, model: "active" })
        .wire("V1.1", [80, RAIL], [240, RAIL], "BZ1.1")
        .wire([240, RAIL], "R1.1")
        .wire("R1.2", "S1.1")
        .ground("S1.2")
        .wire([240, 240], "R2.1")
        .wire("R2.2", "Q1.base")
        .ground("Q1.emitter")
        .wire("BZ1.2", "Q1.collector")
        .label([240, 240], "door", 2)
        .probes("door")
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
    caption: [
      "U1 compares the sensor's output (gas) with RV1's set point (set), 2.0 V.",
      "Above it the output goes low and D1 lights.",
    ],
    build: () =>
      ledFrom(
        setPoint(
          comparator(
            module3(source(new Sketch("gas-alarm.mcusim"), [80, 320]), "U2", "gasSensor", [240, 260], {
              ppm: 100,
            }).label([240, 320], "gas", 1),
            [520, 320],
            "gas",
            "set",
          ),
          [400, 240],
          0.4,
        ),
        [620, 320],
        1e3,
      )
        .wire("V1.1", [80, RAIL], [180, RAIL], [440, RAIL], [520, RAIL], "R3.1")
        .wire("RV1.3", [440, RAIL])
        .wire("U1.4", [520, RAIL])
        .wire("U1.out", [620, 320])
        .probes("gas", "set")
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
    caption: [
      "Wet soil holds Q1's base low; as SP1 dries, R1 pulls it up.",
      "Drag SP1's moisture below about 30 %: D1 lights.",
    ],
    build: () =>
      ledFrom(
        source(new Sketch("dry-soil-alert.mcusim"), [80, 360])
          .add("R1", "resistor", [240, 300], { rot: 1, params: { ohms: 220e3 } })
          .add("SP1", "soilProbe", [240, 420], { rot: 1, params: { moisture: 60 } })
          .add("Q1", "darlington", [400, 360], { model: "BC517" })
          .wire("R1.2", "SP1.1")
          .ground("SP1.2")
          .wire([240, 360], "Q1.base")
          .ground("Q1.emitter"),
        [420, 320],
        330,
      )
        .wire("V1.1", [80, RAIL], [240, RAIL], "R3.1")
        .wire([240, RAIL], "R1.1")
        .label([340, 360], "soil", 1)
        .probes("soil")
        .done(),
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
    caption: [
      "V2 triggers US1 every 60 ms; the echo pulse lasts 58 µs per cm of distance.",
      "Drag US1's distance slider and watch the echo width on the scope.",
    ],
    build: () =>
      source(new Sketch("ultrasonic-distance.mcusim"), [80, 300])
        .add("US1", "hcsr04", [320, 240])
        .add("V2", "pulseVoltage", [200, 380], {
          params: { v1: 0, v2: 5, period: 60e-3, width: 20e-6, delay: 1e-3 },
        })
        .wire("V1.1", [290, 260], "US1.VCC")
        .wire("US1.Trig", [310, 340], "V2.1")
        .ground("V2.2")
        .wire("US1.Echo", [330, 340], [440, 340])
        .wire("US1.Gnd", [350, 260], [400, 260])
        .ground([400, 260])
        .label([260, 340], "trig", 3)
        .label([440, 340], "echo", 3)
        .probes("trig", "echo")
        .settings({ window: 0.12 })
        .done(),
  },
];
