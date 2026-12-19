/**
 * Combinational logic: gates, adders, decoders, multiplexers and displays.
 * Add an example here and its simulation check in `tests/logic.sim.test.ts`.
 * The input, lamp and supply helpers live in `kit.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";
import { exampleOf, gate, input, inputs, lamp, resistorRows, supply } from "./kit";

const example = exampleOf("Logic");

/** One gate between one or two switches and an LED. */
function oneGate(type: string, description: string, keywords: string): Example {
  const name = type === "not" ? "NOT" : type.toUpperCase();
  return example(
    `${type}-gate`,
    `${name} gate`,
    "basic",
    ["gates", type, "truth-table"],
    `${type} gate boolean truth table switch led ${keywords}`,
    description,
    (s) => {
      supply(s, [80, 520]).add("U1", "gate", [440, 220], { model: type });
      if (type === "not") input(s, 1, "A", [160, 220], { flag: 3 }).wire([280, 220], "U1.A");
      else {
        input(s, 1, "A", [160, 140], { flag: 3 }).wire([280, 140], "U1.A");
        input(s, 2, "B", [160, 300], { flag: 1 }).wire([280, 300], "U1.B");
      }
      return lamp(s, 1, "U1.Y", "Red", { net: "Y" });
    },
  );
}

/** Gate `id` with its output named `net` and driving lamp `n`. */
function gateLamp(
  s: Sketch,
  id: string,
  type: string,
  at: Pt,
  ins: string[],
  n: number,
  net: string,
  color?: string,
) {
  return lamp(gate(s, id, type, at, ins), n, `${id}.Y`, color, { net });
}

const LEVEL_LEDS = ["Red", "Green", "Yellow", "Blue"];

export const LOGIC: Example[] = [
  oneGate(
    "not",
    "The LED shows the opposite of switch S1: open the switch and the LED lights, close it and the LED goes out.",
    "inverter invert",
  ),
  oneGate("and", "The LED lights only while S1 and S2 are both closed.", "both"),
  oneGate("or", "The LED lights when S1, S2 or both are closed, and is dark only with both open.", "either"),
  oneGate(
    "nand",
    "An AND followed by an inverter: the LED goes dark only when S1 and S2 are both closed. Any other gate can be built from NANDs alone.",
    "not and universal",
  ),
  oneGate(
    "nor",
    "An OR followed by an inverter: the LED stays lit only while S1 and S2 are both open.",
    "not or universal",
  ),
  oneGate(
    "xor",
    "Exclusive OR: the LED lights when S1 and S2 are in different positions and goes out when they match.",
    "exclusive different parity",
  ),
  oneGate(
    "xnor",
    "The LED lights when S1 and S2 are in the same position: a one-bit equality detector.",
    "exclusive nor equal equality",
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
    build: () => {
      const s = new Sketch("logic-gates.mcusim")
        .add("V1", "dcVoltage", [80, 300], { params: { volts: 5 } })
        .add("S1", "switch", [160, 120], { params: { closed: 1 } })
        .add("R1", "resistor", [240, 200], { rot: 1, params: { ohms: 10e3 } })
        .add("S2", "switch", [160, 440], { params: { closed: 0 } })
        .add("R2", "resistor", [240, 520], { rot: 1, params: { ohms: 10e3 } })
        .label("V1.1", "vcc")
        .ground("V1.2")
        .label("S1.1", "vcc")
        .label("S2.1", "vcc")
        .ground("R1.2")
        .ground("R2.2");
      gateWithLed(s, 1, "and", 140, "Red");
      gateWithLed(s, 2, "or", 260, "Green");
      gateWithLed(s, 3, "xor", 380, "Yellow");
      return s
        .wire("S1.2", "U1.A")
        .wire([240, 120], "R1.1")
        .wire([320, 120], [320, 360], "U3.A")
        .wire([320, 240], "U2.A")
        .wire("S2.2", [240, 440], "R2.1")
        .wire([240, 440], [360, 440], [360, 160], "U1.B")
        .wire([360, 280], "U2.B")
        .wire([360, 400], "U3.B")
        .label("U1.Y", "and", 3)
        .label("U2.Y", "or", 3)
        .label("U3.Y", "xor", 3)
        .done();
    },
  },
  example(
    "tri-state-bus",
    "Two tri-state buffers sharing a line",
    "intermediate",
    ["tri-state", "bus", "enable"],
    "tristate tri-state three state buffer bus enable high impedance 74hc125 output enable",
    "Buffers U1 and U2 both connect to one bus line, but only the enabled one drives it: SEL (S3) high lets A (S1) through, SEL low lets B (S2) through. The other output floats, so the two never fight.",
    (s) => {
      supply(s, [80, 600]);
      inputs(s, ["A", "B", "SEL"]);
      s.add("U1", "tristate", [460, 160], { model: "high" })
        .add("U2", "tristate", [460, 340], { model: "low" })
        .label("U1.A", "A")
        .label("U1.EN", "SEL")
        .label("U2.A", "B")
        .label("U2.~OE", "SEL")
        .wire("U1.Y", [580, 160], [580, 340], "U2.Y")
        .label([580, 160], "BUS", 3);
      return lamp(s, 1, [580, 250], "Yellow");
    },
    "S3 picks whether S1 or S2 drives the bus",
  ),
  example(
    "half-adder",
    "Half adder",
    "intermediate",
    ["adder", "binary", "arithmetic"],
    "half adder binary addition sum carry xor and arithmetic",
    "Adds two one-bit numbers A and B: XOR gives the sum bit, AND the carry. Close both switches and 1 + 1 shows as sum 0, carry 1 (binary 10).",
    (s) => {
      supply(s, [80, 460]);
      inputs(s, ["A", "B"]);
      gateLamp(s, "U1", "xor", [440, 160], ["A", "B"], 1, "SUM", "Green");
      return gateLamp(s, "U2", "and", [440, 320], ["A", "B"], 2, "CARRY", "Red");
    },
  ),
  example(
    "full-adder",
    "Full adder",
    "advanced",
    ["adder", "carry", "arithmetic"],
    "full adder binary addition sum carry in out ripple xor and or arithmetic",
    "Adds A, B and a carry in from the stage before. Two XORs make the sum; the carry out is high when A and B are both 1, or when one of them and the carry in are. Chain these to add numbers of any width.",
    (s) => {
      supply(s, [80, 600]);
      inputs(s, ["A", "B", "CIN"]);
      gate(s, "U1", "xor", [440, 140], ["A", "B"], "P");
      gateLamp(s, "U2", "xor", [640, 140], ["P", "CIN"], 1, "SUM", "Green");
      gate(s, "U3", "and", [440, 300], ["A", "B"], "G");
      gate(s, "U4", "and", [440, 440], ["P", "CIN"], "T");
      return gateLamp(s, "U5", "or", [640, 380], ["G", "T"], 2, "COUT", "Red");
    },
  ),
  example(
    "nand-universal",
    "NAND makes every gate",
    "intermediate",
    ["nand", "universal", "gates"],
    "nand universal gate not and or de morgan build",
    "Five NAND gates and nothing else: one with its inputs tied is a NOT, a NAND followed by that NOT is an AND, and a NAND of the two inverted inputs is an OR (De Morgan). Compare the three LEDs with the truth tables.",
    (s) => {
      supply(s, [80, 460]);
      inputs(s, ["A", "B"]);
      gateLamp(s, "U1", "nand", [440, 120], ["A", "A"], 1, "NA", "Yellow");
      gate(s, "U2", "nand", [440, 280], ["B", "B"], "NB");
      gate(s, "U3", "nand", [440, 420], ["A", "B"], "N");
      gateLamp(s, "U4", "nand", [640, 240], ["NA", "NB"], 2, "OR", "Green");
      return gateLamp(s, "U5", "nand", [640, 420], ["N", "N"], 3, "AND", "Red");
    },
  ),
  example(
    "xor-from-nand-chip",
    "XOR from one 74HC00",
    "advanced",
    ["74hc00", "nand", "xor"],
    "xor exclusive or 74hc00 quad nand chip four gates build",
    "The four NANDs of a single 74HC00 wired as an XOR: gate 1 makes N = A NAND B, gates 2 and 3 combine N with each input, and gate 4 joins them. The LED lights when A and B differ.",
    (s) => {
      supply(s, [80, 460]);
      inputs(s, ["A", "B"]);
      s.add("U1", "chip", [460, 220], { model: "74HC00" });
      // Gate u's pins uA, uB and uY, by net.
      const nets = [
        ["A", "B", "N"],
        ["A", "N", "N1"],
        ["N", "B", "N2"],
        ["N1", "N2", ""],
      ];
      nets.forEach((g, u) => g.forEach((net, k) => net && s.label(`U1.${u + 1}${"ABY"[k]}`, net)));
      return lamp(s, 1, "U1.4Y", "Yellow");
    },
  ),
  example(
    "two-bit-comparator",
    "Two-bit equality checker",
    "intermediate",
    ["compare", "xnor", "equal"],
    "equality comparator compare two bit numbers xnor and equal match",
    "Compares the two-bit numbers A1 A0 and B1 B0: each XNOR is high when its pair of bits match, and the AND lights the LED only when both pairs do.",
    (s) => {
      supply(s, [80, 720]);
      inputs(s, ["A0", "A1", "B0", "B1"]);
      gate(s, "U1", "xnor", [440, 200], ["A0", "B0"], "E0");
      gate(s, "U2", "xnor", [440, 440], ["A1", "B1"], "E1");
      return gateLamp(s, "U3", "and", [640, 320], ["E0", "E1"], 1, "EQ", "Green");
    },
  ),
  example(
    "decoder-2-to-4",
    "2-to-4 line decoder",
    "intermediate",
    ["decoder", "address", "one-hot"],
    "decoder 2 to 4 line address select one hot demultiplexer not and",
    "The two-bit number on A1 A0 lights exactly one of four LEDs. Two inverters supply the complements, and each AND gate watches for one code.",
    (s) => {
      supply(s, [80, 460]);
      inputs(s, ["A0", "A1"]);
      gate(s, "U1", "not", [440, 400], ["A0"], "NA0");
      gate(s, "U2", "not", [440, 520], ["A1"], "NA1");
      const terms = [
        ["NA1", "NA0"],
        ["NA1", "A0"],
        ["A1", "NA0"],
        ["A1", "A0"],
      ];
      terms.forEach((ins, k) =>
        gateLamp(s, `U${k + 3}`, "and", [640, 120 + 120 * k], ins, k + 1, `Y${k}`, LEVEL_LEDS[k]),
      );
      return s;
    },
  ),
  example(
    "decoder-74hc138",
    "74HC138 3-to-8 decoder",
    "advanced",
    ["74hc138", "decoder", "active-low"],
    "74hc138 3 to 8 decoder demultiplexer address chip select active low enable",
    "A0 to A2 pick one of eight outputs, which goes low and lights its LED (the LEDs hang from vcc, so they show active-low outputs). Close S4 to pull the enables high and every output goes dark.",
    (s) => {
      supply(s, [80, 740]);
      inputs(s, ["A0", "A1", "A2", "OFF"]);
      s.add("U1", "chip", [460, 300], { model: "74HC138" }).bus(
        ["U1.A0", "U1.A1", "U1.A2", "U1.~E1", "U1.~E2", "U1.E3"],
        ["A0", "A1", "A2", "OFF", "OFF", "vcc"],
      );
      // One column per output, ~Y7 nearest, so the leads fan out without crossing.
      for (let k = 0; k < 8; k++) {
        const x = 600 + 80 * (7 - k);
        s.add(`D${k + 1}`, "led", [x, 480], { rot: 3, model: "Red" })
          .add(`R${k + 11}`, "resistor", [x, 600], { rot: 1, params: { ohms: 470 } })
          .wire(`U1.~Y${k}`, `D${k + 1}.cathode`)
          .wire(`D${k + 1}.anode`, `R${k + 11}.1`)
          .label(`R${k + 11}.2`, "vcc");
      }
      return s;
    },
  ),
  example(
    "multiplexer-4-to-1",
    "4-to-1 multiplexer",
    "intermediate",
    ["multiplexer", "select", "data"],
    "multiplexer mux 4 to 1 data selector select lines and or not",
    "The select switches S6 and S5 (SEL1 SEL0) choose which of the data inputs D0 to D3 (S1 to S4) reaches the LED. Set a select code, then flip the data switches: only the chosen one changes the output.",
    (s) => {
      supply(s, [80, 1000]);
      inputs(s, ["D0", "D1", "D2", "D3", "SEL0", "SEL1"]);
      gate(s, "U1", "not", [440, 680], ["SEL0"], "NSEL0");
      gate(s, "U2", "not", [440, 800], ["SEL1"], "NSEL1");
      const terms = [
        ["D0", "NSEL1", "NSEL0"],
        ["D1", "NSEL1", "SEL0"],
        ["D2", "SEL1", "NSEL0"],
        ["D3", "SEL1", "SEL0"],
      ];
      terms.forEach((ins, k) => gate(s, `U${k + 3}`, "and", [640, 160 + 160 * k], ins, `M${k}`));
      return gateLamp(s, "U7", "or", [840, 400], ["M0", "M1", "M2", "M3"], 1, "Y", "Green");
    },
    "S5 and S6 pick an input; S1 to S4 set the data",
  ),
  example(
    "encoder-4-to-2",
    "4-to-2 encoder",
    "intermediate",
    ["encoder", "binary", "or"],
    "encoder 4 to 2 binary code or gates valid input keypad",
    "Close one of S1 to S4 and the LEDs Y1 Y0 show its number in binary. D0 alone gives code 00, so a third LED says whether any input is on at all.",
    (s) => {
      supply(s, [80, 720]);
      inputs(s, ["D0", "D1", "D2", "D3"]);
      gateLamp(s, "U1", "or", [440, 160], ["D1", "D3"], 1, "Y0", "Red");
      gateLamp(s, "U2", "or", [440, 320], ["D2", "D3"], 2, "Y1", "Red");
      return gateLamp(s, "U3", "or", [440, 500], ["D0", "D1", "D2", "D3"], 3, "V", "Green");
    },
  ),
  example(
    "bcd-seven-segment",
    "BCD to 7-segment display",
    "basic",
    ["7-segment", "bcd", "cd4511"],
    "seven segment display bcd decoder driver cd4511 binary digit common cathode",
    "Set a binary number with S1 (1), S2 (2), S3 (4) and S4 (8); the CD4511 lights the segments for that digit. Codes 10 to 15 blank the display.",
    (s) => {
      supply(s, [80, 720]);
      inputs(s, ["B0", "B1", "B2", "B3"]);
      s.add("U1", "chip", [460, 300], { model: "CD4511" })
        .add("DS1", "sevenSeg", [820, 320], { model: "Red" })
        .bus(["U1.A", "U1.B", "U1.C", "U1.D", "U1.~LT", "U1.~BI"], ["B0", "B1", "B2", "B3", "vcc", "vcc"])
        .label("U1.LE", "GND")
        .ground("DS1.common");
      const segs = [..."abcdefg"];
      return resistorRows(
        s,
        segs.map((_, k) => `R${k + 11}`),
        470,
        segs.map((seg) => `U1.${seg}`),
        segs.map((seg) => `DS1.${seg}`),
        640,
      );
    },
  ),
];

/** Gate `id` of `type` at `y`, lighting an LED through 330 Ω. */
function gateWithLed(s: Sketch, n: number, type: string, y: number, color: string) {
  s.add(`U${n}`, "gate", [460, y], { model: type })
    .add(`R${n + 2}`, "resistor", [560, y], { params: { ohms: 330 } })
    .add(`D${n}`, "led", [680, y], { model: color })
    .wire(`U${n}.Y`, `R${n + 2}.1`)
    .wire(`R${n + 2}.2`, `D${n}.anode`)
    .wire(`D${n}.cathode`, [740, y])
    .ground([740, y]);
}
