/**
 * First circuits: Ohm's law, dividers, LEDs, switches and sources.
 * Add an example here and its simulation check in `tests/basics.sim.test.ts`.
 */
import type { Example } from "./types";
import { Sketch, type At, type PartOptions } from "./build";
import type { PartKind } from "@/parts/registry";

/** A part for `column`: id, kind and options. */
type Spec = [string, PartKind, PartOptions?];

/**
 * A vertical branch at `x` hanging from the top rail (y 120): `upper` stands at y 200, `lower`
 * at y 320, both pin 1 up; the foot of `lower` is grounded.
 */
function column(sketch: Sketch, x: number, [uid, ukind, uo]: Spec, [lid, lkind, lo]: Spec): Sketch {
  return sketch
    .add(uid, ukind, [x, 200], { rot: 1, ...uo })
    .add(lid, lkind, [x, 320], { rot: 1, ...lo })
    .wire(`${uid}.2`, `${lid}.1`)
    .ground(`${lid}.2`);
}

/** The top rail (y 120) from `from` over the branches at `xs`, down into their `tops`. */
function rail(sketch: Sketch, from: At, xs: number[], tops: string[]): Sketch {
  xs.forEach((x, k) => sketch.wire(k ? [xs[k - 1], 120] : from, [x, 120], tops[k]));
  return sketch;
}

/**
 * A source at [100, y], its − pin grounded, feeding a series string along the top rail (y 120);
 * `y` is 240 beside the tall `column` branches.
 */
function loop(name: string, kind: PartKind, volts: number, id = "V1", y = 200): Sketch {
  return new Sketch(name).add(id, kind, [100, y], { params: { volts } }).ground(`${id}.2`);
}

export const BASICS: Example[] = [
  {
    id: "voltage-divider",
    title: "Voltage divider",
    description:
      "Two resistors split 9 V into 5.4 V; the voltmeter reads the tap. Change R1 or R2 and watch it move.",
    category: "Basics",
    keywords: "ohm resistor ratio dc voltmeter",
    level: "basic",
    tags: ["resistor", "divider", "dc"],
    caption: [
      "R1 and R2 split the 9 V: the tap sits at 9 V × R2 / (R1 + R2), about 5.4 V.",
      "Change R1 or R2 and watch VM1 follow.",
    ],
    build: () =>
      new Sketch("voltage-divider.mcusim")
        .add("V1", "dcVoltage", [100, 200], { params: { volts: 9 } })
        .add("R1", "resistor", [220, 120], { params: { ohms: 2.2e3 } })
        .add("R2", "resistor", [300, 200], { rot: 1, params: { ohms: 3.3e3 } })
        .add("VM1", "voltmeter", [420, 200], { rot: 1 })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", [300, 120], "R2.1")
        .wire([300, 120], [420, 120], "VM1.1")
        .ground("V1.2")
        .ground("R2.2")
        .ground("VM1.2")
        .label([360, 120], "out", 3)
        .probes("out")
        .done(),
  },
  {
    id: "led-potentiometer",
    title: "LED with resistor and potentiometer",
    description:
      "A 220 Ω resistor limits the LED current and a 1 kΩ potentiometer adds more resistance. Drag the wiper while running and read the current on the ammeter.",
    category: "Basics",
    keywords: "led brightness current limit rheostat dimmer ammeter",
    level: "basic",
    tags: ["led", "dimmer", "current"],
    caption: [
      "R1 limits the LED current and RV1 adds up to 1 kΩ more.",
      "Drag RV1's slider while it runs: AM1 and the LED's brightness follow.",
    ],
    build: () =>
      loop("led-potentiometer.mcusim", "dcVoltage", 5)
        .add("R1", "resistor", [220, 120], { params: { ohms: 220 } })
        .add("RV1", "potentiometer", [340, 120], { params: { ohms: 1e3, position: 0.3 }, nameSide: "below" })
        .add("AM1", "ammeter", [460, 120])
        .add("D1", "led", [560, 200], { rot: 1, model: "Red" })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", "RV1.end 1")
        .wire("RV1.wiper", [380, 80], "RV1.end 2")
        .wire("RV1.end 2", "AM1.1")
        .wire("AM1.2", [560, 120], "D1.anode")
        .ground("D1.cathode")
        .probes("i:D1")
        .done(),
  },
  {
    id: "led-blink",
    title: "Blinking LED",
    description:
      "A 1 Hz square wave switches a red LED through 330 Ω: half a second on, half a second off. Change the source's period to blink faster.",
    category: "Basics",
    keywords: "flash pulse square wave on off timing",
    level: "basic",
    tags: ["led", "pulse", "blink"],
    caption: [
      "V1 switches between 0 V and 5 V once a second: the LED is on for half of it.",
      "Shorten V1's period to blink faster.",
    ],
    build: () =>
      new Sketch("led-blink.mcusim")
        .add("V1", "pulseVoltage", [100, 200], {
          params: { v1: 0, v2: 5, period: 1, width: 0.5, rise: 1e-3, fall: 1e-3 },
        })
        .add("R1", "resistor", [220, 120], { params: { ohms: 330 } })
        .add("D1", "led", [340, 200], { rot: 1, model: "Red" })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", [340, 120], "D1.anode")
        .ground("V1.2")
        .ground("D1.cathode")
        .label([100, 120], "in", 2)
        .label([300, 120], "led", 3)
        .probes("in", "led")
        .done(),
  },
  {
    id: "ohms-law",
    title: "Ohm's law",
    description:
      "12 V across 1 kΩ drives 12 mA: the ammeter shows I and the voltmeter V, and V / I gives R. Change the voltage or the resistor and check that the ratio holds.",
    category: "Basics",
    keywords: "voltage current resistance ammeter voltmeter v=ir",
    level: "basic",
    tags: ["ohm", "resistor", "meter"],
    caption: [
      "AM1 reads the current through R1 and VM1 the voltage across it.",
      "V / I gives R: change V1 or R1 and check that the ratio holds.",
    ],
    build: () =>
      loop("ohms-law.mcusim", "dcVoltage", 12)
        .add("AM1", "ammeter", [220, 120])
        .add("R1", "resistor", [340, 200], { rot: 1, params: { ohms: 1e3 } })
        .add("VM1", "voltmeter", [460, 200], { rot: 1 })
        .wire("V1.1", [100, 120], "AM1.1")
        .wire("AM1.2", [340, 120], "R1.1")
        .wire([340, 120], [460, 120], "VM1.1")
        .ground("R1.2")
        .ground("VM1.2")
        .label([400, 120], "v", 3)
        .probes("v", "i:R1")
        .done(),
  },
  {
    id: "series-resistors",
    title: "Resistors in series",
    description:
      "1 k, 2.2 k and 4.7 kΩ in a row add up to 7.9 kΩ, so 9 V drives about 1.14 mA through all three. The bigger the resistor, the bigger its share of the 9 V on the voltmeters.",
    category: "Basics",
    keywords: "series total resistance voltage drop kirchhoff voltage law kvl",
    level: "basic",
    tags: ["resistor", "series", "kvl"],
    caption: [
      "One current flows through R1, R2 and R3; each takes a share of the 9 V.",
      "The bigger the resistor, the more its voltmeter reads.",
    ],
    build: () => {
      const sketch = loop("series-resistors.mcusim", "dcVoltage", 9)
        .add("AM1", "ammeter", [220, 120])
        .wire("V1.1", [100, 120], "AM1.1");
      [1e3, 2.2e3, 4.7e3].forEach((ohms, k) => {
        const x = 340 + 120 * k;
        sketch
          .add(`R${k + 1}`, "resistor", [x, 120], { params: { ohms } })
          .add(`VM${k + 1}`, "voltmeter", [x, 40])
          .wire(k ? `R${k}.2` : "AM1.2", `R${k + 1}.1`)
          .wire(`VM${k + 1}.1`, `R${k + 1}.1`)
          .wire(`VM${k + 1}.2`, `R${k + 1}.2`);
      });
      return sketch
        .wire("R3.2", [620, 240])
        .ground([620, 240])
        .label([400, 120], "a", 1)
        .label([520, 120], "b", 1)
        .probes("a", "b")
        .done();
    },
  },
  {
    id: "parallel-resistors",
    title: "Resistors in parallel",
    description:
      "6 V sits across 1 k, 2.2 k and 4.7 kΩ side by side. Each ammeter shows V / R for its branch, and the total is their sum: about 10 mA, as from one 600 Ω resistor.",
    category: "Basics",
    keywords: "parallel branch current total resistance ammeter",
    level: "basic",
    tags: ["resistor", "parallel", "current"],
    caption: [
      "Each branch takes V / R from the same 6 V; AM4 reads the sum of the three.",
      "Change one resistor: only its own branch current changes.",
    ],
    build: () => {
      const sketch = loop("parallel-resistors.mcusim", "dcVoltage", 6, "V1", 240).add(
        "AM4",
        "ammeter",
        [220, 120],
      );
      const xs = [340, 460, 580];
      xs.forEach((x, k) =>
        column(
          sketch,
          x,
          [`AM${k + 1}`, "ammeter"],
          [`R${k + 1}`, "resistor", { params: { ohms: [1e3, 2.2e3, 4.7e3][k] } }],
        ),
      );
      return rail(sketch.wire("V1.1", [100, 120], "AM4.1"), "AM4.2", xs, ["AM1.1", "AM2.1", "AM3.1"])
        .label([300, 120], "v", 3)
        .probes("v")
        .done();
    },
  },
  {
    id: "kirchhoff-current-law",
    title: "Kirchhoff's current law",
    description:
      "The current from R1 splits at node x into R2 and R3: the two lower ammeters always add up to the top one. Change any resistor and the sum still holds.",
    category: "Basics",
    keywords: "kcl node junction current split sum ammeter",
    level: "basic",
    tags: ["kcl", "current", "node"],
    caption: [
      "R1's current splits at node x into R2 and R3.",
      "AM2 and AM3 always add up to AM1, whatever the resistors.",
    ],
    build: () => {
      const sketch = loop("kirchhoff-current-law.mcusim", "dcVoltage", 12, "V1", 240)
        .add("AM1", "ammeter", [220, 120])
        .add("R1", "resistor", [340, 120], { params: { ohms: 1e3 } })
        .wire("V1.1", [100, 120], "AM1.1")
        .wire("AM1.2", "R1.1");
      const xs = [460, 580];
      xs.forEach((x, k) =>
        column(
          sketch,
          x,
          [`AM${k + 2}`, "ammeter"],
          [`R${k + 2}`, "resistor", { params: { ohms: [2.2e3, 3.3e3][k] } }],
        ),
      );
      return rail(sketch, "R1.2", xs, ["AM2.1", "AM3.1"]).label([420, 120], "x", 3).probes("x").done();
    },
  },
  {
    id: "superposition",
    title: "Two sources, one node (superposition)",
    description:
      "9 V and 5 V both feed node x. Set V2 to 0 V and note the reading, then V1 to 0 V: the two readings add up to the one with both sources on.",
    category: "Basics",
    keywords: "superposition linear two sources node voltage voltmeter",
    level: "intermediate",
    tags: ["two-source", "theorem", "node"],
    caption: [
      "V1 and V2 both feed node x through R1 and R2.",
      "Read x with V2 at 0 V, then with V1 at 0 V: the two add up to x with both on.",
    ],
    build: () =>
      loop("superposition.mcusim", "dcVoltage", 9)
        .add("R1", "resistor", [220, 120], { params: { ohms: 1e3 } })
        .add("R3", "resistor", [300, 200], { rot: 1, params: { ohms: 3.3e3 } })
        .add("VM1", "voltmeter", [400, 200], { rot: 1 })
        .add("R2", "resistor", [500, 120], { params: { ohms: 2.2e3 } })
        .add("V2", "dcVoltage", [620, 200], { params: { volts: 5 } })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", [300, 120], "R3.1")
        .wire([300, 120], [400, 120], "VM1.1")
        .wire([400, 120], "R2.1")
        .wire("R2.2", [620, 120], "V2.1")
        .ground("R3.2")
        .ground("VM1.2")
        .ground("V2.2")
        .label([340, 120], "x", 3)
        .probes("x")
        .done(),
  },
  {
    id: "led-resistor",
    title: "LED and series resistor",
    description:
      "An LED needs a resistor to set its current: (5 V − 2 V) / 15 mA = 200 Ω, so the next standard value, 220 Ω. The meters show about 13 mA and the LED's own 2 V.",
    category: "Basics",
    keywords: "led current limiting resistor forward voltage calculate",
    level: "basic",
    tags: ["led", "resistor", "current"],
    caption: [
      "R1 sets the LED current: (5 V − 2 V) / 220 Ω, about 13 mA.",
      "AM1 reads the current and VM1 the LED's own 2 V.",
    ],
    build: () =>
      loop("led-resistor.mcusim", "dcVoltage", 5)
        .add("R1", "resistor", [220, 120], { params: { ohms: 220 } })
        .add("AM1", "ammeter", [340, 120])
        .add("D1", "led", [460, 200], { rot: 1, model: "Green" })
        .add("VM1", "voltmeter", [580, 200], { rot: 1 })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", "AM1.1")
        .wire("AM1.2", [460, 120], "D1.anode")
        .wire([460, 120], [580, 120], "VM1.1")
        .ground("D1.cathode")
        .ground("VM1.2")
        .label([520, 120], "led", 3)
        .probes("led")
        .done(),
  },
  {
    id: "switch-led",
    title: "Switch and LED",
    description:
      "Click the switch to close it: current flows from the 6 V battery through 330 Ω and the yellow LED lights. Open it and the loop is broken.",
    category: "Basics",
    keywords: "toggle on off open closed circuit battery",
    level: "basic",
    tags: ["switch", "led", "battery"],
    caption: [
      "Click SW1 to close it: current flows through R1 and the LED lights.",
      "Open it again and the loop is broken.",
    ],
    build: () =>
      loop("switch-led.mcusim", "battery", 6, "BAT1")
        .add("SW1", "switch", [220, 120])
        .add("R1", "resistor", [340, 120], { params: { ohms: 330 } })
        .add("D1", "led", [460, 200], { rot: 1, model: "Yellow" })
        .wire("BAT1.1", [100, 120], "SW1.1")
        .wire("SW1.2", "R1.1")
        .wire("R1.2", [460, 120], "D1.anode")
        .ground("D1.cathode")
        .label([420, 120], "led", 3)
        .probes("led")
        .done(),
  },
  {
    id: "leds-in-series",
    title: "LEDs in series",
    description:
      "Three red LEDs share one current and one 390 Ω resistor; their drops add up, so 12 V leaves about 6.4 V for the resistor. Turn the supply down to 6 V and all three dim together.",
    category: "Basics",
    keywords: "led string chain forward voltage same current",
    level: "basic",
    tags: ["led", "series", "current"],
    caption: [
      "The three LEDs share one current; their drops add up and R1 takes the rest.",
      "Turn V1 down to 6 V and all three dim together.",
    ],
    build: () =>
      loop("leds-in-series.mcusim", "dcVoltage", 12)
        .add("R1", "resistor", [220, 120], { params: { ohms: 390 } })
        .add("D1", "led", [340, 120], { model: "Red" })
        .add("D2", "led", [460, 120], { model: "Red" })
        .add("D3", "led", [580, 200], { rot: 1, model: "Red" })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", "D1.anode")
        .wire("D1.cathode", "D2.anode")
        .wire("D2.cathode", [580, 120], "D3.anode")
        .ground("D3.cathode")
        .label([280, 120], "leds", 1)
        .probes("leds")
        .done(),
  },
  {
    id: "leds-in-parallel",
    title: "LEDs in parallel",
    description:
      "Red, green and blue LEDs on 5 V, each with its own 220 Ω resistor. The blue LED drops most, so it gets the least current; with one shared resistor the red one would take nearly all of it.",
    category: "Basics",
    keywords: "led parallel branch forward voltage red green blue resistor each",
    level: "basic",
    tags: ["led", "parallel", "current"],
    caption: [
      "Each LED has its own resistor, so each gets its own current.",
      "Blue drops the most voltage, so it gets the least current.",
    ],
    build: () => {
      const sketch = loop("leds-in-parallel.mcusim", "dcVoltage", 5, "V1", 240);
      const xs = [240, 360, 480];
      const nets = ["red", "green", "blue"];
      ["Red", "Green", "Blue"].forEach((model, k) =>
        column(
          sketch,
          xs[k],
          [`R${k + 1}`, "resistor", { params: { ohms: 220 } }],
          [`D${k + 1}`, "led", { model }],
        ).label([xs[k], 260], nets[k]),
      );
      return rail(sketch.wire("V1.1", [100, 120]), [100, 120], xs, ["R1.1", "R2.1", "R3.1"])
        .probes(...nets)
        .done();
    },
  },
  {
    id: "potentiometer-divider",
    title: "Potentiometer",
    description:
      "A 10 kΩ potentiometer is a divider with a moving tap: drag its slider and the voltmeter sweeps from 10 V (wiper at the top) down to 0 V.",
    category: "Basics",
    keywords: "pot wiper variable divider slider knob voltmeter",
    level: "basic",
    tags: ["pot", "divider", "dc"],
    caption: [
      "RV1 is a divider with a moving tap.",
      "Drag its slider: VM1 sweeps from 10 V with the wiper at the top down to 0 V.",
    ],
    build: () =>
      loop("potentiometer-divider.mcusim", "dcVoltage", 10, "V1", 240)
        .add("RV1", "potentiometer", [300, 200], { rot: 1, params: { ohms: 10e3, position: 0.5 } })
        .add("VM1", "voltmeter", [460, 240], { rot: 1 })
        .wire("V1.1", [100, 120], [300, 120], "RV1.end 1")
        .wire("RV1.wiper", [460, 200], "VM1.1")
        .ground("RV1.end 2")
        .ground("VM1.2")
        .label([400, 200], "wiper", 3)
        .probes("wiper")
        .done(),
  },
  {
    id: "ac-and-dc",
    title: "AC and DC",
    description:
      "A 5 V battery-like DC source and a 5 V peak, 50 Hz sine each drive 1 kΩ. The scope shows DC as a flat line and AC swinging both ways, so its average is zero.",
    category: "Basics",
    keywords: "alternating direct current sine mains oscilloscope average peak",
    level: "basic",
    tags: ["ac", "dc", "scope"],
    caption: [
      "V1 gives a steady 5 V; V2 a 50 Hz sine that swings to ±5 V.",
      "On the scope DC is a flat line and AC averages to zero.",
    ],
    build: () =>
      loop("ac-and-dc.mcusim", "dcVoltage", 5)
        .add("R1", "resistor", [220, 200], { rot: 1 })
        .add("V2", "sineVoltage", [340, 200], { params: { amplitude: 5, freq: 50 } })
        .add("R2", "resistor", [460, 200], { rot: 1 })
        .wire("V1.1", [100, 120], [220, 120], "R1.1")
        .wire("V2.1", [340, 120], [460, 120], "R2.1")
        .ground("R1.2")
        .ground("V2.2")
        .ground("R2.2")
        .label([160, 120], "dc", 3)
        .label([400, 120], "ac", 3)
        .probes("dc", "ac")
        .settings({ window: 40e-3 })
        .done(),
  },
  {
    id: "fuse-protection",
    title: "Fuse protection",
    description:
      "The LED draws 10 mA through a 200 mA fuse. Close SW1 to put a 22 Ω overload on the supply: the fuse blows and the LED goes out, and stays out when you open SW1 again.",
    category: "Basics",
    keywords: "fuse overcurrent short circuit blow protect overload",
    level: "basic",
    tags: ["fuse", "protection", "led"],
    caption: [
      "F1 passes the LED's 10 mA. Close SW1 to load the supply with 22 Ω:",
      "the fuse blows, the LED goes out and stays out when SW1 opens again.",
    ],
    build: () => {
      const sketch = loop("fuse-protection.mcusim", "dcVoltage", 12, "V1", 240).add(
        "F1",
        "fuse",
        [220, 120],
        {
          params: { amps: 0.2 },
        },
      );
      column(sketch, 340, ["R1", "resistor", { params: { ohms: 1e3 } }], ["D1", "led", { model: "Red" }]);
      column(sketch, 460, ["SW1", "switch"], ["R2", "resistor", { params: { ohms: 22 } }]);
      return rail(sketch.wire("V1.1", [100, 120], "F1.1"), "F1.2", [340, 460], ["R1.1", "SW1.1"])
        .label([300, 120], "load", 3)
        .probes("load")
        .done();
    },
  },
  {
    id: "battery-led",
    title: "Battery and LED",
    description:
      "The simplest working circuit: a 9 V battery, a 470 Ω resistor and a red LED, about 15 mA. Take the resistor's value down and watch the current climb.",
    category: "Basics",
    keywords: "battery cell first circuit loop led resistor",
    level: "basic",
    tags: ["battery", "led", "loop"],
    caption: [
      "The simplest working circuit: BAT1 drives about 15 mA through R1 and the LED.",
      "Lower R1's value and watch the current climb.",
    ],
    build: () =>
      loop("battery-led.mcusim", "battery", 9, "BAT1")
        .add("R1", "resistor", [220, 120], { params: { ohms: 470 } })
        .add("D1", "led", [340, 200], { rot: 1, model: "Red" })
        .wire("BAT1.1", [100, 120], "R1.1")
        .wire("R1.2", [340, 120], "D1.anode")
        .ground("D1.cathode")
        .label([300, 120], "led", 3)
        .probes("led")
        .done(),
  },
];
