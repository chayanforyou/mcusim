/**
 * Latches, flip-flops, counters and shift registers.
 * Add an example here and its simulation check in `tests/sequential.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";
import { exampleOf, gate, lamp, resistorRows, supply } from "./kit";

const base = exampleOf("Sequential");
/** An example (see `exampleOf`) with its caption lines, and why it keeps supply labels if it does. */
const example = (
  caption: string[],
  supplyLabels: string | undefined,
  ...a: Parameters<typeof base>
): Example => ({
  ...base(...a),
  caption,
  ...(supplyLabels ? { supplyLabels } : {}),
});

/** Bytes the 74HC595 example shifts out, one after the other. */
export const SHIFT_OUT_BYTES = [0x18, 0x24, 0x42, 0x81];
/** Pattern words per byte: two per bit (clock low, then high), then a latch pulse. */
export const SHIFT_OUT_WORDS = 18;

/** Pattern text that shifts `bytes` out MSB first (bit 0 SER, bit 1 SRCLK, bit 2 RCLK), latching each. */
function shiftOutPattern(bytes: number[]): string {
  const hex = (w: number) => w.toString(16).toUpperCase().padStart(2, "0");
  const lines = bytes.map((b) => {
    const bits = [7, 6, 5, 4, 3, 2, 1, 0].flatMap((k) => [(b >> k) & 1, ((b >> k) & 1) | 2]);
    return `${[...bits, 4, 0].map(hex).join(" ")}  # ${hex(b)}`;
  });
  return ["# bit 0 SER, bit 1 SRCLK, bit 2 RCLK: 8 bits MSB first, then latch", ...lines].join("\n");
}

/** Lamps on both Q outputs of dual flip-flop `id`: D1 above on 1Q, D2 below on 2Q, clear of the ~Q flags. */
function outputLamps(sketch: Sketch, id: string, ohms?: number): Sketch {
  const [x, y] = sketch.pin(`${id}.1Q`);
  sketch
    .wire(`${id}.1Q`, [x + 40, y], [x + 40, y - 80])
    .wire(`${id}.2Q`, [x + 140, y + 40], [x + 140, y + 120]);
  lamp(sketch, 1, [x + 40, y - 80], "Green", { to: [x + 180, y - 80], ohms }).label(
    [x + 100, y - 80],
    "Q1",
    3,
  );
  return lamp(sketch, 2, [x + 140, y + 120], "Green", { to: [x + 180, y + 120], ohms }).label(
    [x + 140, y + 80],
    "Q2",
    0,
  );
}

/** LED `D<n>` with its resistor `R<10 + n>` hanging down from `[x, y]`, for a stage drawn above it. */
const lampBelow = (sketch: Sketch, n: number, [x, y]: Pt, color: string) =>
  sketch
    .add(`R${10 + n}`, "resistor", [x, y + 40], { rot: 1, params: { ohms: 330 } })
    .add(`D${n}`, "led", [x, y + 140], { rot: 1, model: color })
    .wire(`R${10 + n}.2`, `D${n}.anode`)
    .ground(`D${n}.cathode`);

/** A logic input as `switchInputs` draws it. */
interface Input {
  net: string;
  /** A push button (high only while held) instead of a toggle switch. */
  button?: boolean;
}

/**
 * The 5 V source V1 and logic inputs down a column: switch (or push button) S<k> at
 * [160, ys[k]] fed from the supply bus at x = 120, and a 10 kΩ pull-down R<k> at x = 240, so the
 * input is high while closed. V1's + pin is level with S1's and the bus runs down the switches.
 * Each input's name is a flag on its wire at x = 280: the caller carries the wire on from
 * [240, y] past it (or ends it there, on the flag).
 */
function switchInputs(sketch: Sketch, ins: Input[], ys: number[]): Sketch {
  sketch.add("V1", "dcVoltage", [60, ys[0] + 40], { params: { volts: 5 } }).ground("V1.2");
  ins.forEach(({ net, button }, k) => {
    const [sw, r, y] = [`S${k + 1}`, `R${k + 1}`, ys[k]];
    sketch
      .add(sw, button ? "pushButton" : "switch", [160, y], button ? {} : { params: { closed: 0 } })
      .add(r, "resistor", [240, y + 60], { rot: 1, params: { ohms: 10e3 } })
      .wire(`${sw}.2`, [240, y], `${r}.1`)
      .ground(`${r}.2`)
      .label([280, y], net, 3);
  });
  return sketch.wire("V1.1", ...ins.map((_, k) => `S${k + 1}.1`));
}

/** Lamps on flip-flop `id`: green D1 on Q, red D2 on ~Q (taken down 140), with Q and QN named. */
function qLamps(sketch: Sketch, id: string): Sketch {
  const [x, y] = sketch.pin(`${id}.Q`);
  sketch.wire(`${id}.~Q`, [x + 40, y + 20], [x + 40, y + 140]);
  lamp(sketch, 1, `${id}.Q`, "Green", { to: [x + 80, y] }).label([x + 40, y], "Q", 3);
  return lamp(sketch, 2, [x + 40, y + 140], "Red", { to: [x + 80, y + 140] }).label(
    [x + 60, y + 140],
    "QN",
    3,
  );
}

export const SEQUENTIAL: Example[] = [
  example(
    [
      "Each NOR's output feeds the other's input, so the pair remembers.",
      "Press S1 to set Q, S2 to reset it.",
    ],
    undefined,
    "sr-latch",
    "SR latch from two NOR gates",
    "intermediate",
    ["latch", "memory", "nor"],
    "sr latch set reset flip flop nor cross coupled memory bistable",
    "Each NOR gate's output feeds the other's input, so the pair remembers. Press S1 (set) and Q lights; let go and it stays lit until you press S2 (reset).",
    (sketch) => {
      switchInputs(
        sketch,
        [
          { net: "S", button: true },
          { net: "R", button: true },
        ],
        [140, 300],
      );
      gate(sketch, "U2", "nor", [520, 160], []);
      gate(sketch, "U1", "nor", [520, 320], [])
        .wire([240, 140], "U2.A")
        .wire([240, 300], "U1.A")
        // Cross-coupled: Q back to U2, QN back to U1.
        .wire([600, 320], [600, 220], [440, 220], [440, 180], "U2.B")
        .wire([620, 160], [620, 240], [460, 240], [460, 340], "U1.B")
        .label([660, 320], "Q", 3)
        .label([660, 160], "QN", 3)
        .logic("S", "R", "Q", "QN");
      lamp(sketch, 1, "U1.Y", "Green", { to: [680, 320] });
      return lamp(sketch, 2, "U2.Y", "Red", { to: [680, 160] });
    },
    "Press S1 to set Q, S2 to reset it",
  ),
  example(
    [
      "While EN is held, Q follows D: the latch is transparent.",
      "Release S2 and Q keeps its last value, whatever D does.",
    ],
    undefined,
    "gated-d-latch",
    "Gated D latch",
    "intermediate",
    ["latch", "d-latch", "nand"],
    "d latch gated transparent enable nand memory data",
    "While S2 (EN) is held, Q follows switch S1 (D): the latch is transparent. Release S2 and Q keeps the last value, however D changes.",
    (sketch) => {
      switchInputs(sketch, [{ net: "D" }, { net: "EN", button: true }], [140, 280]);
      gate(sketch, "U1", "nand", [520, 160], []);
      gate(sketch, "U3", "not", [400, 400], []);
      gate(sketch, "U2", "nand", [520, 420], []);
      gate(sketch, "U4", "nand", [720, 180], []);
      gate(sketch, "U5", "nand", [720, 440], [])
        .wire([240, 140], "U1.A")
        .wire([320, 140], [320, 400], "U3.A")
        .wire("U3.Y", "U2.A")
        .wire([240, 280], [460, 280], [460, 180], "U1.B")
        .wire([460, 280], [460, 440], "U2.B")
        .wire("U1.Y", "U4.A")
        .wire("U2.Y", "U5.A")
        // Cross-coupled: Q back to U5, QN back to U4.
        .wire([800, 180], [800, 260], [640, 260], [640, 460], "U5.B")
        .wire([820, 440], [820, 320], [660, 320], [660, 200], "U4.B")
        .label([860, 180], "Q", 3)
        .label([860, 440], "QN", 3)
        .logic("D", "EN", "Q", "QN");
      lamp(sketch, 1, "U4.Y", "Green", { to: [880, 180] });
      return lamp(sketch, 2, "U5.Y", "Red", { to: [880, 440] });
    },
    "Hold S2 and Q follows S1",
  ),
  example(
    [
      "Q copies D only at the moment CLK rises.",
      "Change D between presses of S2 and Q waits for the next one.",
    ],
    undefined,
    "d-flip-flop",
    "D flip-flop",
    "intermediate",
    ["flip-flop", "edge", "clock"],
    "d flip flop edge triggered clock data register memory",
    "Q copies D (switch S1) only at the moment S2 (CLK) is pressed: the rising edge. Change D between presses and Q waits for the next one.",
    (sketch) => {
      switchInputs(sketch, [{ net: "D" }, { net: "CLK", button: true }], [140, 280])
        .add("U1", "chip", [540, 140], { model: "dff" })
        .wire([240, 140], "U1.D")
        .wire([240, 280], [440, 280], [440, 160], "U1.CLK")
        .logic("D", "CLK", "Q", "QN");
      return qLamps(sketch, "U1");
    },
    "Set S1, then press S2 to clock it in",
  ),
  example(
    [
      "~Q fed back to D makes the flip-flop toggle on every rising clock edge.",
      "Q runs at half the 2 Hz clock: compare them in the logic analyser.",
    ],
    undefined,
    "divide-by-two",
    "Divide by two with a D flip-flop",
    "basic",
    ["divider", "flip-flop", "clock"],
    "divide by two frequency divider d flip flop toggle feedback clock half",
    "Feeding ~Q back to D makes the flip-flop change state on every rising clock edge, so Q runs at half the 2 Hz clock. The logic analyser shows both.",
    (sketch) => {
      sketch
        .add("CLK1", "clock", [240, 240], { params: { freq: 2 } })
        .add("U1", "chip", [440, 220], { model: "dff" })
        .wire("CLK1.out", "U1.CLK")
        .label([300, 240], "CLK", 1)
        .wire("U1.~Q", [540, 240], [540, 300], [340, 300], [340, 220], "U1.D")
        .logic("CLK", "Q");
      return lamp(sketch, 1, "U1.Q", "Green", { net: "Q" }).settings({ window: 4 });
    },
  ),
  example(
    [
      "J alone sets Q, K alone resets it, both toggle it and neither holds it.",
      "Set S1 and S2, then press S3 to clock.",
    ],
    undefined,
    "jk-flip-flop",
    "JK flip-flop",
    "intermediate",
    ["flip-flop", "jk", "toggle"],
    "jk flip flop set reset toggle hold clock edge",
    "Set J (S1) and K (S2), then press S3 (CLK): J alone sets Q, K alone resets it, both together toggle it on every press, and neither holds it.",
    (sketch) => {
      switchInputs(sketch, [{ net: "J" }, { net: "K" }, { net: "CLK", button: true }], [140, 280, 420])
        .add("U1", "chip", [560, 160], { model: "jkff" })
        .wire([240, 140], "U1.J")
        .wire([240, 280], [460, 280], [460, 160], "U1.K")
        .wire([240, 420], [480, 420], [480, 180], "U1.CLK")
        .logic("J", "K", "CLK", "Q", "QN");
      return qLamps(sketch, "U1");
    },
    "Set S1 and S2, then press S3 to clock",
  ),
  example(
    [
      "Each flip-flop toggles on the rising edge of the one before's ~Q.",
      "The LEDs count 0 to 15 in binary, Q0 the lowest bit.",
    ],
    undefined,
    "ripple-counter",
    "4-bit ripple counter",
    "intermediate",
    ["counter", "ripple", "binary"],
    "ripple counter asynchronous binary count jk flip flop toggle divide",
    "Four JK flip-flops with J and K high toggle on each rising edge; each one is clocked by the ~Q of the one before, so the LEDs count 0 to 15 in binary (Q0 the lowest bit) at 2 counts a second.",
    (sketch) => {
      sketch
        .add("V1", "dcVoltage", [80, 220], { params: { volts: 5 } })
        .add("CLK1", "clock", [240, 260], { params: { freq: 2 } })
        .ground("V1.2");
      // J and K of every stage hang from the supply rail.
      const rail: Pt[] = [];
      for (let k = 0; k < 4; k++) {
        const [u, x] = [`U${k + 1}`, 400 + 200 * k];
        rail.push([x - 80, 140]);
        sketch
          .add(u, "chip", [x, 240], { model: "jkff" })
          .wire([x - 80, 140], [x - 80, 220], `${u}.J`)
          .wire([x - 80, 220], [x - 80, 240], `${u}.K`)
          .wire(`${u}.Q`, [x + 80, 240], [x + 80, 360])
          .label([x + 80, 320], `Q${k}`, 0);
        lampBelow(sketch, k + 1, [x + 80, 360], "Green");
        if (k > 0) sketch.wire(`U${k}.~Q`, `${u}.CLK`);
      }
      return sketch
        .wire("V1.1", [80, 140], ...rail)
        .wire("CLK1.out", "U1.CLK")
        .logic("Q0", "Q1", "Q2", "Q3")
        .settings({ window: 8 });
    },
  ),
  example(
    [
      "Set DATA with S1 and press S2: the bit enters Q0.",
      "Every further press moves all four bits one place along.",
    ],
    undefined,
    "shift-register-4-bit",
    "4-bit shift register",
    "intermediate",
    ["shift", "register", "serial"],
    "shift register serial in parallel out sipo d flip flop clock data",
    "Four D flip-flops in a chain. Set DATA with S1, press S2 (CLK), and the bit enters Q0; every further press moves everything one place along.",
    (sketch) => {
      switchInputs(sketch, [{ net: "DATA" }, { net: "CLK", button: true }], [200, 340]);
      const drops: Pt[] = [];
      for (let k = 0; k < 4; k++) {
        const [u, x] = [`U${k + 1}`, 460 + 200 * k];
        sketch
          .add(u, "chip", [x, 200], { model: "dff" })
          .wire([x - 80, 340], [x - 80, 220], `${u}.CLK`)
          .wire(`${u}.Q`, [x + 80, 200], [x + 80, 400])
          .label([x + 80, 280], `Q${k}`, 0);
        lampBelow(sketch, k + 1, [x + 80, 400], "Yellow");
        drops.push([x - 80, 340]);
        if (k > 0) sketch.wire([x - 120, 200], `${u}.D`);
      }
      sketch.wire([240, 340], ...drops).wire([240, 200], "U1.D");
      return sketch.logic("DATA", "CLK", "Q0", "Q1", "Q2", "Q3");
    },
    "Set S1, then press S2 to shift the bit in",
  ),
  example(
    [
      "The first half halves the 4 Hz clock, the second halves it again: Q2 Q1 count 0 to 3.",
      "Hold S1 (RST) to clear both at once.",
    ],
    "the set, reset and data pins of both halves interleave, so ground and feedback wires would cross the inputs",
    "cd4013-divide-by-four",
    "CD4013 divide by four",
    "advanced",
    ["cd4013", "divider", "counter"],
    "cd4013 dual d flip flop divide by four frequency divider two bit counter set reset",
    "Both halves of a CD4013 wired as toggles: the first halves the 4 Hz clock, the second, clocked from the first's ~Q, halves it again. Together Q2 Q1 count 0 to 3; hold S1 (RST) to clear both (S and R act at once, without the clock).",
    (sketch) => {
      switchInputs(sketch, [{ net: "RST", button: true }], [380])
        .add("CLK1", "clock", [360, 260], { params: { freq: 4 } })
        .add("U1", "chip", [560, 300], { model: "CD4013" })
        .wire("CLK1.out", "U1.1CLK")
        .label([440, 260], "CLK", 3)
        .wire([240, 380], "U1.2R")
        .wire([400, 380], [400, 300], "U1.1R")
        .bus(["U1.1D", "U1.1S", "U1.2D", "U1.2CLK", "U1.2S"], ["N1", "GND", "N2", "N1", "GND"])
        .bus(["U1.1~Q", "U1.2~Q"], ["N1", "N2"])
        .logic("CLK", "Q1", "Q2");
      // CD4000 outputs (400 Ω drive at 5 V) get 1 kΩ, so the LED does not pull them out of the high band.
      return outputLamps(sketch, "U1", 1e3).settings({ window: 3 });
    },
  ),
  example(
    [
      "Each press of S1 flips the first flip-flop; every second press flips the second.",
      "The LEDs count presses in binary; S2 clears both.",
    ],
    "the ~PRE pins sit between the other inputs of a dense dual flip-flop, so vcc wires would cross them",
    "toggle-74hc74",
    "Push-button toggle with a 74HC74",
    "intermediate",
    ["74hc74", "toggle", "button"],
    "74hc74 dual d flip flop toggle push button on off clear preset counter",
    "Each press of S1 flips the first flip-flop (its ~Q is fed back to D), and every second press flips the second, so the two LEDs count presses in binary. S2 (CLR) clears both. A real button bounces and would need debouncing; the simulated one does not.",
    (sketch) => {
      // S1 (T) is pulled down from the bus; S2 (CLR) is pulled up from it and pulls the net low.
      sketch
        .add("V1", "dcVoltage", [60, 180], { params: { volts: 5 } })
        .add("S1", "pushButton", [160, 140])
        .add("R1", "resistor", [240, 200], { rot: 1, params: { ohms: 10e3 } })
        .add("S2", "pushButton", [160, 420])
        .add("R2", "resistor", [240, 360], { rot: 1, params: { ohms: 10e3 } })
        .ground("V1.2")
        .wire("V1.1", "S1.1")
        .wire([120, 140], [120, 300], [240, 300], "R2.1")
        .wire("S1.2", [240, 140], "R1.1")
        .ground("R1.2")
        .wire("S2.2", [240, 420], "R2.2")
        .wire("S2.1", [120, 460])
        .ground([120, 460])
        .label([280, 140], "T", 3)
        .label([280, 420], "CLR", 1)
        .add("U1", "chip", [560, 260], { model: "74HC74" })
        .wire([240, 140], [400, 140], [400, 240], "U1.1CLK")
        .wire([240, 420], [360, 420], [360, 280], "U1.2~CLR")
        .wire([360, 280], [360, 200], "U1.1~CLR")
        .bus(["U1.1D", "U1.1~PRE", "U1.2D", "U1.2CLK", "U1.2~PRE"], ["N1", "vcc", "N2", "N1", "vcc"])
        .bus(["U1.1~Q", "U1.2~Q"], ["N1", "N2"])
        .label("V1.1", "vcc", 3)
        .logic("T", "CLR", "Q1", "Q2");
      return outputLamps(sketch, "U1");
    },
    "Press S1 to count, S2 to clear",
  ),
  example(
    [
      "A 5 Hz clock steps the CD4017, which raises one output at a time.",
      "The light runs along the row and starts over; CO is high for the first five counts.",
    ],
    undefined,
    "led-chaser-4017",
    "LED chaser with a CD4017",
    "intermediate",
    ["cd4017", "chaser", "counter"],
    "cd4017 decade counter led chaser running light one hot sequencer clock",
    "A 5 Hz clock steps a CD4017, which raises one of its ten outputs at a time, so the light runs along the row and starts over. Only one LED is on at once, so they share one resistor; 1 kΩ keeps the current within what a CD4017 output can source.",
    (sketch) => {
      sketch
        .add("CLK1", "clock", [300, 280], { params: { freq: 5 } })
        .add("U1", "chip", [460, 300], { model: "CD4017" })
        .add("R1", "resistor", [1400, 560], { params: { ohms: 1e3 } })
        .wire("CLK1.out", "U1.CLK")
        .label([360, 280], "CLK", 3)
        .wire("U1.INH", [380, 300], [380, 320])
        .wire("U1.RST", [380, 320])
        .ground([380, 320])
        .label("U1.CO", "CO", 0)
        .logic("CLK", "CO");
      // One column per output, Q9 nearest, so the leads fan out without crossing; 80 apart, so
      // each LED's id has room beside it.
      for (let k = 0; k < 10; k++)
        sketch
          .add(`D${k + 1}`, "led", [600 + 80 * (9 - k), 520], { rot: 1, model: "Red" })
          .wire(`U1.Q${k}`, `D${k + 1}.anode`);
      return sketch
        .wire(...Array.from({ length: 10 }, (_, k) => `D${10 - k}.cathode`), "R1.1")
        .wire("R1.2", [1480, 560])
        .ground([1480, 560])
        .settings({ window: 2 });
    },
  ),
  example(
    [
      "The pattern generator plays SER, SRCLK and RCLK as a microcontroller would.",
      "The bar changes only on the RCLK latch pulse, never while bits move.",
    ],
    "~SRCLR sits between the clock inputs, so a vcc wire would cross them",
    "shift-out-74hc595",
    "Shifting bytes into a 74HC595",
    "advanced",
    ["74hc595", "serial", "latch"],
    "74hc595 shift register serial out spi bit bang latch pattern generator led bar",
    "The pattern generator plays the three wires a microcontroller would: a data bit on SER, a pulse on SRCLK to shift it in, and after eight bits a pulse on RCLK to copy them to the outputs at once. The bar only changes on the latch, never while bits are moving.",
    (sketch) => {
      supply(sketch, [80, 300])
        .add("PG1", "patternGen", [220, 300], {
          params: { rate: 40 },
          text: shiftOutPattern(SHIFT_OUT_BYTES),
        })
        .add("U1", "chip", [520, 300], { model: "74HC595" })
        .add("BAR1", "ledBar", [900, 320], { model: "Green" })
        .bus(["PG1.D0", "PG1.D1", "PG1.D2"], ["SER", "SCK", "RCK"])
        .bus(["U1.SER", "U1.SRCLK", "U1.~SRCLR", "U1.RCLK"], ["SER", "SCK", "vcc", "RCK"])
        .ground("U1.~OE")
        .logic("SER", "SCK", "RCK");
      const rows = Array.from({ length: 8 }, (_, k) => k + 1);
      return resistorRows(
        sketch,
        rows.map((k) => `R${k}`),
        470,
        [..."ABCDEFGH"].map((q) => `U1.Q${q}`),
        rows.map((k) => `BAR1.A${k}`),
        720,
      )
        .wire(...rows.map((k) => `BAR1.K${k}`), [980, 360])
        .ground([980, 360])
        .settings({ window: 1 });
    },
  ),
  {
    id: "decade-counter-7seg",
    title: "Decade counter on a 7-segment display",
    description:
      "A 2 Hz clock steps a 74HC161; a NAND gate clears it at ten, and a CD4511 decodes the count 0 to 9 onto a common-cathode display. One resistor in the common lead keeps the parts count low (brightness varies a little with the digit).",
    category: "Sequential",
    keywords: "counter 74hc161 cd4511 bcd decoder seven segment display clock nand reset",
    level: "intermediate",
    tags: ["counter", "bcd", "7-segment"],
    caption: [
      "U1 counts the 2 Hz clock; the NAND clears it the moment it reaches ten.",
      "U2 shows the count 0 to 9 on the display.",
    ],
    supplyLabels:
      "the NAND's clear loop runs round the counter's tie-high pins, so rail wires would cross it",
    build: () => {
      const sketch = new Sketch("decade-counter-7seg.mcusim")
        .add("V1", "dcVoltage", [80, 320], { params: { volts: 5 } })
        .add("CLK1", "clock", [140, 180], { params: { freq: 2 } })
        .add("U1", "chip", [300, 240], { model: "74HC161" })
        .add("U2", "chip", [520, 260], { model: "CD4511" })
        .add("U3", "gate", [460, 500], { model: "nand" })
        .add("DS1", "sevenSeg", [720, 280], { model: "Red" })
        .add("R1", "resistor", [720, 440], { rot: 1, params: { ohms: 150 } })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .wire("CLK1.out", "U1.CLK")
        .label([220, 180], "CLK", 1)
        .wire("U1.ENP", [220, 280], [220, 320], "U1.~LOAD")
        .wire("U1.ENT", [220, 300])
        .label([220, 320], "vcc", 1);
      ["Q0", "Q1", "Q2", "Q3"].forEach((q, k) => sketch.wire(`U1.${q}`, `U2.${"ABCD"[k]}`));
      for (const seg of "abcdefg") sketch.wire(`U2.${seg}`, `DS1.${seg}`);
      return sketch
        .wire("U2.~LT", [440, 280], [440, 380])
        .wire("U2.~BI", [440, 300])
        .label([440, 380], "vcc", 1)
        .ground("U2.LE")
        .wire("DS1.common", "R1.1")
        .ground("R1.2")
        .wire([400, 260], [400, 480], "U3.A")
        .wire([380, 220], [380, 520], "U3.B")
        .wire("U3.Y", [520, 500], [520, 540], [200, 540], [200, 160], "U1.~CLR")
        .label([500, 540], "CLR", 1)
        .logic("CLK", "CLR")
        .settings({ window: 6 })
        .done();
    },
  },
  {
    id: "johnson-shift-register",
    title: "Shift register light chaser",
    description:
      "A 74HC595 with its last stage inverted back into SER is an 8-bit Johnson counter: LEDs fill up one by one, then empty, 16 steps per cycle.",
    category: "Sequential",
    keywords: "74hc595 shift register johnson counter twisted ring chaser led serial",
    level: "intermediate",
    tags: ["74hc595", "shift", "chaser"],
    caption: [
      "QH' comes back inverted into SER: the LEDs fill up one by one, then empty.",
      "One cycle is 16 clock steps.",
    ],
    supplyLabels: "~SRCLR sits between the two clock pins, so a vcc wire would cross the clock",
    build: () => {
      const sketch = new Sketch("johnson-shift-register.mcusim")
        .add("V1", "dcVoltage", [80, 240], { params: { volts: 5 } })
        .add("CLK1", "clock", [80, 460], { params: { freq: 4 } })
        .add("U1", "chip", [300, 240], { model: "74HC595" })
        .add("U2", "gate", [300, 380], { rot: 2, model: "not" })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("CLK1.out", "clk")
        .label("U1.SRCLK", "clk")
        .label("U1.RCLK", "clk")
        .label("U1.~SRCLR", "vcc")
        .ground("U1.~OE")
        .wire("U1.QH'", [380, 320], [380, 380], "U2.A")
        .wire("U2.Y", [160, 380], [160, 200], "U1.SER")
        .label([160, 340], "ser", 2)
        .logic("clk", "ser");
      // One column per output, QH nearest, so the leads fan out without crossing.
      ["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH"].forEach((q, k) => {
        const x = 440 + 80 * (7 - k);
        sketch
          .add(`R${k + 1}`, "resistor", [x, 440], { rot: 1, params: { ohms: 470 } })
          .add(`D${k + 1}`, "led", [x, 560], { rot: 1, model: "Green" })
          .wire(`U1.${q}`, [x, sketch.pin(`U1.${q}`)[1]], `R${k + 1}.1`)
          .wire(`R${k + 1}.2`, `D${k + 1}.anode`)
          .ground(`D${k + 1}.cathode`);
      });
      return sketch.settings({ window: 5 }).done();
    },
  },
  {
    id: "logic-analyser-counter",
    title: "Logic analyser on a binary counter",
    description:
      "A 1 kHz clock drives a 74HC161; the logic analyser shows each output at half the frequency of the one before, and the frequency counter reads 62.5 Hz on Q3.",
    category: "Sequential",
    keywords: "logic analyzer analyser timing diagram binary counter 74hc161 frequency counter divider",
    level: "intermediate",
    tags: ["analyser", "counter", "timing"],
    caption: [
      "Each counter output runs at half the frequency of the one before.",
      "The logic analyser shows all five; FC1 reads 62.5 Hz on q3.",
    ],
    build: () => {
      const sketch = new Sketch("logic-analyser-counter.mcusim")
        .add("V1", "dcVoltage", [80, 400], { params: { volts: 5 } })
        .add("CLK1", "clock", [220, 240], { params: { freq: 1e3 } })
        .add("U1", "chip", [400, 300], { model: "74HC161" })
        .add("FC1", "freqCounter", [620, 320])
        .ground("V1.2")
        // ~CLR from the rail on top; ENP, ENT and ~LOAD from V1 level with ENT.
        .wire("V1.1", [80, 160], [320, 160], [320, 220], "U1.~CLR")
        .wire("V1.1", [300, 360], "U1.ENT")
        .wire("U1.ENP", [300, 340], [300, 380], "U1.~LOAD")
        .wire("CLK1.out", "U1.CLK")
        .label([300, 240], "clk", 1)
        .wire("U1.Q3", "FC1.in")
        .label([500, 320], "q3", 1)
        .logic("clk", "q0", "q1", "q2", "q3");
      for (const q of ["Q0", "Q1", "Q2"]) sketch.label(`U1.${q}`, q.toLowerCase());
      return sketch.settings({ speed: 0.01 }).done();
    },
  },
];
