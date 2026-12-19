/**
 * First circuits: Ohm's law, dividers, LEDs, switches and sources.
 * Add an example here and its simulation check in `tests/basics.sim.test.ts`.
 */
import type { Example } from "./types";
import { Sketch, type PartOptions } from "./build";
import type { PartKind } from "@/parts/registry";

/** A part for `column`: id, kind and options. */
type Spec = [string, PartKind, PartOptions?];

/**
 * A vertical branch at `x` between the top rail (y 120) and the bottom rail
 * (y 400): `upper` stands at y 200, `lower` at y 320, both pin 1 up.
 */
function column(s: Sketch, x: number, [uid, ukind, uo]: Spec, [lid, lkind, lo]: Spec): Sketch {
  return s
    .add(uid, ukind, [x, 200], { rot: 1, ...uo })
    .add(lid, lkind, [x, 320], { rot: 1, ...lo })
    .wire(`${uid}.2`, `${lid}.1`)
    .wire(`${lid}.2`, [x, 400]);
}

/** Top rail from `from` over the branches at `xs`, bottom rail from the source's − pin under them. */
function rails(s: Sketch, from: string, xs: number[], tops: string[], minus = "V1.2"): Sketch {
  xs.forEach((x, k) => s.wire(k ? [xs[k - 1], 120] : from, [x, 120], tops[k]));
  return s.wire(minus, [100, 400], ...xs.map((x): [number, number] => [x, 400]));
}

/** A source at [100, 200] with a series string along the top rail (y 120). */
function loop(name: string, kind: PartKind, volts: number, id = "V1"): Sketch {
  return new Sketch(name).add(id, kind, [100, 200], { params: { volts } });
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
    build: () =>
      new Sketch("voltage-divider.mcusim")
        .add("V1", "dcVoltage", [100, 200], { params: { volts: 9 } })
        .add("R1", "resistor", [220, 120], { params: { ohms: 2.2e3 } })
        .add("R2", "resistor", [300, 200], { rot: 1, params: { ohms: 3.3e3 } })
        .add("VM1", "voltmeter", [420, 200], { rot: 1 })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", [300, 120], "R2.1")
        .wire([300, 120], [420, 120], "VM1.1")
        .wire("V1.2", [100, 280], [300, 280], [420, 280], "VM1.2")
        .wire("R2.2", [300, 280])
        .ground([200, 280])
        .label([360, 120], "out")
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
    build: () =>
      new Sketch("led-potentiometer.mcusim")
        .add("V1", "dcVoltage", [100, 200], { params: { volts: 5 } })
        .add("R1", "resistor", [220, 120], { params: { ohms: 220 } })
        .add("RV1", "potentiometer", [340, 120], { params: { ohms: 1e3, position: 0.3 } })
        .add("AM1", "ammeter", [460, 120])
        .add("D1", "led", [560, 200], { rot: 1, model: "Red" })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", "RV1.end 1")
        .wire("RV1.wiper", [380, 80], "RV1.end 2")
        .wire("RV1.end 2", "AM1.1")
        .wire("AM1.2", [560, 120], "D1.anode")
        .wire("V1.2", [100, 280], [560, 280], "D1.cathode")
        .ground([300, 280])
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
    build: () =>
      new Sketch("led-blink.mcusim")
        .add("V1", "pulseVoltage", [100, 200], {
          params: { v1: 0, v2: 5, period: 1, width: 0.5, rise: 1e-3, fall: 1e-3 },
        })
        .add("R1", "resistor", [220, 120], { params: { ohms: 330 } })
        .add("D1", "led", [340, 200], { rot: 1, model: "Red" })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", [340, 120], "D1.anode")
        .wire("V1.2", [100, 280], [340, 280], "D1.cathode")
        .ground([220, 280])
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
    build: () =>
      loop("ohms-law.mcusim", "dcVoltage", 12)
        .add("AM1", "ammeter", [220, 120])
        .add("R1", "resistor", [340, 200], { rot: 1, params: { ohms: 1e3 } })
        .add("VM1", "voltmeter", [460, 200], { rot: 1 })
        .wire("V1.1", [100, 120], "AM1.1")
        .wire("AM1.2", [340, 120], "R1.1")
        .wire([340, 120], [460, 120], "VM1.1")
        .wire("V1.2", [100, 280], [340, 280], [460, 280], "VM1.2")
        .wire("R1.2", [340, 280])
        .ground([220, 280])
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
    build: () => {
      const s = loop("series-resistors.mcusim", "dcVoltage", 9)
        .add("AM1", "ammeter", [220, 120])
        .wire("V1.1", [100, 120], "AM1.1");
      [1e3, 2.2e3, 4.7e3].forEach((ohms, k) => {
        const x = 340 + 120 * k;
        s.add(`R${k + 1}`, "resistor", [x, 120], { params: { ohms } })
          .add(`VM${k + 1}`, "voltmeter", [x, 40])
          .wire(k ? `R${k}.2` : "AM1.2", `R${k + 1}.1`)
          .wire(`VM${k + 1}.1`, `R${k + 1}.1`)
          .wire(`VM${k + 1}.2`, `R${k + 1}.2`);
      });
      return s.wire("R3.2", [620, 280]).wire("V1.2", [100, 280], [620, 280]).ground([220, 280]).done();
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
    build: () => {
      const s = loop("parallel-resistors.mcusim", "dcVoltage", 6).add("AM4", "ammeter", [220, 120]);
      const xs = [340, 460, 580];
      xs.forEach((x, k) =>
        column(
          s,
          x,
          [`AM${k + 1}`, "ammeter"],
          [`R${k + 1}`, "resistor", { params: { ohms: [1e3, 2.2e3, 4.7e3][k] } }],
        ),
      );
      return rails(s.wire("V1.1", [100, 120], "AM4.1"), "AM4.2", xs, ["AM1.1", "AM2.1", "AM3.1"])
        .ground([220, 400])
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
    build: () => {
      const s = loop("kirchhoff-current-law.mcusim", "dcVoltage", 12)
        .add("AM1", "ammeter", [220, 120])
        .add("R1", "resistor", [340, 120], { params: { ohms: 1e3 } })
        .wire("V1.1", [100, 120], "AM1.1")
        .wire("AM1.2", "R1.1");
      const xs = [460, 580];
      xs.forEach((x, k) =>
        column(
          s,
          x,
          [`AM${k + 2}`, "ammeter"],
          [`R${k + 2}`, "resistor", { params: { ohms: [2.2e3, 3.3e3][k] } }],
        ),
      );
      return rails(s, "R1.2", xs, ["AM2.1", "AM3.1"]).label([420, 120], "x", 3).ground([220, 400]).done();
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
        .wire("V1.2", [100, 280], [300, 280], [400, 280], [620, 280], "V2.2")
        .wire("R3.2", [300, 280])
        .wire("VM1.2", [400, 280])
        .label([340, 120], "x", 3)
        .ground([200, 280])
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
        .wire("V1.2", [100, 280], [460, 280], [580, 280], "VM1.2")
        .wire("D1.cathode", [460, 280])
        .ground([220, 280])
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
    build: () =>
      loop("switch-led.mcusim", "battery", 6, "BAT1")
        .add("SW1", "switch", [220, 120])
        .add("R1", "resistor", [340, 120], { params: { ohms: 330 } })
        .add("D1", "led", [460, 200], { rot: 1, model: "Yellow" })
        .wire("BAT1.1", [100, 120], "SW1.1")
        .wire("SW1.2", "R1.1")
        .wire("R1.2", [460, 120], "D1.anode")
        .wire("BAT1.2", [100, 280], [460, 280], "D1.cathode")
        .ground([280, 280])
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
        .wire("V1.2", [100, 280], [580, 280], "D3.cathode")
        .ground([340, 280])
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
    build: () => {
      const s = loop("leds-in-parallel.mcusim", "dcVoltage", 5);
      const xs = [240, 360, 480];
      ["Red", "Green", "Blue"].forEach((model, k) =>
        column(
          s,
          xs[k],
          [`R${k + 1}`, "resistor", { params: { ohms: 220 } }],
          [`D${k + 1}`, "led", { model }],
        ),
      );
      return rails(s, "V1.1", xs, ["R1.1", "R2.1", "R3.1"]).ground([170, 400]).done();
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
    build: () =>
      loop("potentiometer-divider.mcusim", "dcVoltage", 10)
        .add("RV1", "potentiometer", [300, 200], { rot: 1, params: { ohms: 10e3, position: 0.5 } })
        .add("VM1", "voltmeter", [460, 240], { rot: 1 })
        .wire("V1.1", [100, 120], [300, 120], "RV1.end 1")
        .wire("RV1.wiper", [460, 200], "VM1.1")
        .wire("V1.2", [100, 320], [300, 320], [460, 320], "VM1.2")
        .wire("RV1.end 2", [300, 320])
        .label([400, 200], "wiper", 3)
        .ground([200, 320])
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
    build: () =>
      loop("ac-and-dc.mcusim", "dcVoltage", 5)
        .add("R1", "resistor", [220, 200], { rot: 1 })
        .add("V2", "sineVoltage", [340, 200], { params: { amplitude: 5, freq: 50 } })
        .add("R2", "resistor", [460, 200], { rot: 1 })
        .add("OSC1", "scope", [640, 200])
        .wire("V1.1", [100, 120], [220, 120], "R1.1")
        .wire("V2.1", [340, 120], [460, 120], "R2.1")
        .wire("V1.2", [100, 340], [220, 340], [340, 340], [460, 340], [640, 340], "OSC1.REF")
        .wire("R1.2", [220, 340])
        .wire("V2.2", [340, 340])
        .wire("R2.2", [460, 340])
        .label([160, 120], "dc", 3)
        .label([400, 120], "ac", 3)
        .bus(["OSC1.A", "OSC1.B"], ["dc", "ac"])
        .ground([280, 340])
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
    build: () => {
      const s = loop("fuse-protection.mcusim", "dcVoltage", 12).add("F1", "fuse", [220, 120], {
        params: { amps: 0.2 },
      });
      column(s, 340, ["R1", "resistor", { params: { ohms: 1e3 } }], ["D1", "led", { model: "Red" }]);
      column(s, 460, ["SW1", "switch"], ["R2", "resistor", { params: { ohms: 22 } }]);
      return rails(s.wire("V1.1", [100, 120], "F1.1"), "F1.2", [340, 460], ["R1.1", "SW1.1"])
        .ground([220, 400])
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
    build: () =>
      loop("battery-led.mcusim", "battery", 9, "BAT1")
        .add("R1", "resistor", [220, 120], { params: { ohms: 470 } })
        .add("D1", "led", [340, 200], { rot: 1, model: "Red" })
        .wire("BAT1.1", [100, 120], "R1.1")
        .wire("R1.2", [340, 120], "D1.anode")
        .wire("BAT1.2", [100, 280], [340, 280], "D1.cathode")
        .ground([220, 280])
        .done(),
  },
];
