/**
 * Combinational logic: gates, adders, decoders, multiplexers and displays.
 * Add an example here and its simulation check in `tests/logic.sim.test.ts`.
 * The lamp and gate helpers live in `kit.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";
import { exampleOf, wirePairs, lamp, resistorRows } from "./kit";

const base = exampleOf("Logic");
/** An example (see `exampleOf`) with its caption lines. */
const example = (caption: string[], ...a: Parameters<typeof base>): Example => ({ ...base(...a), caption });

/** A logic input as `switchInputs` draws it. */
interface Input {
  net: string;
  /** A push button (high only while held) instead of a toggle switch. */
  button?: boolean;
  /** Switch closed as saved. */
  closed?: number;
}

/**
 * The 5 V source V1 and logic inputs down a column: switch (or push button) S<k> at
 * [160, ys[k]] fed from the supply bus at x = 120, and a 10 kΩ pull-down R<k> at x = 240, so the
 * input is high while closed. V1's + pin is level with S1's and the bus runs down the switches;
 * with `top`, V1 rises to a rail at y = `top` instead, which the caller carries on from
 * [120, top]. Each input's name is a flag on its wire at x = 280: the caller carries the wire on
 * from [240, y] past it.
 */
function switchInputs(sketch: Sketch, ins: Input[], ys: number[], top?: number): Sketch {
  sketch.add("V1", "dcVoltage", [60, ys[0] + 40], { params: { volts: 5 } }).ground("V1.2");
  ins.forEach(({ net, button, closed }, k) => {
    const [sw, r, y] = [`S${k + 1}`, `R${k + 1}`, ys[k]];
    sketch
      .add(sw, button ? "pushButton" : "switch", [160, y], button ? {} : { params: { closed: closed ?? 0 } })
      .add(r, "resistor", [240, y + 60], { rot: 1, params: { ohms: 10e3 } })
      .wire(`${sw}.2`, [240, y], `${r}.1`)
      .ground(`${r}.2`)
      .label([300, y], net, 3);
  });
  const bus = ins.map((_, k) => `S${k + 1}.1`);
  return top === undefined ? sketch.wire("V1.1", ...bus) : sketch.wire("V1.1", [60, top], [120, top], ...bus);
}

/** Rows 140 apart from y = 140, one per input. */
const rows = (n: number) => Array.from({ length: n }, (_, k) => 140 + 140 * k);

/** One gate between one or two switches and an LED. */
function oneGate(type: string, description: string, keywords: string, caption: string[]): Example {
  const name = type === "not" ? "NOT" : type.toUpperCase();
  return example(
    caption,
    `${type}-gate`,
    `${name} gate`,
    "basic",
    ["gates", type, "truth-table"],
    `${type} gate boolean truth table switch led ${keywords}`,
    description,
    (sketch) => {
      if (type === "not") {
        switchInputs(sketch, [{ net: "A" }], [140])
          .add("U1", "gate", [440, 140], { model: type })
          .wire([240, 140], "U1.A")
          .logic("A", "Y");
      } else {
        switchInputs(sketch, [{ net: "A" }, { net: "B" }], rows(2))
          .add("U1", "gate", [440, 200], { model: type })
          .wire([240, 140], [360, 140], [360, 180], "U1.A")
          .wire([240, 280], [360, 280], [360, 220], "U1.B")
          .logic("A", "B", "Y");
      }
      return lamp(sketch, 1, "U1.Y", "Red", { net: "Y" });
    },
  );
}

/** Gate `id` with its output named `net` and driving lamp `n` (from `to`, default 40 right of Y). */
function gateLamp(sketch: Sketch, id: string, n: number, net: string, color?: string, to?: Pt) {
  return lamp(sketch, n, `${id}.Y`, color, { net, ...(to ? { to } : {}) });
}

/** The two-input gate `id` of `type` at `at`, unwired. */
const addGate = (sketch: Sketch, id: string, type: string, at: Pt, inputs = 2) =>
  sketch.add(id, "gate", at, { model: type, ...(inputs > 2 ? { params: { inputs } } : {}) });

const LEVEL_LEDS = ["Red", "Green", "Yellow", "Blue"];

export const LOGIC: Example[] = [
  oneGate(
    "not",
    "The LED shows the opposite of switch S1: open the switch and the LED lights, close it and the LED goes out.",
    "inverter invert",
    [
      "The output is the opposite of the input.",
      "Close S1 and the LED goes out; open it and the LED lights.",
    ],
  ),
  oneGate("and", "The LED lights only while S1 and S2 are both closed.", "both", [
    "The output is high only when A and B are both high.",
    "Close S1 and S2 together to light the LED.",
  ]),
  oneGate("or", "The LED lights when S1, S2 or both are closed, and is dark only with both open.", "either", [
    "The output is high when A, B or both are high.",
    "The LED is dark only with both switches open.",
  ]),
  oneGate(
    "nand",
    "An AND followed by an inverter: the LED goes dark only when S1 and S2 are both closed. Any other gate can be built from NANDs alone.",
    "not and universal",
    [
      "An AND with its output inverted: low only when A and B are both high.",
      "Close both switches to put the LED out.",
    ],
  ),
  oneGate(
    "nor",
    "An OR followed by an inverter: the LED stays lit only while S1 and S2 are both open.",
    "not or universal",
    [
      "An OR with its output inverted: high only when A and B are both low.",
      "Close either switch to put the LED out.",
    ],
  ),
  oneGate(
    "xor",
    "Exclusive OR: the LED lights when S1 and S2 are in different positions and goes out when they match.",
    "exclusive different parity",
    [
      "The output is high when A and B differ.",
      "Flip one switch to light the LED, flip the other to put it out.",
    ],
  ),
  oneGate(
    "xnor",
    "The LED lights when S1 and S2 are in the same position: a one-bit equality detector.",
    "exclusive nor equal equality",
    ["The output is high when A and B are equal.", "The LED lights with both switches open or both closed."],
  ),
  {
    id: "logic-gates",
    title: "Logic gates with switches and LEDs",
    description:
      "Two switches with pull-down resistors feed AND, OR and XOR gates; each output lights an LED. Click S1 and S2 while running to walk through the truth table.",
    category: "Logic",
    keywords: "and or xor gate truth table boolean switch pull-down led",
    level: "basic",
    tags: ["gates", "boolean", "led"],
    caption: [
      "A and B feed three gates at once; each gate lights its own LED.",
      "Flip S1 and S2 to walk through the truth table.",
    ],
    build: () => {
      const sketch = switchInputs(
        new Sketch("logic-gates.mcusim"),
        [{ net: "A", closed: 1 }, { net: "B" }],
        rows(2),
      );
      gateWithLed(sketch, 1, "and", 140, "Red");
      gateWithLed(sketch, 2, "or", 260, "Green");
      gateWithLed(sketch, 3, "xor", 380, "Yellow");
      return sketch
        .wire([240, 140], [340, 140], [340, 120], "U1.A")
        .wire([340, 140], [340, 240], "U2.A")
        .wire([340, 240], [340, 360], "U3.A")
        .wire([240, 280], [380, 280], [380, 160], "U1.B")
        .wire([380, 280], "U2.B")
        .wire([380, 280], [380, 400], "U3.B")
        .label("U1.Y", "and", 3)
        .label("U2.Y", "or", 3)
        .label("U3.Y", "xor", 3)
        .logic("A", "B", "and", "or", "xor")
        .done();
    },
  },
  example(
    [
      "SEL high lets A drive the bus, SEL low lets B: the other buffer's output floats.",
      "The two never fight.",
    ],
    "tri-state-bus",
    "Two tri-state buffers sharing a line",
    "intermediate",
    ["tri-state", "bus", "enable"],
    "tristate tri-state three state buffer bus enable high impedance 74hc125 output enable",
    "Buffers U1 and U2 both connect to one bus line, but only the enabled one drives it: SEL (S3) high lets A (S1) through, SEL low lets B (S2) through. The other output floats, so the two never fight.",
    (sketch) => {
      switchInputs(sketch, [{ net: "A" }, { net: "B" }, { net: "SEL" }], rows(3))
        .add("U1", "tristate", [480, 140], { model: "high", flip: true })
        .add("U2", "tristate", [480, 280], { model: "low" })
        .wire([240, 140], "U1.A")
        .wire([240, 280], "U2.A")
        // SEL runs between the buffers: U1 has its enable below, U2 above.
        .wire([240, 420], [400, 420], [400, 200], [480, 200], "U1.EN")
        .wire([480, 200], "U2.~OE")
        .wire("U1.Y", [600, 140], [600, 280], "U2.Y")
        .label([600, 140], "BUS", 3)
        .logic("A", "B", "SEL", "BUS");
      return lamp(sketch, 1, [600, 200], "Yellow");
    },
    "S3 picks whether S1 or S2 drives the bus",
  ),
  example(
    ["XOR gives the sum bit, AND the carry.", "Close both switches: 1 + 1 shows as sum 0, carry 1."],
    "half-adder",
    "Half adder",
    "intermediate",
    ["adder", "binary", "arithmetic"],
    "half adder binary addition sum carry xor and arithmetic",
    "Adds two one-bit numbers A and B: XOR gives the sum bit, AND the carry. Close both switches and 1 + 1 shows as sum 0, carry 1 (binary 10).",
    (sketch) => {
      switchInputs(sketch, [{ net: "A" }, { net: "B" }], rows(2));
      addGate(sketch, "U1", "xor", [480, 160]);
      addGate(sketch, "U2", "and", [480, 320])
        .wire([240, 140], "U1.A")
        .wire([320, 140], [320, 300], "U2.A")
        .wire([240, 280], [360, 280], [360, 180], "U1.B")
        .wire([360, 280], [360, 340], "U2.B")
        .logic("A", "B", "SUM", "CARRY");
      gateLamp(sketch, "U1", 1, "SUM", "Green");
      return gateLamp(sketch, "U2", 2, "CARRY", "Red");
    },
  ),
  example(
    [
      "Two XORs make the sum; the carry out is high when at least two inputs are high.",
      "Chain these to add wider numbers.",
    ],
    "full-adder",
    "Full adder",
    "advanced",
    ["adder", "carry", "arithmetic"],
    "full adder binary addition sum carry in out ripple xor and or arithmetic",
    "Adds A, B and a carry in from the stage before. Two XORs make the sum; the carry out is high when A and B are both 1, or when one of them and the carry in are. Chain these to add numbers of any width.",
    (sketch) => {
      switchInputs(sketch, [{ net: "A" }, { net: "B" }, { net: "CIN" }], rows(3));
      addGate(sketch, "U1", "xor", [480, 160]);
      addGate(sketch, "U3", "and", [480, 320]);
      addGate(sketch, "U2", "xor", [680, 180]);
      addGate(sketch, "U4", "and", [680, 400]);
      addGate(sketch, "U5", "or", [880, 360])
        .wire([240, 140], "U1.A")
        .wire([320, 140], [320, 300], "U3.A")
        .wire([240, 280], [360, 280], [360, 180], "U1.B")
        .wire([360, 280], [360, 340], "U3.B")
        .wire([240, 420], "U4.B")
        .wire([600, 420], [600, 200], "U2.B")
        .wire("U1.Y", "U2.A")
        .wire([560, 160], [560, 380], "U4.A")
        .wire("U3.Y", [780, 320], [780, 340], "U5.A")
        .wire("U4.Y", [780, 400], [780, 380], "U5.B")
        .logic("A", "B", "CIN", "SUM", "COUT");
      gateLamp(sketch, "U2", 1, "SUM", "Green", [960, 180]);
      return gateLamp(sketch, "U5", 2, "COUT", "Red", [960, 360]);
    },
  ),
  example(
    [
      "A NAND with its inputs tied is a NOT; add another and it is an AND.",
      "A NAND of the inverted inputs is an OR.",
    ],
    "nand-universal",
    "NAND makes every gate",
    "intermediate",
    ["nand", "universal", "gates"],
    "nand universal gate not and or de morgan build",
    "Five NAND gates and nothing else: one with its inputs tied is a NOT, a NAND followed by that NOT is an AND, and a NAND of the two inverted inputs is an OR (De Morgan). Compare the three LEDs with the truth tables.",
    (sketch) => {
      switchInputs(sketch, [{ net: "A" }, { net: "B" }], [140, 300]);
      addGate(sketch, "U1", "nand", [480, 140]);
      addGate(sketch, "U2", "nand", [480, 300]);
      addGate(sketch, "U3", "nand", [480, 460]);
      addGate(sketch, "U4", "nand", [680, 220]);
      addGate(sketch, "U5", "nand", [680, 460])
        .wire("U1.A", [400, 120], [400, 160], "U1.B")
        .wire([240, 140], [400, 140])
        .wire("U2.A", [400, 280], [400, 320], "U2.B")
        .wire([240, 300], [400, 300])
        .wire([320, 140], [320, 440], "U3.A")
        .wire([360, 300], [360, 480], "U3.B")
        .wire("U1.Y", [600, 140], [600, 200], "U4.A")
        .wire("U2.Y", [600, 300], [600, 240], "U4.B")
        .wire("U5.A", [600, 440], [600, 480], "U5.B")
        .wire("U3.Y", [600, 460])
        .label([560, 140], "NA", 3)
        .logic("A", "B", "NA", "AND", "OR");
      lamp(sketch, 1, [600, 140], "Yellow", { to: [760, 140] });
      gateLamp(sketch, "U4", 2, "OR", "Green", [760, 220]);
      return gateLamp(sketch, "U5", 3, "AND", "Red", [760, 460]);
    },
  ),
  example(
    [
      "Gate 1 makes N = A NAND B; gates 2 and 3 combine N with each input; gate 4 joins them.",
      "The LED lights when A and B differ.",
    ],
    "xor-from-nand-chip",
    "XOR from one 74HC00",
    "advanced",
    ["74hc00", "nand", "xor"],
    "xor exclusive or 74hc00 quad nand chip four gates build",
    "The four NANDs of a single 74HC00 wired as an XOR: gate 1 makes N = A NAND B, gates 2 and 3 combine N with each input, and gate 4 joins them. The LED lights when A and B differ.",
    (sketch) => {
      switchInputs(sketch, [{ net: "A" }, { net: "B" }], [140, 300]).add("U1", "chip", [600, 260], {
        model: "74HC00",
      });
      // A reaches 1A and 2A, B reaches 1B and 3B; the gates' own nets go by name.
      sketch
        .wire([240, 140], [460, 140], [460, 200], "U1.1A")
        .wire([460, 200], [460, 240], "U1.2A")
        .wire([240, 300], "U1.3B")
        .wire([440, 300], [440, 220], "U1.1B")
        .bus(
          ["U1.1Y", "U1.2B", "U1.3A", "U1.2Y", "U1.4A", "U1.3Y", "U1.4B"],
          ["N", "N", "N", "N1", "N1", "N2", "N2"],
        )
        .label([700, 300], "Y", 1)
        .logic("A", "B", "N", "Y");
      return lamp(sketch, 1, "U1.4Y", "Yellow");
    },
  ),
  example(
    ["Each XNOR is high when its pair of bits match.", "The AND lights the LED only when both pairs do."],
    "two-bit-comparator",
    "Two-bit equality checker",
    "intermediate",
    ["compare", "xnor", "equal"],
    "equality comparator compare two bit numbers xnor and equal match",
    "Compares the two-bit numbers A1 A0 and B1 B0: each XNOR is high when its pair of bits match, and the AND lights the LED only when both pairs do.",
    (sketch) => {
      switchInputs(sketch, [{ net: "A0" }, { net: "A1" }, { net: "B0" }, { net: "B1" }], rows(4));
      addGate(sketch, "U1", "xnor", [520, 160]);
      addGate(sketch, "U2", "xnor", [520, 300]);
      addGate(sketch, "U3", "and", [680, 240])
        .wire([240, 140], "U1.A")
        .wire([240, 280], "U2.A")
        .wire([240, 420], [440, 420], [440, 180], "U1.B")
        .wire([240, 560], [460, 560], [460, 320], "U2.B")
        .wire("U1.Y", [600, 160], [600, 220], "U3.A")
        .wire("U2.Y", [600, 300], [600, 260], "U3.B")
        .logic("A0", "A1", "B0", "B1", "EQ");
      return gateLamp(sketch, "U3", 1, "EQ", "Green");
    },
  ),
  example(
    [
      "The two-bit number A1 A0 lights exactly one of four LEDs.",
      "The inverters make the complements; each AND watches for one code.",
    ],
    "decoder-2-to-4",
    "2-to-4 line decoder",
    "intermediate",
    ["decoder", "address", "one-hot"],
    "decoder 2 to 4 line address select one hot demultiplexer not and",
    "The two-bit number on A1 A0 lights exactly one of four LEDs. Two inverters supply the complements, and each AND gate watches for one code.",
    (sketch) => {
      switchInputs(sketch, [{ net: "A0" }, { net: "A1" }], [140, 300]);
      addGate(sketch, "U1", "not", [400, 200]);
      addGate(sketch, "U2", "not", [400, 360]);
      // Vertical buses, left to right: ~A0, A0, ~A1, A1.
      const [na0, a0, na1, a1] = [520, 560, 600, 640];
      sketch
        .wire([240, 140], [a0, 140])
        .wire([320, 140], [320, 200], "U1.A")
        .wire("U1.Y", [na0, 200])
        .wire([240, 300], [a1, 300])
        .wire([320, 300], [320, 360], "U2.A")
        .wire("U2.Y", [na1, 360]);
      // Each AND's two inputs: the bus it taps for A, then for B.
      const terms = [
        [na1, na0],
        [na1, a0],
        [a1, na0],
        [a1, a0],
      ];
      const ends: Record<number, number[]> = {};
      terms.forEach((xs, k) => {
        const u = `U${k + 3}`;
        addGate(sketch, u, "and", [800, 180 + 120 * k]);
        xs.forEach((x, j) => {
          const [, y] = sketch.pin(`${u}.${"AB"[j]}`);
          sketch.wire([x, y], `${u}.${"AB"[j]}`);
          (ends[x] ??= []).push(y);
        });
        gateLamp(sketch, u, k + 1, `Y${k}`, LEVEL_LEDS[k]);
      });
      // Each bus runs from its source down (or up) past its last tap.
      const from: Record<number, number> = { [a0]: 140, [na0]: 200, [a1]: 300, [na1]: 360 };
      for (const [x, ys] of Object.entries(ends)) {
        const all = [...ys, from[+x]].sort((p, q) => p - q);
        sketch.wire(...all.map((y): Pt => [+x, y]));
      }
      return sketch.logic("A0", "A1", "Y0", "Y1", "Y2", "Y3");
    },
  ),
  example(
    [
      "A0 to A2 pull one output low, which lights its LED: the LEDs hang from the supply rail.",
      "Close S4 to disable the chip: every LED goes dark.",
    ],
    "decoder-74hc138",
    "74HC138 3-to-8 decoder",
    "advanced",
    ["74hc138", "decoder", "active-low"],
    "74hc138 3 to 8 decoder demultiplexer address chip select active low enable",
    "A0 to A2 pick one of eight outputs, which goes low and lights its LED (the LEDs hang from vcc, so they show active-low outputs). Close S4 to pull the enables high and every output goes dark.",
    (sketch) => {
      switchInputs(sketch, [{ net: "A0" }, { net: "A1" }, { net: "A2" }, { net: "OFF" }], rows(4), 60).add(
        "U1",
        "chip",
        [600, 400],
        { model: "74HC138" },
      );
      wirePairs(
        sketch,
        rows(4).map((y): Pt => [240, y]),
        ["U1.A0", "U1.A1", "U1.A2", "U1.~E1"].map((p) => sketch.pin(p)),
      );
      // ~E2 joins ~E1 (S4); E3 is tied high from the foot of the supply bus.
      sketch
        .wire([500, 440], "U1.~E2")
        .wire("S4.1", [120, 700], [520, 700], [520, 460], "U1.E3")
        .logic("A0", "A1", "A2", "OFF");
      // One column per output from the rail down, ~Y0 nearest, so the leads do not cross.
      const rail: Pt[] = [];
      for (let k = 0; k < 8; k++) {
        const x = 720 + 80 * k;
        rail.push([x, 60]);
        sketch
          .add(`R${k + 11}`, "resistor", [x, 140], { rot: 1, params: { ohms: 470 } })
          .add(`D${k + 1}`, "led", [x, 260], { rot: 1, model: "Red" })
          .wire([x, 60], `R${k + 11}.1`)
          .wire(`R${k + 11}.2`, `D${k + 1}.anode`)
          .wire(`U1.~Y${k}`, [x, sketch.pin(`U1.~Y${k}`)[1]], `D${k + 1}.cathode`);
      }
      return sketch.wire([120, 60], ...rail);
    },
  ),
  example(
    [
      "SEL1 SEL0 pick which of D0 to D3 reaches the LED.",
      "Set a select code, then flip the data switches: only the chosen one counts.",
    ],
    "multiplexer-4-to-1",
    "4-to-1 multiplexer",
    "intermediate",
    ["multiplexer", "select", "data"],
    "multiplexer mux 4 to 1 data selector select lines and or not",
    "The select switches S6 and S5 (SEL1 SEL0) choose which of the data inputs D0 to D3 (S1 to S4) reaches the LED. Set a select code, then flip the data switches: only the chosen one changes the output.",
    (sketch) => {
      const nets = ["D0", "D1", "D2", "D3", "SEL0", "SEL1"];
      switchInputs(
        sketch,
        nets.map((net) => ({ net })),
        rows(6),
      );
      // The inverters' outputs reach the ANDs by name, so no select wire crosses a data wire.
      addGate(sketch, "U1", "not", [440, 700]).wire([240, 700], "U1.A").label("U1.Y", "N0");
      addGate(sketch, "U2", "not", [440, 840]).wire([240, 840], "U2.A").label("U2.Y", "N1");
      ["N1 N0", "N1 SEL0", "SEL1 N0", "SEL1 SEL0"].forEach((term, k) => {
        const u = `U${k + 3}`;
        addGate(sketch, u, "and", [640, 160 + 140 * k], 3).wire([240, 140 + 140 * k], `${u}.A`);
        sketch.bus([`${u}.B`, `${u}.C`], term.split(" "));
      });
      addGate(sketch, "U7", "or", [860, 370], 4);
      wirePairs(
        sketch,
        [3, 4, 5, 6].map((k) => sketch.pin(`U${k}.Y`)),
        ["A", "B", "C", "D"].map((p) => sketch.pin(`U7.${p}`)),
      );
      return gateLamp(sketch, "U7", 1, "Y", "Green").logic(...nets, "Y");
    },
    "S5 and S6 pick an input; S1 to S4 set the data",
  ),
  example(
    [
      "Close one of S1 to S4: Y1 Y0 show its number in binary.",
      "D0 alone gives 00, so V says whether any input is on.",
    ],
    "encoder-4-to-2",
    "4-to-2 encoder",
    "intermediate",
    ["encoder", "binary", "or"],
    "encoder 4 to 2 binary code or gates valid input keypad",
    "Close one of S1 to S4 and the LEDs Y1 Y0 show its number in binary. D0 alone gives code 00, so a third LED says whether any input is on at all.",
    (sketch) => {
      switchInputs(sketch, [{ net: "D0" }, { net: "D1" }, { net: "D2" }, { net: "D3" }], rows(4));
      addGate(sketch, "U1", "or", [680, 180]);
      addGate(sketch, "U2", "or", [680, 320]);
      addGate(sketch, "U3", "or", [680, 480], 4);
      // One vertical bus per input, D0 leftmost; each gate input taps one.
      const bus = [400, 440, 480, 520];
      const taps: [string, number][] = [
        ["U1.A", 1],
        ["U1.B", 3],
        ["U2.A", 2],
        ["U2.B", 3],
        ["U3.A", 0],
        ["U3.B", 1],
        ["U3.C", 2],
        ["U3.D", 3],
      ];
      const ends: number[][] = bus.map((_, k) => [140 + 140 * k]);
      for (const [pin, k] of taps) {
        const [, y] = sketch.pin(pin);
        sketch.wire([bus[k], y], pin);
        ends[k].push(y);
      }
      bus.forEach((x, k) => {
        sketch.wire([240, 140 + 140 * k], [x, 140 + 140 * k]);
        sketch.wire(...[...ends[k]].sort((p, q) => p - q).map((y): Pt => [x, y]));
      });
      gateLamp(sketch, "U1", 1, "Y0", "Red");
      gateLamp(sketch, "U2", 2, "Y1", "Red");
      return gateLamp(sketch, "U3", 3, "V", "Green").logic("D0", "D1", "D2", "D3", "Y0", "Y1", "V");
    },
  ),
  example(
    [
      "Set a binary number with S1 (1), S2 (2), S3 (4) and S4 (8): the CD4511 shows the digit.",
      "Codes 10 to 15 blank the display.",
    ],
    "bcd-seven-segment",
    "BCD to 7-segment display",
    "basic",
    ["7-segment", "bcd", "cd4511"],
    "seven segment display bcd decoder driver cd4511 binary digit common cathode",
    "Set a binary number with S1 (1), S2 (2), S3 (4) and S4 (8); the CD4511 lights the segments for that digit. Codes 10 to 15 blank the display.",
    (sketch) => {
      switchInputs(sketch, [{ net: "B0" }, { net: "B1" }, { net: "B2" }, { net: "B3" }], rows(4))
        .add("U1", "chip", [560, 560], { model: "CD4511" })
        .add("DS1", "sevenSeg", [920, 580], { model: "Red" });
      wirePairs(
        sketch,
        rows(4).map((y): Pt => [240, y]),
        ["U1.A", "U1.B", "U1.C", "U1.D"].map((p) => sketch.pin(p)),
      );
      // ~LT and ~BI are tied high from the foot of the supply bus; LE low lets the code through.
      sketch
        .wire("S4.1", [120, 700], [400, 700], [400, 600], "U1.~BI")
        .wire([400, 600], [400, 580], "U1.~LT")
        .ground("U1.LE")
        .ground("DS1.common")
        .logic("B0", "B1", "B2", "B3");
      const segs = [..."abcdefg"];
      return resistorRows(
        sketch,
        segs.map((_, k) => `R${k + 11}`),
        470,
        segs.map((seg) => `U1.${seg}`),
        segs.map((seg) => `DS1.${seg}`),
        740,
      );
    },
  ),
];

/** Gate `U<n>` of `type` at `y`, lighting an LED through 330 Ω. */
function gateWithLed(sketch: Sketch, n: number, type: string, y: number, color: string) {
  sketch
    .add(`U${n}`, "gate", [480, y], { model: type })
    .add(`R${n + 2}`, "resistor", [600, y], { params: { ohms: 330 } })
    .add(`D${n}`, "led", [720, y], { model: color })
    .wire(`U${n}.Y`, `R${n + 2}.1`)
    .wire(`R${n + 2}.2`, `D${n}.anode`)
    .wire(`D${n}.cathode`, [800, y])
    .ground([800, y]);
}
