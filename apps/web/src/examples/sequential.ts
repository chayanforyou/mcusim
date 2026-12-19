/**
 * Latches, flip-flops, counters and shift registers.
 * Add an example here and its simulation check in `tests/sequential.sim.test.ts`.
 */
import type { Pt } from "@/editor/geometry";
import type { Example } from "./types";
import { Sketch } from "./build";
import { exampleOf, gate, input, inputs, lamp, lampOn, resistorRows, supply } from "./kit";

const example = exampleOf("Sequential");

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

/**
 * Lamps for nets `nets` in a column from `[x, y]`, 80 apart, so each LED's id
 * reads as its own. CD4000 outputs (400 Ω drive at 5 V) get 1 kΩ, so the LED
 * does not pull them out of the high band.
 */
const lampColumn = (s: Sketch, nets: string[], [x, y]: Pt, color?: string, ohms?: number) =>
  nets.forEach((net, k) => lampOn(s, k + 1, net, [x, y + 80 * k], color, ohms));

export const SEQUENTIAL: Example[] = [
  example(
    "sr-latch",
    "SR latch from two NOR gates",
    "intermediate",
    ["latch", "memory", "nor"],
    "sr latch set reset flip flop nor cross coupled memory bistable",
    "Each NOR gate's output feeds the other's input, so the pair remembers. Press S1 (set) and Q lights; let go and it stays lit until you press S2 (reset).",
    (s) => {
      supply(s, [80, 460]);
      inputs(s, ["S", "R"], { button: true });
      gate(s, "U1", "nor", [440, 160], ["R", "QN"]);
      gate(s, "U2", "nor", [440, 360], ["S", "Q"]);
      lamp(s, 1, "U1.Y", "Green", { net: "Q" });
      return lamp(s, 2, "U2.Y", "Red", { net: "QN" });
    },
    "Press S1 to set Q, S2 to reset it",
  ),
  example(
    "gated-d-latch",
    "Gated D latch",
    "intermediate",
    ["latch", "d-latch", "nand"],
    "d latch gated transparent enable nand memory data",
    "While S2 (EN) is held, Q follows switch S1 (D): the latch is transparent. Release S2 and Q keeps the last value, however D changes.",
    (s) => {
      supply(s, [80, 460]);
      input(s, 1, "D", [160, 120]);
      input(s, 2, "EN", [160, 260], { button: true });
      gate(s, "U1", "nand", [440, 120], ["D", "EN"], "SB");
      gate(s, "U2", "nand", [440, 260], ["ND", "EN"], "RB");
      gate(s, "U3", "not", [440, 400], ["D"], "ND");
      gate(s, "U4", "nand", [640, 140], ["SB", "QN"]);
      gate(s, "U5", "nand", [640, 320], ["RB", "Q"]);
      lamp(s, 1, "U4.Y", "Green", { net: "Q" });
      return lamp(s, 2, "U5.Y", "Red", { net: "QN" });
    },
    "Hold S2 and Q follows S1",
  ),
  example(
    "d-flip-flop",
    "D flip-flop",
    "intermediate",
    ["flip-flop", "edge", "clock"],
    "d flip flop edge triggered clock data register memory",
    "Q copies D (switch S1) only at the moment S2 (CLK) is pressed: the rising edge. Change D between presses and Q waits for the next one.",
    (s) => {
      supply(s, [80, 460]);
      input(s, 1, "D", [160, 120]);
      input(s, 2, "CLK", [160, 260], { button: true });
      s.add("U1", "chip", [460, 200], { model: "dff" })
        .bus(["U1.D", "U1.CLK", "U1.~Q"], ["D", "CLK", "QN"])
        .label("U1.Q", "Q", 3);
      lamp(s, 1, "U1.Q", "Green");
      return lampOn(s, 2, "QN", [600, 320]);
    },
    "Set S1, then press S2 to clock it in",
  ),
  example(
    "divide-by-two",
    "Divide by two with a D flip-flop",
    "basic",
    ["divider", "flip-flop", "clock"],
    "divide by two frequency divider d flip flop toggle feedback clock half",
    "Feeding ~Q back to D makes the flip-flop change state on every rising clock edge, so Q runs at half the 2 Hz clock. The logic analyser shows both.",
    (s) => {
      supply(s, [80, 400])
        .add("CLK1", "clock", [300, 220], { params: { freq: 2 } })
        .add("U1", "chip", [460, 200], { model: "dff" })
        .add("LA1", "logicAnalyzer", [760, 400])
        .wire("CLK1.out", "U1.CLK")
        .label([360, 220], "CLK", 1)
        .wire("U1.~Q", [540, 220], [540, 280], [240, 280], [240, 200], "U1.D")
        .bus(["LA1.D0", "LA1.D1"], ["CLK", "Q"]);
      return lamp(s, 1, "U1.Q", "Green", { net: "Q" }).settings({ window: 4 });
    },
  ),
  example(
    "jk-flip-flop",
    "JK flip-flop",
    "intermediate",
    ["flip-flop", "jk", "toggle"],
    "jk flip flop set reset toggle hold clock edge",
    "Set J (S1) and K (S2), then press S3 (CLK): J alone sets Q, K alone resets it, both together toggle it on every press, and neither holds it.",
    (s) => {
      supply(s, [80, 600]);
      input(s, 1, "J", [160, 120]);
      input(s, 2, "K", [160, 260]);
      input(s, 3, "CLK", [160, 400], { button: true });
      s.add("U1", "chip", [460, 220], { model: "jkff" })
        .bus(["U1.J", "U1.K", "U1.CLK", "U1.~Q"], ["J", "K", "CLK", "QN"])
        .label("U1.Q", "Q", 3);
      lamp(s, 1, "U1.Q", "Green");
      return lampOn(s, 2, "QN", [600, 340]);
    },
    "Set S1 and S2, then press S3 to clock",
  ),
  example(
    "ripple-counter",
    "4-bit ripple counter",
    "intermediate",
    ["counter", "ripple", "binary"],
    "ripple counter asynchronous binary count jk flip flop toggle divide",
    "Four JK flip-flops with J and K high toggle on each rising edge; each one is clocked by the ~Q of the one before, so the LEDs count 0 to 15 in binary (Q0 the lowest bit) at 2 counts a second.",
    (s) => {
      supply(s, [80, 460]).add("CLK1", "clock", [240, 260], { params: { freq: 2 } });
      for (let k = 0; k < 4; k++) {
        const u = `U${k + 1}`;
        s.add(u, "chip", [400 + 200 * k, 240], { model: "jkff" })
          .bus([`${u}.J`, `${u}.K`], ["vcc", "vcc"])
          .label(`${u}.Q`, `Q${k}`, 3);
        if (k > 0) s.wire(`U${k}.~Q`, `${u}.CLK`);
      }
      lampColumn(s, ["Q0", "Q1", "Q2", "Q3"], [400, 380], "Green");
      return s.wire("CLK1.out", "U1.CLK");
    },
  ),
  example(
    "shift-register-4-bit",
    "4-bit shift register",
    "intermediate",
    ["shift", "register", "serial"],
    "shift register serial in parallel out sipo d flip flop clock data",
    "Four D flip-flops in a chain. Set DATA with S1, press S2 (CLK), and the bit enters Q0; every further press moves everything one place along.",
    (s) => {
      supply(s, [80, 460]);
      input(s, 1, "DATA", [160, 120]);
      input(s, 2, "CLK", [160, 260], { button: true });
      for (let k = 0; k < 4; k++) {
        const u = `U${k + 1}`;
        s.add(u, "chip", [460 + 200 * k, 200], { model: "dff" })
          .label(`${u}.CLK`, "CLK")
          .label(`${u}.Q`, `Q${k}`, 3);
        if (k > 0) s.wire(`U${k}.Q`, `${u}.D`);
      }
      s.label("U1.D", "DATA");
      lampColumn(s, ["Q0", "Q1", "Q2", "Q3"], [460, 320], "Yellow");
      return s;
    },
    "Set S1, then press S2 to shift the bit in",
  ),
  example(
    "cd4013-divide-by-four",
    "CD4013 divide by four",
    "advanced",
    ["cd4013", "divider", "counter"],
    "cd4013 dual d flip flop divide by four frequency divider two bit counter set reset",
    "Both halves of a CD4013 wired as toggles: the first halves the 4 Hz clock, the second, clocked from the first's ~Q, halves it again. Together Q2 Q1 count 0 to 3; hold S1 (RST) to clear both (S and R act at once, without the clock).",
    (s) => {
      supply(s, [80, 460]);
      input(s, 1, "RST", [160, 120], { button: true });
      s.add("CLK1", "clock", [300, 400], { params: { freq: 4 } })
        .add("U1", "chip", [520, 260], { model: "CD4013" })
        .add("LA1", "logicAnalyzer", [760, 200])
        .label("CLK1.out", "CLK")
        .bus(
          ["U1.1D", "U1.1CLK", "U1.1S", "U1.1R", "U1.2D", "U1.2CLK", "U1.2S", "U1.2R"],
          ["N1", "CLK", "GND", "RST", "N2", "N1", "GND", "RST"],
        )
        .bus(["U1.1Q", "U1.1~Q", "U1.2Q", "U1.2~Q"], ["Q1", "N1", "Q2", "N2"])
        .bus(["LA1.D0", "LA1.D1", "LA1.D2"], ["CLK", "Q1", "Q2"]);
      lampColumn(s, ["Q1", "Q2"], [680, 420], "Green", 1e3);
      return s.settings({ window: 3 });
    },
  ),
  example(
    "toggle-74hc74",
    "Push-button toggle with a 74HC74",
    "intermediate",
    ["74hc74", "toggle", "button"],
    "74hc74 dual d flip flop toggle push button on off clear preset counter",
    "Each press of S1 flips the first flip-flop (its ~Q is fed back to D), and every second press flips the second, so the two LEDs count presses in binary. S2 (CLR) clears both. A real button bounces and would need debouncing; the simulated one does not.",
    (s) => {
      supply(s, [80, 600]);
      input(s, 1, "T", [160, 120], { button: true });
      input(s, 2, "CLR", [160, 400], { button: true, pullUp: true });
      s.add("U1", "chip", [520, 260], { model: "74HC74" })
        .bus(
          ["U1.1~CLR", "U1.1D", "U1.1CLK", "U1.1~PRE", "U1.2~CLR", "U1.2D", "U1.2CLK", "U1.2~PRE"],
          ["CLR", "N1", "T", "vcc", "CLR", "N2", "N1", "vcc"],
        )
        .bus(["U1.1Q", "U1.1~Q", "U1.2Q", "U1.2~Q"], ["Q1", "N1", "Q2", "N2"]);
      lampColumn(s, ["Q1", "Q2"], [680, 420], "Green");
      return s;
    },
    "Press S1 to count, S2 to clear",
  ),
  example(
    "led-chaser-4017",
    "LED chaser with a CD4017",
    "intermediate",
    ["cd4017", "chaser", "counter"],
    "cd4017 decade counter led chaser running light one hot sequencer clock",
    "A 5 Hz clock steps a CD4017, which raises one of its ten outputs at a time, so the light runs along the row and starts over. Only one LED is on at once, so they share one resistor; 1 kΩ keeps the current within what a CD4017 output can source.",
    (s) => {
      supply(s, [80, 460])
        .add("CLK1", "clock", [300, 280], { params: { freq: 5 } })
        .add("U1", "chip", [460, 300], { model: "CD4017" })
        .add("R1", "resistor", [1400, 560], { params: { ohms: 1e3 } })
        .wire("CLK1.out", "U1.CLK")
        .bus(["U1.INH", "U1.RST"], ["GND", "GND"]);
      // One column per output, Q9 nearest, so the leads fan out without crossing; 80 apart, so
      // each LED's id has room beside it.
      for (let k = 0; k < 10; k++)
        s.add(`D${k + 1}`, "led", [600 + 80 * (9 - k), 520], { rot: 1, model: "Red" }).wire(
          `U1.Q${k}`,
          `D${k + 1}.anode`,
        );
      return s
        .wire(...Array.from({ length: 10 }, (_, k) => `D${10 - k}.cathode`), "R1.1")
        .wire("R1.2", [1480, 560])
        .ground([1480, 560]);
    },
  ),
  example(
    "shift-out-74hc595",
    "Shifting bytes into a 74HC595",
    "advanced",
    ["74hc595", "serial", "latch"],
    "74hc595 shift register serial out spi bit bang latch pattern generator led bar",
    "The pattern generator plays the three wires a microcontroller would: a data bit on SER, a pulse on SRCLK to shift it in, and after eight bits a pulse on RCLK to copy them to the outputs at once. The bar only changes on the latch, never while bits are moving.",
    (s) => {
      supply(s, [80, 300])
        .add("PG1", "patternGen", [220, 300], {
          params: { rate: 40 },
          text: shiftOutPattern(SHIFT_OUT_BYTES),
        })
        .add("U1", "chip", [520, 300], { model: "74HC595" })
        .add("BAR1", "ledBar", [900, 320], { model: "Green" })
        .add("LA1", "logicAnalyzer", [520, 560])
        .bus(["PG1.D0", "PG1.D1", "PG1.D2"], ["SER", "SCK", "RCK"])
        .bus(["U1.SER", "U1.SRCLK", "U1.~SRCLR", "U1.RCLK", "U1.~OE"], ["SER", "SCK", "vcc", "RCK", "GND"])
        .bus(["LA1.D0", "LA1.D1", "LA1.D2"], ["SER", "SCK", "RCK"]);
      const rows = Array.from({ length: 8 }, (_, k) => k + 1);
      return resistorRows(
        s,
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
    build: () => {
      const s = new Sketch("decade-counter-7seg.mcusim")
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
        .wire("U1.ENP", [220, 280], [220, 320], "U1.~LOAD")
        .wire("U1.ENT", [220, 300])
        .label([220, 320], "vcc", 1);
      ["Q0", "Q1", "Q2", "Q3"].forEach((q, k) => s.wire(`U1.${q}`, `U2.${"ABCD"[k]}`));
      for (const seg of "abcdefg") s.wire(`U2.${seg}`, `DS1.${seg}`);
      return s
        .wire("U2.~LT", [440, 280], [440, 380])
        .wire("U2.~BI", [440, 300])
        .label([440, 380], "vcc", 1)
        .ground("U2.LE")
        .wire("DS1.common", "R1.1")
        .ground("R1.2")
        .wire([400, 260], [400, 480], "U3.A")
        .wire([380, 220], [380, 520], "U3.B")
        .wire("U3.Y", [520, 500], [520, 540], [200, 540], [200, 160], "U1.~CLR")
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
    build: () => {
      const s = new Sketch("johnson-shift-register.mcusim")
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
        .wire("U2.Y", [180, 380], [180, 200], "U1.SER");
      // One column per output, QH nearest, so the leads fan out without crossing.
      ["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH"].forEach((q, k) => {
        const x = 440 + 80 * (7 - k);
        s.add(`R${k + 1}`, "resistor", [x, 440], { rot: 1, params: { ohms: 470 } })
          .add(`D${k + 1}`, "led", [x, 560], { rot: 1, model: "Green" })
          .wire(`U1.${q}`, [x, s.pin(`U1.${q}`)[1]], `R${k + 1}.1`)
          .wire(`R${k + 1}.2`, `D${k + 1}.anode`)
          .ground(`D${k + 1}.cathode`);
      });
      return s.done();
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
    build: () => {
      const s = new Sketch("logic-analyser-counter.mcusim")
        .add("V1", "dcVoltage", [80, 320], { params: { volts: 5 } })
        .add("CLK1", "clock", [140, 180], { params: { freq: 1e3 } })
        .add("U1", "chip", [300, 240], { model: "74HC161" })
        .add("LA1", "logicAnalyzer", [520, 240])
        .add("FC1", "freqCounter", [560, 420])
        .label("V1.1", "vcc")
        .ground("V1.2")
        .wire("CLK1.out", "U1.CLK")
        .label([200, 180], "clk", 1)
        .wire("U1.~CLR", [220, 160], [220, 320], "U1.~LOAD")
        .wire("U1.ENP", [220, 280])
        .wire("U1.ENT", [220, 300])
        .label([220, 160], "vcc", 3)
        .label("LA1.D0", "clk");
      ["Q0", "Q1", "Q2", "Q3"].forEach((q, k) =>
        s.label(`U1.${q}`, q.toLowerCase()).label(`LA1.D${k + 1}`, q.toLowerCase()),
      );
      return s.label("FC1.in", "q3").settings({ speed: 0.01 }).done();
    },
  },
];
