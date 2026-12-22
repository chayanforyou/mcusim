/**
 * Rectifiers, zeners, clippers, clampers and other diode circuits.
 * Add an example here and its simulation check in `tests/diodes.sim.test.ts`.
 */
import type { Schematic } from "@/editor/model";
import { PARTS, type PartKind } from "@/parts/registry";
import type { Example } from "./types";
import { Sketch, type PartOptions } from "./build";

/**
 * A source on the left driving the series part (number 1 of its kind, e.g. R1) into the "out"
 * node at (320, 180), with a scope on "in" and "out". `shunts` adds what hangs from "out" to ground.
 */
function shaper(
  file: string,
  [kind, params]: [PartKind, Record<string, number>],
  series: [PartKind, PartOptions],
  shunts: (sketch: Sketch) => Sketch,
  window: number,
): Schematic {
  const src = kind === "funcGen" ? "FG1" : "V1";
  const id = `${PARTS[series[0]].prefix}1`;
  const s = new Sketch(file)
    .add(src, kind, [100, 260], { params })
    .add(id, series[0], [220, 180], series[1])
    .wire(`${src}.1`, [100, 180], `${id}.1`)
    .wire(`${id}.2`, [320, 180])
    .ground(`${src}.2`)
    .label([100, 180], "in", 3)
    .label([320, 180], "out", 3)
    .probes("in", "out")
    .settings({ window });
  return shunts(s).done();
}

/** A sine from the function generator (wave 0), `amplitude` volts peak at `freq`. */
const sine = (amplitude: number, freq = 1e3): [PartKind, Record<string, number>] => [
  "funcGen",
  { wave: 0, amplitude, freq },
];

/** A vertical part at (x, 260) hanging from the "out" rail at y = 180, its foot grounded. */
function shunt(sketch: Sketch, id: string, kind: PartKind, x: number, o: PartOptions): Sketch {
  // Turned with `rot: 3`, pin 2 is on top.
  const [top, foot] = o.rot === 3 ? [2, 1] : [1, 2];
  return sketch.add(id, kind, [x, 260], o).wire([320, 180], [x, 180], `${id}.${top}`).ground(`${id}.${foot}`);
}

/** Resistor `Rn` at (x, y) above LED `LEDn`, both upright, joined. */
const ledBranch = (sketch: Sketch, n: number, x: number, y: number, color: string, ohms: number) =>
  sketch
    .add(`R${n}`, "resistor", [x, y], { rot: 1, params: { ohms } })
    .add(`LED${n}`, "led", [x, y + 100], { rot: 1, model: color })
    .wire(`R${n}.2`, `LED${n}.anode`);

export const DIODES: Example[] = [
  {
    id: "half-wave-rectifier",
    title: "Half-wave rectifier",
    description:
      "A 1N4007 passes only the positive halves of a 10 V, 50 Hz sine into a 1 kΩ load; each peak loses about 0.65 V. Compare the two traces on the scope.",
    category: "Diodes",
    keywords: "rectifier half wave diode ac dc 1n4007 forward voltage pulsating",
    level: "basic",
    tags: ["rectifier", "diode", "ac"],
    caption: [
      "D1 passes only the positive halves of the sine into RL.",
      "Each peak loses about 0.65 V across the diode.",
    ],
    build: () =>
      shaper(
        "half-wave-rectifier.mcusim",
        ["sineVoltage", { amplitude: 10, freq: 50 }],
        ["diode", { model: "1N4007" }],
        (sketch) => shunt(sketch, "RL", "resistor", 320, { rot: 1, params: { ohms: 1e3 } }),
        0.06,
      ),
  },
  {
    id: "diode-forward-drop",
    title: "Diode forward voltage",
    description:
      "A 1N4148 fed through 470 Ω drops about 0.69 V at 5 V in. Set V1 to 2 V or 12 V: the current changes tenfold, the drop only by about 0.1 V.",
    category: "Diodes",
    keywords: "diode forward voltage drop 1n4148 silicon knee current voltmeter",
    level: "basic",
    tags: ["diode", "forward-drop"],
    caption: [
      "R1 feeds D1, which drops about 0.69 V at 5 V in.",
      "Set V1 to 2 V or 12 V: the current changes tenfold, the drop only by about 0.1 V.",
    ],
    build: () =>
      new Sketch("diode-forward-drop.mcusim")
        .add("V1", "dcVoltage", [100, 240], { params: { volts: 5 } })
        .add("R1", "resistor", [220, 160], { params: { ohms: 470 } })
        .add("D1", "diode", [320, 240], { rot: 1, model: "1N4148" })
        .add("VM1", "voltmeter", [440, 240], { rot: 1 })
        .wire("V1.1", [100, 160], "R1.1")
        .wire("R1.2", [320, 160], "D1.anode")
        .wire([320, 160], [440, 160], "VM1.1")
        .ground("V1.2")
        .ground("D1.cathode")
        .ground("VM1.2")
        .label([380, 160], "vd", 3)
        .probes("vd")
        .done(),
  },
  {
    id: "diode-direction",
    title: "Which way a diode conducts",
    description:
      "Both branches are the same except for the diode's direction: D1 points along the current and the green LED lights, D2 points against it and the red LED stays dark.",
    category: "Diodes",
    keywords: "diode direction polarity anode cathode forward reverse bias led",
    level: "basic",
    tags: ["diode", "polarity"],
    caption: [
      "The branches differ only in the diode's direction.",
      "D1 points along the current and LED1 lights; D2 points against it and LED2 stays dark.",
    ],
    build: () => {
      const sketch = new Sketch("diode-direction.mcusim")
        .add("BAT1", "battery", [100, 260])
        .add("D1", "diode", [260, 180], { rot: 1, model: "1N4148" })
        .add("D2", "diode", [400, 180], { rot: 3, model: "1N4148" })
        .wire("BAT1.1", [100, 100], [260, 100], [400, 100], "D2.cathode")
        .wire([260, 100], "D1.anode")
        .ground("BAT1.2");
      const branches = [
        { n: 1, x: 260, from: "D1.cathode", color: "Green", net: "fwd" },
        { n: 2, x: 400, from: "D2.anode", color: "Red", net: "rev" },
      ];
      for (const { n, x, from, color, net } of branches)
        ledBranch(sketch, n, x, 280, color, 680)
          .wire(from, `R${n}.1`)
          .ground(`LED${n}.cathode`)
          .label(from, net, 2);
      return sketch.probes("fwd", "rev").done();
    },
  },
  {
    id: "led-colours",
    title: "LED colours and forward voltage",
    description:
      "Five LEDs, each with 680 Ω from 9 V: red drops about 1.8 V, yellow and green a little more, blue and white nearly 3 V. The voltmeters show the step from colour to colour.",
    category: "Diodes",
    keywords: "led colour color forward voltage red yellow green blue white band gap",
    level: "basic",
    tags: ["led", "forward-drop"],
    caption: [
      "Each LED gets 680 Ω from 9 V; its voltmeter reads its forward voltage.",
      "Red drops about 1.8 V, yellow and green a little more, blue and white nearly 3 V.",
    ],
    build: () => {
      const colors = ["Red", "Yellow", "Green", "Blue", "White"];
      const xs = colors.map((_, k) => 220 + 180 * k);
      const sketch = new Sketch("led-colours.mcusim")
        .add("V1", "dcVoltage", [80, 220], { params: { volts: 9 } })
        .wire("V1.1", [80, 120], ...xs.map((x): [number, number] => [x, 120]))
        .ground("V1.2");
      colors.forEach((color, k) => {
        const [n, x] = [k + 1, xs[k]];
        ledBranch(sketch, n, x, 180, color, 680)
          .add(`VM${n}`, "voltmeter", [x + 100, 280], { rot: 1 })
          .wire([x, 120], `R${n}.1`)
          .wire(`LED${n}.anode`, `VM${n}.1`)
          .ground(`LED${n}.cathode`)
          .ground(`VM${n}.2`);
      });
      return sketch.label([280, 240], "red", 3).label([820, 240], "blue", 3).probes("red", "blue").done();
    },
  },
  {
    id: "bridge-rectifier",
    title: "Bridge rectifier with smoothing capacitor",
    description:
      "Four 1N4007 diodes turn a 15 V peak, 50 Hz sine into about 13.4 V DC; 470 µF keeps the ripple under 0.5 V at 13 mA. Remove C1 to see the raw full-wave output.",
    category: "Diodes",
    keywords: "rectifier diode bridge full wave ac dc ripple filter capacitor supply",
    level: "basic",
    tags: ["rectifier", "diode", "ripple"],
    caption: [
      "D1 to D4 steer both halves of the sine the same way into C1 and RL.",
      "C1 holds about 13.4 V with under 0.5 V of ripple: remove it to see the raw output.",
    ],
    build: () =>
      new Sketch("bridge-rectifier.mcusim")
        // The source lies across the bridge, between the middles of its two legs.
        .add("V1", "sineVoltage", [260, 240], { rot: 3, params: { amplitude: 15, freq: 50 } })
        .add("D1", "diode", [160, 180], { rot: 3, model: "1N4007" })
        .add("D2", "diode", [160, 300], { rot: 3, model: "1N4007" })
        .add("D3", "diode", [360, 180], { rot: 3, model: "1N4007" })
        .add("D4", "diode", [360, 300], { rot: 3, model: "1N4007" })
        .add("C1", "capacitor", [500, 240], { rot: 1, params: { farads: 470e-6 } })
        .add("RL", "resistor", [620, 240], { rot: 1, params: { ohms: 1e3 } })
        .wire("D1.anode", [160, 240], "D2.cathode")
        .wire("D3.anode", [360, 240], "D4.cathode")
        .wire([160, 240], "V1.1")
        .wire("V1.2", [360, 240])
        .wire("D1.cathode", [160, 120], [360, 120], "D3.cathode")
        .wire([360, 120], [500, 120], "C1.1")
        .wire([500, 120], [620, 120], "RL.1")
        .ground("D2.anode")
        .ground("D4.anode")
        .ground("C1.2")
        .ground("RL.2")
        .label([560, 120], "out", 3)
        .probes("out")
        .done(),
  },
  {
    id: "two-diode-full-wave",
    title: "Full-wave rectifier with a centre tap",
    description:
      "T1 and T2 in series form one centre-tapped winding; D1 conducts on one half of the 50 Hz sine and D2 on the other, so the 1 kΩ load gets 100 humps a second instead of 50.",
    category: "Diodes",
    keywords: "full wave rectifier centre center tap transformer two diodes 100 hz",
    level: "intermediate",
    tags: ["rectifier", "transformer", "full-wave"],
    caption: [
      "T1 and T2 in series make one centre-tapped winding: D1 and D2 take turns.",
      "RL gets 100 humps a second instead of 50.",
    ],
    build: () => {
      const winding = { lp: 1, ratio: 1 };
      return (
        new Sketch("two-diode-full-wave.mcusim")
          .add("V1", "sineVoltage", [40, 240], { params: { amplitude: 12, freq: 50 } })
          .add("T1", "transformer", [240, 160], { params: winding })
          .add("T2", "transformer", [240, 320], { params: winding })
          .add("D1", "diode", [380, 120], { model: "1N4007" })
          .add("D2", "diode", [380, 360], { model: "1N4007" })
          .add("RL", "resistor", [560, 240], { rot: 1, params: { ohms: 1e3 } })
          // Primaries in parallel on the source.
          .wire("V1.1", [40, 120], "T1.primary +")
          .wire([160, 120], [160, 280], "T2.primary +")
          .ground("V1.2")
          .ground("T1.primary −")
          .ground("T2.primary −")
          // Secondaries in series: their junction is the centre tap.
          .wire("T1.secondary −", [280, 240], "T2.secondary +")
          .wire([280, 240], [320, 240])
          .ground([320, 240])
          .wire("T1.secondary +", "D1.anode")
          .wire("T2.secondary −", "D2.anode")
          .wire("D1.cathode", [480, 120], [480, 360], "D2.cathode")
          .wire([480, 120], [560, 120], "RL.1")
          .ground("RL.2")
          .label([300, 120], "a", 3)
          .label([520, 120], "out", 3)
          .probes("a", "out")
          .settings({ window: 0.06 })
          .done()
      );
    },
  },
  {
    id: "zener-regulator",
    title: "Zener shunt regulator",
    description:
      "A 470 Ω resistor and a 5.1 V zener (1N4733A) hold the output near 5 V for a 1 kΩ load; raise V1 from 12 V to 15 V and the output barely moves.",
    category: "Diodes",
    keywords: "zener diode regulator shunt reference voltage line regulation",
    level: "basic",
    tags: ["zener", "regulator", "diode"],
    caption: [
      "R1 drops the difference and D1 holds the output near 5.1 V for RL.",
      "Raise V1 from 12 V to 15 V: the output barely moves.",
    ],
    build: () =>
      new Sketch("zener-regulator.mcusim")
        .add("V1", "dcVoltage", [100, 200], { params: { volts: 12 } })
        .add("R1", "resistor", [220, 120], { params: { ohms: 470 } })
        .add("D1", "zener", [300, 200], { rot: 3, model: "1N4733A" })
        .add("RL", "resistor", [420, 200], { rot: 1, params: { ohms: 1e3 } })
        .add("VM1", "voltmeter", [540, 200], { rot: 1 })
        .wire("V1.1", [100, 120], "R1.1")
        .wire("R1.2", [300, 120], "D1.cathode")
        .wire([300, 120], [420, 120], "RL.1")
        .wire([420, 120], [540, 120], "VM1.1")
        .ground("V1.2")
        .ground("D1.anode")
        .ground("RL.2")
        .ground("VM1.2")
        .label([480, 120], "out", 3)
        .probes("out")
        .done(),
  },
  {
    id: "diode-clipper",
    title: "Diode clipper",
    description:
      "A 1N4148 across the output cuts the top off a 5 V sine at about 0.7 V and leaves the negative half alone. Turn D1 round to clip the bottom instead.",
    category: "Diodes",
    keywords: "clipper limiter diode wave shaping protection 1n4148 oscilloscope",
    level: "basic",
    tags: ["clipper", "diode", "waveform"],
    caption: [
      "D1 conducts once out passes about 0.7 V and cuts the top off the sine.",
      "The negative half passes whole. Turn D1 round to clip the bottom instead.",
    ],
    build: () =>
      shaper(
        "diode-clipper.mcusim",
        sine(5),
        ["resistor", { params: { ohms: 1e3 } }],
        (sketch) => shunt(sketch, "D1", "diode", 320, { rot: 1, model: "1N4148" }),
        3e-3,
      ),
  },
  {
    id: "double-clipper",
    title: "Double clipper with set levels",
    description:
      "Two diodes biased by 2 V sources limit a 6 V sine to about ±2.6 V: D1 conducts above +2 V plus one diode drop, D2 below −2 V minus one. Change V2 or V3 to move each limit.",
    category: "Diodes",
    keywords: "double clipper limiter biased diode two level wave shaping",
    level: "intermediate",
    tags: ["clipper", "diode", "waveform"],
    caption: [
      "V2 and V3 bias D1 and D2: the sine is cut at about +2.6 V and −2.6 V.",
      "Change V2 or V3 to move each limit.",
    ],
    build: () =>
      shaper(
        "double-clipper.mcusim",
        sine(6),
        ["resistor", { params: { ohms: 1e3 } }],
        (sketch) =>
          sketch
            .add("D1", "diode", [320, 240], { rot: 1, model: "1N4148" })
            .add("V2", "dcVoltage", [320, 340], { params: { volts: 2 } })
            .add("D2", "diode", [420, 240], { rot: 3, model: "1N4148" })
            .add("V3", "dcVoltage", [420, 340], { rot: 2, params: { volts: 2 } })
            .wire([320, 180], "D1.anode")
            .wire([320, 180], [420, 180], "D2.cathode")
            .wire("D1.cathode", "V2.1")
            .wire("D2.anode", "V3.2")
            .ground("V2.2")
            .ground("V3.1"),
        3e-3,
      ),
  },
  {
    id: "diode-clamper",
    title: "Diode clamper (DC restorer)",
    description:
      "C1 and D1 lift a ±5 V sine so its lowest point sits just below 0 V: the output swings from about −0.6 V to +9.4 V with the same shape.",
    category: "Diodes",
    keywords: "clamper clamp dc restorer level shift diode capacitor",
    level: "intermediate",
    tags: ["clamper", "diode", "capacitor"],
    caption: [
      "C1 charges through D1 to the input's negative peak and lifts the sine by it.",
      "The output swings from about −0.6 V to +9.4 V with the same shape.",
    ],
    build: () =>
      shaper(
        "diode-clamper.mcusim",
        sine(5),
        ["capacitor", { params: { farads: 1e-6 } }],
        (sketch) =>
          shunt(sketch, "D1", "diode", 320, { rot: 3, model: "1N4148" })
            .add("RL", "resistor", [420, 260], { rot: 1, params: { ohms: 100e3 } })
            .wire([320, 180], [420, 180], "RL.1")
            .ground("RL.2"),
        3e-3,
      ),
  },
  {
    id: "voltage-doubler",
    title: "Voltage doubler",
    description:
      "C1 and D1 clamp a 10 V, 50 Hz sine; D2 and C2 then catch its peaks, so the output climbs over a few cycles to nearly 20 V DC, twice the input peak less two diode drops.",
    category: "Diodes",
    keywords: "voltage doubler greinacher charge pump clamp peak detector diode capacitor",
    level: "advanced",
    tags: ["doubler", "diode", "capacitor"],
    caption: [
      "C1 and D1 clamp the sine; D2 and C2 catch its peaks.",
      "The output climbs over a few cycles to nearly twice the input peak.",
    ],
    build: () =>
      new Sketch("voltage-doubler.mcusim")
        .add("V1", "sineVoltage", [100, 280], { params: { amplitude: 10, freq: 50 } })
        .add("C1", "capacitor", [220, 180], { params: { farads: 47e-6 } })
        .add("D1", "diode", [320, 280], { rot: 3, model: "1N4007" })
        .add("D2", "diode", [400, 180], { model: "1N4007" })
        .add("C2", "capacitor", [500, 280], { rot: 1, params: { farads: 47e-6 } })
        .add("RL", "resistor", [600, 280], { rot: 1, params: { ohms: 47e3 } })
        .wire("V1.1", [100, 180], "C1.1")
        .wire("C1.2", [320, 180], "D2.anode")
        .wire([320, 180], "D1.cathode")
        .wire("D2.cathode", [500, 180], [600, 180], "RL.1")
        .wire([500, 180], "C2.1")
        .ground("V1.2")
        .ground("D1.anode")
        .ground("C2.2")
        .ground("RL.2")
        .label([100, 180], "in", 3)
        .label([340, 180], "clamp", 3)
        .label([560, 180], "out", 3)
        .probes("in", "out")
        .settings({ window: 0.4, speed: 0.2 })
        .done(),
  },
  {
    id: "diode-or-gate",
    title: "Diode OR gate",
    description:
      "Close S1, S2 or both and the LED lights: either diode can pull the output up to about 4.3 V, and each blocks the other input from being pulled along. Both open, the output is 0 V.",
    category: "Diodes",
    keywords: "diode logic or gate dl wired or truth table switch led",
    level: "intermediate",
    tags: ["logic", "diode", "or"],
    caption: [
      "Close S1, S2 or both: either diode pulls y up to about 4.3 V and the LED lights.",
      "Each diode keeps the other input from being pulled up along with it.",
    ],
    build: () => {
      const sketch = new Sketch("diode-or-gate.mcusim").add("V1", "dcVoltage", [60, 260]).ground("V1.2");
      for (const [n, at, name] of [
        [1, 160, "a"],
        [2, 360, "b"],
      ] as const)
        sketch
          .add(`S${n}`, "switch", [220, at])
          .add(`R${n}`, "resistor", [300, at + 80], { rot: 1, params: { ohms: 10e3 } })
          .add(`D${n}`, "diode", [380, at], { model: "1N4148" })
          .wire(`S${n}.2`, [300, at], `D${n}.anode`)
          .wire([300, at], `R${n}.1`)
          .ground(`R${n}.2`)
          .label([320, at], name, 3);
      return (
        sketch
          // The supply reaches both switches by wire: along the top to S1, down the left to S2.
          .wire("V1.1", [60, 160], "S1.1")
          .wire([140, 160], [140, 360], "S2.1")
          .add("R3", "resistor", [560, 260], { params: { ohms: 470 } })
          .add("LED1", "led", [640, 340], { rot: 1, model: "Red" })
          .wire("D1.cathode", [480, 160], [480, 260], [480, 360], "D2.cathode")
          .wire([480, 260], "R3.1")
          .wire("R3.2", [640, 260], "LED1.anode")
          .ground("LED1.cathode")
          .label([500, 260], "y", 3)
          .logic("a", "b", "y")
          .done()
      );
    },
  },
  {
    id: "reverse-polarity-guard",
    title: "Reverse polarity protection",
    description:
      "BAT2 is the same 9 V battery put in backwards. With S1 on BAT1, D1 conducts and the load gets about 8.3 V; flip S1 to BAT2 and D1 blocks, so the load sees 0 V instead of −9 V.",
    category: "Diodes",
    keywords: "reverse polarity protection series diode battery backwards guard",
    level: "basic",
    tags: ["protection", "diode", "battery"],
    caption: [
      "BAT2 is BAT1 put in backwards. With S1 on BAT1, D1 conducts: the load gets 8.3 V.",
      "Flip S1 to BAT2: D1 blocks, so the load sees 0 V instead of −9 V.",
    ],
    build: () =>
      new Sketch("reverse-polarity-guard.mcusim")
        .add("BAT1", "battery", [120, 240])
        .add("BAT2", "battery", [200, 320], { rot: 2 })
        .add("S1", "spdt", [320, 200], { rot: 2 })
        .add("D1", "diode", [440, 200], { model: "1N4007" })
        .add("R1", "resistor", [560, 280], { rot: 1, params: { ohms: 680 } })
        .add("LED1", "led", [560, 400], { rot: 1, model: "Green" })
        .add("VM1", "voltmeter", [680, 320], { rot: 1 })
        .wire("BAT1.1", [120, 180], "S1.NC")
        .wire("BAT2.2", [200, 220], "S1.NO")
        .ground("BAT1.2")
        .ground("BAT2.1")
        .wire("S1.common", "D1.anode")
        .wire("D1.cathode", [560, 200], [680, 200], "VM1.1")
        .wire([560, 200], "R1.1")
        .wire("R1.2", "LED1.anode")
        .ground("LED1.cathode")
        .ground("VM1.2")
        .label([380, 200], "in", 3)
        .label([520, 200], "load", 3)
        .probes("in", "load")
        .done(),
  },
];
