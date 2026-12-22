/**
 * Between analog and digital: converters, PWM, sample and hold, analog switches.
 * Add an example here and its simulation check in `tests/mixed.sim.test.ts`.
 */
import type { Example } from "./types";
import type { Pt } from "@/editor/geometry";
import { Sketch, type At } from "./build";
import { resistorRows } from "./kit";

/** A 5 V supply V1 at `at`, its − pin grounded; the caller wires its + pin. */
const source = (sketch: Sketch, at: [number, number]) =>
  sketch.add("V1", "dcVoltage", at, { params: { volts: 5 } }).ground("V1.2");

/**
 * A chain of equal resistors standing at `x` from `top` down, each one's lower
 * pin on the next one's upper pin, ground at the bottom; the caller wires the top.
 */
function chain(sketch: Sketch, prefix: string, x: number, top: number, n: number, ohms: number): Sketch {
  for (let j = 0; j < n; j++)
    sketch.add(`${prefix}${j + 1}`, "resistor", [x, top + 40 + 80 * j], { rot: 1, params: { ohms } });
  return sketch.ground(`${prefix}${n}.2`);
}

export const MIXED_SIGNAL: Example[] = [
  {
    id: "dac-staircase",
    title: "Counter into a DAC: staircase",
    description:
      "A 74HC161 counts a 100 Hz clock and a 4-bit DAC turns each count into a voltage: the scope shows a staircase of 16 steps of 5 V / 16, falling back to zero after 15.",
    category: "Mixed signal",
    keywords: "dac digital to analog converter counter 74hc161 staircase ramp steps resolution",
    level: "intermediate",
    tags: ["dac", "counter", "staircase"],
    caption: [
      "U1 counts the 100 Hz clock; the DAC turns each count into a voltage.",
      "The scope shows a staircase of 16 steps that falls back to zero after 15.",
    ],
    build: () =>
      source(new Sketch("dac-staircase.mcusim"), [80, 400])
        .add("CLK1", "clock", [220, 240], { params: { freq: 100 } })
        .add("U1", "chip", [400, 300], { model: "74HC161" })
        .add("DAC1", "dac", [580, 280], { params: { bits: 4 } })
        // ~CLR from the rail on top; ENP, ENT and ~LOAD from V1 level with ENT.
        .wire("V1.1", [80, 160], [320, 160], [320, 220], "U1.~CLR")
        .wire("V1.1", [300, 360], "U1.ENT")
        .wire("U1.ENP", [300, 340], [300, 380], "U1.~LOAD")
        .wire("CLK1.out", "U1.CLK")
        .wire("U1.Q0", "DAC1.D0")
        .wire("U1.Q1", "DAC1.D1")
        .wire("U1.Q2", "DAC1.D2")
        .wire("U1.Q3", "DAC1.D3")
        .label("DAC1.OUT", "dac")
        .probes("dac")
        .settings({ window: 0.2, speed: 0.1 })
        .done(),
  },
  {
    id: "rgb-led-colours",
    title: "Mixing colours with an RGB LED",
    description:
      "Each switch feeds one colour of a common-cathode RGB LED through its own resistor. Red and blue are on, so it glows magenta; try red and green for yellow, or all three for white.",
    category: "Mixed signal",
    keywords: "rgb led colour mixing red green blue common cathode switches",
    level: "basic",
    tags: ["rgb", "led", "colour"],
    caption: [
      "Each switch lights one colour of the RGB LED through its own resistor.",
      "Red and blue make magenta; try red and green for yellow, or all three for white.",
    ],
    build: () => {
      const sketch = new Sketch("rgb-led-colours.mcusim")
        .add("V1", "dcVoltage", [40, 440], { params: { volts: 5 } })
        .add("LED1", "rgbLed", [400, 240])
        .wire([40, 160], "V1.1")
        .ground("V1.2")
        .wire("LED1.4", [480, 240])
        .ground([480, 240]);
      // Red needs a larger resistor for the same ~20 mA: its forward voltage is lower.
      const rows: [number, number, number][] = [
        [160, 150, 1],
        [240, 100, 0],
        [320, 100, 1],
      ];
      rows.forEach(([y, ohms, closed], k) =>
        sketch
          .add(`S${k + 1}`, "switch", [120, y], { params: { closed } })
          .add(`R${k + 1}`, "resistor", [240, y], { params: { ohms } })
          .wire([40, y], `S${k + 1}.1`)
          .wire(`S${k + 1}.2`, `R${k + 1}.1`),
      );
      return sketch
        .wire("R1.2", [320, 160], [320, 220], "LED1.1")
        .wire("R2.2", "LED1.2")
        .wire("R3.2", [320, 320], [320, 260], "LED1.3")
        .label([300, 160], "red", 3)
        .label([300, 320], "blue", 1)
        .probes("red", "blue")
        .done();
    },
  },
  {
    id: "adc-4bit",
    title: "4-bit ADC on four LEDs",
    description:
      "A 4-bit ADC samples the potentiometer 1000 times a second and shows the code in binary on four LEDs (D3 is the most significant). Turn the knob: each step is 5 V / 16 ≈ 0.31 V.",
    category: "Mixed signal",
    keywords: "adc analog to digital converter 4 bit binary code leds potentiometer quantisation",
    level: "intermediate",
    tags: ["adc", "binary", "leds"],
    caption: [
      "The ADC samples RV1 1000 times a second and shows the code on the LEDs, D3 the top bit.",
      "Turn the knob: each step is 5 V / 16, about 0.31 V.",
    ],
    build: () => {
      const sketch = source(new Sketch("adc-4bit.mcusim"), [40, 240])
        .add("RV1", "potentiometer", [120, 240], { rot: 1, params: { position: 0.4 } })
        .add("CLK1", "clock", [180, 320], { params: { freq: 1e3 } })
        .add("ADC1", "adc", [320, 240], { params: { bits: 4 } })
        .wire("V1.1", [40, 160], [120, 160], "RV1.end 1")
        .ground("RV1.end 2")
        .wire("RV1.wiper", [200, 240], "ADC1.VIN")
        .label([200, 240], "vin", 3)
        .wire("CLK1.out", [240, 320], [240, 260], "ADC1.CLK");
      // D3 takes the nearest column, so the leads fan out without crossing.
      for (let k = 0; k < 4; k++) {
        const x = 440 + 80 * (3 - k);
        sketch
          .add(`R${k}`, "resistor", [x, 380], { rot: 1, params: { ohms: 470 } })
          .add(`LED${k}`, "led", [x, 500], { rot: 1, model: "Red" })
          .wire(`ADC1.D${k}`, [x, sketch.pin(`ADC1.D${k}`)[1]], `R${k}.1`)
          .wire(`R${k}.2`, `LED${k}.anode`)
          .ground(`LED${k}.cathode`);
      }
      return sketch.probes("vin").done();
    },
  },
  {
    id: "r2r-dac",
    title: "R-2R resistor ladder DAC",
    description:
      "Four switches connect the 20 kΩ legs of an R-2R ladder to 5 V (1) or ground (0); the output is 5 V × code / 16. The code is 1011 = 11, so the meter reads 3.44 V. Flip a switch to change one bit.",
    category: "Mixed signal",
    keywords: "r-2r ladder dac resistor network digital to analog binary weighted switches",
    level: "intermediate",
    tags: ["dac", "r-2r", "ladder"],
    caption: [
      "Each switch puts its 20 kΩ leg on 5 V (1) or ground (0); the output is 5 V × code / 16.",
      "The code is 1011 = 11, so the meter reads 3.44 V.",
    ],
    build: () => {
      // The switches' 5 V throws hang from a rail along the bottom.
      const sketch = source(new Sketch("r2r-dac.mcusim"), [40, 500])
        .add("RT", "resistor", [120, 240], { rot: 1, params: { ohms: 20e3 } })
        .add("VM1", "voltmeter", [660, 240], { rot: 1 })
        .wire([200, 160], [120, 160], "RT.1")
        .ground("RT.2")
        .wire([560, 160], [660, 160], "VM1.1")
        .ground("VM1.2")
        .label([660, 160], "out", 3);
      // Bit k (LSB first) joins node k; on = 1 throws its switch to NO, 5 V.
      [1, 1, 0, 1].forEach((on, k) => {
        const x = 200 + 120 * k;
        sketch
          .add(`R${k}`, "resistor", [x, 240], { rot: 1, params: { ohms: 20e3 } })
          .add(`S${k}`, "spdt", [x, 360], { rot: 1, params: { on } })
          .wire([x, 160], `R${k}.1`)
          .wire(`R${k}.2`, `S${k}.common`)
          .wire([x + 20, 460], `S${k}.NO`)
          .ground(`S${k}.NC`);
        if (k < 3)
          sketch
            .add(`RS${k + 1}`, "resistor", [x + 60, 160], { params: { ohms: 10e3 } })
            .wire([x, 160], `RS${k + 1}.1`)
            .wire(`RS${k + 1}.2`, [x + 120, 160]);
      });
      return sketch
        .wire("V1.1", ...[0, 1, 2, 3].map((k): [number, number] => [220 + 120 * k, 460]))
        .probes("out")
        .done();
    },
  },
  {
    id: "comparator-pwm",
    title: "PWM from a comparator",
    description:
      "An LM393 compares a 1 kHz, 0 to 5 V triangle with the potentiometer's level. The LED is on while the triangle is below the level, so its on-time is level / 5 V: 70 % at 3.5 V. Turn the knob to dim it.",
    category: "Mixed signal",
    keywords: "pwm pulse width modulation comparator lm393 triangle duty cycle led dimmer",
    level: "intermediate",
    tags: ["pwm", "comparator", "duty"],
    caption: [
      "U1 compares the 1 kHz triangle with RV1's level; the LED is on while it is below.",
      "Turn the knob to change the duty cycle and dim the LED.",
    ],
    build: () =>
      source(new Sketch("comparator-pwm.mcusim"), [40, 160])
        .add("RV1", "potentiometer", [120, 160], { rot: 1, params: { position: 0.3 } })
        .add("FG1", "funcGen", [160, 320], { params: { wave: 2, freq: 1e3, amplitude: 2.5, offset: 2.5 } })
        .add("U1", "comparator", [320, 240], { model: "LM393" })
        .add("R1", "resistor", [400, 160], { rot: 1, params: { ohms: 10e3 } })
        .add("D1", "led", [480, 140], { rot: 1, model: "Red" })
        .add("R2", "resistor", [480, 240], { rot: 1, params: { ohms: 330 } })
        .wire("V1.1", [40, 80], [120, 80], "RV1.end 1")
        .wire([120, 80], [320, 80], "U1.V+")
        .wire([320, 80], [400, 80], "R1.1")
        .wire([400, 80], [480, 80], "D1.anode")
        .ground("RV1.end 2")
        .wire("RV1.wiper", [200, 160], [200, 220], "U1.in −")
        .label([200, 180], "level", 0)
        .wire("FG1.out", [160, 260], "U1.in +")
        .label([160, 260], "tri", 2)
        .ground("FG1.com")
        .ground("U1.V−")
        .wire("U1.out", [440, 240])
        .wire([400, 240], "R1.2")
        .wire("D1.cathode", "R2.1")
        .wire("R2.2", [440, 280], [440, 240])
        .label([440, 240], "pwm", 3)
        .probes("tri", "level", "pwm")
        .settings({ window: 5e-3 })
        .done(),
  },
  {
    id: "sample-and-hold",
    title: "Sample and hold (LF398)",
    description:
      "An LF398 follows a 50 Hz sine for 0.2 ms of every 2 ms and holds the last value on C1 in between, so the output is a staircase copy of the input: what an ADC sees while it converts.",
    category: "Mixed signal",
    keywords: "sample and hold lf398 track hold capacitor adc acquisition droop staircase",
    level: "advanced",
    tags: ["sample", "hold", "lf398"],
    caption: [
      "U1 follows the 50 Hz sine while the clock is high; when it falls, C1 holds the last value.",
      "The output is a staircase copy of the input.",
    ],
    supplyLabels: "the ±12 V rails would run round the whole circuit",
    build: () =>
      new Sketch("sample-and-hold.mcusim")
        // ±12 V (vcc, vee): V1 over V2 (turned over, so its −12 V pin is at the bottom), joined at ground.
        .add("V1", "dcVoltage", [0, 160], { params: { volts: 12 } })
        .add("V2", "dcVoltage", [0, 280], { rot: 2, params: { volts: -12 } })
        .add("FG1", "funcGen", [120, 260], { params: { wave: 0, freq: 50, amplitude: 2 } })
        .add("CLK1", "clock", [180, 400], { params: { freq: 500, duty: 0.1 } })
        .add("U1", "sampleHold", [360, 240])
        .add("C1", "capacitor", [440, 320], { rot: 1, params: { farads: 10e-9 } })
        .wire("V1.2", "V2.2")
        .wire([0, 220], [60, 220])
        .ground([60, 220])
        .label("V1.1", "vcc")
        .label("U1.V+", "vcc")
        .label("V2.1", "vee")
        .label("U1.V−", "vee")
        .wire("FG1.out", "U1.IN")
        .label("FG1.out", "in")
        .ground("FG1.com")
        .wire("CLK1.out", [260, 400], [260, 260], "U1.LOGIC")
        .label([260, 400], "track", 1)
        .wire("U1.LOGIC REF", [320, 280], [320, 320])
        .ground([320, 320])
        .wire("U1.CH", "C1.1")
        .ground("C1.2")
        .wire("U1.OUT", [520, 240])
        .label([520, 240], "out", 3)
        .probes("in", "out", "track")
        .settings({ window: 0.04 })
        .done(),
  },
  {
    id: "led-bar-graph",
    title: "Ten-step LED bar graph",
    description:
      "Eleven equal resistors set ten thresholds 5 V / 11 apart, and ten LM339 comparators each light one bar segment when the potentiometer's voltage passes its threshold. At 2.5 V the bottom five are lit.",
    category: "Mixed signal",
    keywords: "led bar graph level meter comparator lm339 ladder thresholds vu meter lm3914",
    level: "advanced",
    tags: ["bar-graph", "comparator", "meter"],
    caption: [
      "Eleven equal resistors set ten thresholds; each comparator lights a segment above its own.",
      "Turn RV1: at 2.5 V the bottom five segments are lit.",
    ],
    supplyLabels: "ten comparators each with their own supply pins",
    build: () => {
      const sketch = source(new Sketch("led-bar-graph.mcusim"), [40, 140])
        .add("RV1", "potentiometer", [180, 120], { rot: 1 })
        .add("BAR1", "ledBar", [1280, 440], { model: "Red" })
        .wire("V1.1", [40, 40], [120, 40], [180, 40], "RV1.end 1")
        .label([80, 40], "vcc", 3)
        .ground("RV1.end 2");
      // Two columns of five: the divider on the left of each, tap k (k steps up) level with comparator
      // k's + input, and the potentiometer's voltage down a bus to every − input.
      let above: At = [120, 40];
      for (const [x, first] of [
        [120, 10],
        [600, 5],
      ]) {
        const inputs: Pt[] = [];
        for (let k = first; k > first - 5; k--) {
          const y = 260 + 120 * (first - k);
          const rd = `RD${11 - k}`;
          sketch
            .add(rd, "resistor", [x, y - 60], { rot: 1, params: { ohms: 1e3 } })
            .wire(above, `${rd}.1`)
            .add(`U${k}`, "comparator", [x + 220, y - 20], { model: "LM339" })
            .wire(`${rd}.2`, [x, y], `U${k}.in +`)
            .label(`U${k}.V+`, "vcc", 2)
            .ground(`U${k}.V−`)
            .label(`U${k}.out`, `o${k}`)
            // Segment 1 is drawn at the top, so the highest threshold drives it.
            .label(`BAR1.K${11 - k}`, `o${k}`, 0);
          above = [x, y];
          const [, minus] = sketch.pin(`U${k}.in −`);
          inputs.push([x + 100, minus]);
          sketch.wire([x + 100, minus], `U${k}.in −`);
        }
        sketch.wire([x + 100, 120], ...inputs);
        if (first === 10) {
          // On to the top of the second column.
          sketch.wire(above, [x, 800], [x + 400, 800], [x + 400, 160]);
          above = [x + 400, 160];
        }
      }
      sketch
        .add("RD11", "resistor", [600, 800], { rot: 1, params: { ohms: 1e3 } })
        .wire(above, "RD11.1")
        .ground("RD11.2")
        .wire("RV1.wiper", [700, 120])
        .label([460, 120], "vin", 3);
      const segments = Array.from({ length: 10 }, (_, k) => k + 1);
      const bar = segments.map((k) => `BAR1.A${k}`);
      resistorRows(
        sketch,
        segments.map((k) => `R${k}`),
        470,
        1000,
        bar,
        1060,
      );
      return sketch
        .label([1000, sketch.pin("R1.1")[1]], "vcc", 3)
        .probes("vin")
        .done();
    },
  },
  {
    id: "analog-switch-selector",
    title: "Analog switch input selector",
    description:
      "A CD4066 connects one of four voltages from a divider (1, 2, 3 and 4 V) to the meter. Close one control switch at a time: S2 is closed, so the meter reads 2 V.",
    category: "Mixed signal",
    keywords: "analog switch cd4066 multiplexer selector bilateral switch input select",
    level: "intermediate",
    tags: ["cd4066", "switch-ic", "mux"],
    caption: [
      "The divider makes 1, 2, 3 and 4 V; each control switch connects one of them to the meter.",
      "Close one switch at a time: S2 is closed, so the meter reads 2 V.",
    ],
    build: () => {
      const sketch = chain(
        source(new Sketch("analog-switch-selector.mcusim"), [40, 300]),
        "RD",
        120,
        100,
        5,
        1e3,
      )
        .add("U1", "chip", [900, 260], { model: "CD4066" })
        .add("VM1", "voltmeter", [1060, 280], { rot: 1 })
        .bus(
          [1, 2, 3, 4].flatMap((k) => [`U1.${k}A`, `U1.${k}C`]),
          [1, 2, 3, 4].flatMap((k) => [`in${k}`, `c${k}`]),
          2,
        )
        .wire("U1.1B", [980, 240], [980, 300], "U1.4B")
        .wire("U1.2B", [980, 260])
        .wire("U1.3B", [980, 280])
        .wire([980, 240], "VM1.1")
        .ground("VM1.2")
        .label("VM1.1", "out", 3);
      // The supply rail runs along the top, down to the divider and to each control switch.
      const rail: [number, number][] = [];
      for (let k = 1; k <= 4; k++) {
        // Tap k (k volts) is below resistor 5 − k of the chain.
        sketch.label(`RD${5 - k}.2`, `in${k}`, 0);
        const x = 120 + 140 * k;
        rail.push([x, 60]);
        sketch
          .add(`S${k}`, "switch", [x, 160], { rot: 1, params: { closed: k === 2 ? 1 : 0 } })
          .add(`RP${k}`, "resistor", [x, 300], { rot: 1, params: { ohms: 10e3 } })
          .wire([x, 60], `S${k}.1`)
          .wire(`S${k}.2`, `RP${k}.1`)
          .label([x, 230], `c${k}`, 0)
          .ground(`RP${k}.2`);
      }
      return sketch
        .wire("V1.1", [40, 60], [120, 60], ...rail)
        .wire([120, 60], "RD1.1")
        .probes("out")
        .done();
    },
  },
  {
    id: "adc-dac",
    title: "ADC and DAC round trip",
    description:
      "An 8-bit ADC samples the potentiometer at 100 kHz and an 8-bit DAC turns the code back into a voltage; the two meters differ by less than one step (5 V / 256).",
    category: "Mixed signal",
    keywords: "adc dac analog digital converter quantisation sample resolution bits potentiometer",
    level: "intermediate",
    tags: ["adc", "dac", "converter"],
    caption: [
      "The ADC samples RV1 at 100 kHz and the DAC turns each code back into a voltage.",
      "The two meters differ by less than one step, 5 V / 256.",
    ],
    build: () =>
      source(new Sketch("adc-dac.mcusim"), [40, 240])
        .add("RV1", "potentiometer", [120, 240], { rot: 1, params: { position: 0.37 } })
        .add("CLK1", "clock", [300, 420], { params: { freq: 100e3 } })
        .add("ADC1", "adc", [460, 240])
        .add("DAC1", "dac", [640, 240])
        .add("VM1", "voltmeter", [760, 280], { rot: 1 })
        .add("VM2", "voltmeter", [240, 280], { rot: 1 })
        .wire("V1.1", [40, 160], [120, 160], "RV1.end 1")
        .ground("RV1.end 2")
        .wire("RV1.wiper", [240, 240], "ADC1.VIN")
        .wire([240, 240], "VM2.1")
        .label([320, 240], "vin", 3)
        .wire("CLK1.out", [360, 420], [360, 260], "ADC1.CLK")
        .wire("ADC1.D0", "DAC1.D0")
        .wire("ADC1.D1", "DAC1.D1")
        .wire("ADC1.D2", "DAC1.D2")
        .wire("ADC1.D3", "DAC1.D3")
        .wire("ADC1.D4", "DAC1.D4")
        .wire("ADC1.D5", "DAC1.D5")
        .wire("ADC1.D6", "DAC1.D6")
        .wire("ADC1.D7", "DAC1.D7")
        .wire("DAC1.OUT", "VM1.1")
        .label([720, 240], "out", 3)
        .ground("VM1.2")
        .ground("VM2.2")
        .probes("vin", "out")
        .done(),
  },
];
