/**
 * Virtual terminal: a serial (UART) terminal wired to any pins. It decodes
 * the RX line from the simulated voltages (in the panel) and sends typed
 * bytes on TX through the engine's serial transmitter, so it works with
 * software UARTs as well as an MCU's USART. RTS is held asserted; CTS, when
 * wired, holds back typed bytes while it is deasserted.
 */
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import { PARITIES, type UartLine } from "@/lib/uart";
import type { PartDef } from "./registry";
import { elementPins } from "./currents";

export const TERMINAL_PINS = ["RX", "TX", "RTS", "CTS"] as const;
export const BAUDS = [
  300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 250000, 500000, 1000000,
];

/** TX and RTS output resistance (Ω), as a logic output; RX and CTS input resistance. */
const R_OUT = 100;
const R_IN = 10e6;

/** Line settings of a terminal part. */
export function terminalLine(p: Part): UartLine & { high: number } {
  const v = (k: string, d: number) => p.params[k] ?? d;
  return {
    baud: v("baud", 9600),
    bits: v("bits", 8),
    parity: PARITIES[v("parity", 0)] ?? "none",
    stop: v("stop", 1),
    invert: v("invert", 0) === 1,
    high: v("high", 5),
  };
}

/** Engine element that sends the terminal's bytes (input 0 takes one byte). */
export const terminalTx = (id: string) => `${id}:TX`;

export const terminal: PartDef = {
  kind: "terminal",
  label: "Virtual terminal",
  prefix: "TERM",
  pins: TERMINAL_PINS.map((_, k) => [-60, -30 + 20 * k]),
  pinNames: [...TERMINAL_PINS],
  openPins: true,
  // Its lines are referenced to circuit ground, as a USB-serial adapter's GND.
  grounded: true,
  params: [
    {
      key: "baud",
      name: "Baud rate",
      unit: "",
      default: 9600,
      choices: BAUDS.map((b) => ({ value: b, label: `${b}` })),
    },
    {
      key: "bits",
      name: "Data bits",
      unit: "",
      default: 8,
      choices: [5, 6, 7, 8, 9].map((b) => ({ value: b, label: `${b}` })),
    },
    {
      key: "parity",
      name: "Parity",
      unit: "",
      default: 0,
      choices: PARITIES.map((x, k) => ({ value: k, label: x[0].toUpperCase() + x.slice(1) })),
    },
    {
      key: "stop",
      name: "Stop bits",
      unit: "",
      default: 1,
      choices: [1, 2].map((b) => ({ value: b, label: `${b}` })),
    },
    {
      key: "invert",
      name: "Polarity",
      unit: "",
      default: 0,
      choices: [
        { value: 0, label: "Normal (idle high)" },
        { value: 1, label: "Inverted (idle low)" },
      ],
    },
    { key: "high", name: "Logic high", unit: "V", default: 5, positive: true },
  ],
  summary: (p) => {
    const l = terminalLine(p);
    return `${l.baud} ${l.bits}${l.parity[0].toUpperCase()}${l.stop}`;
  },
  toElements: (p, [rx, tx, rts, cts], { open }) => {
    const l = terminalLine(p);
    const out: ElementSpec[] = [];
    const n = (s: string) => `${p.id}_${s}`;
    if (!open.includes(0)) out.push({ kind: "resistor", id: `${p.id}:RRX`, a: rx, b: "0", ohms: R_IN });
    if (!open.includes(1)) {
      out.push(
        {
          kind: "serialTx",
          id: terminalTx(p.id),
          pos: n("tx"),
          neg: "0",
          baud: l.baud,
          bits: l.bits,
          parity: l.parity,
          stop: l.stop,
          invert: l.invert,
          high: l.high,
        },
        { kind: "resistor", id: `${p.id}:RTX`, a: n("tx"), b: tx, ohms: R_OUT },
      );
    }
    // RTS asserted: low on a normal line.
    if (!open.includes(2)) {
      out.push(
        { kind: "voltageSource", id: `${p.id}:RTS`, pos: n("rts"), neg: "0", volts: l.invert ? l.high : 0 },
        { kind: "resistor", id: `${p.id}:RRTS`, a: n("rts"), b: rts, ohms: R_OUT },
      );
    }
    if (!open.includes(3)) out.push({ kind: "resistor", id: `${p.id}:RCTS`, a: cts, b: "0", ohms: R_IN });
    return out;
  },
  // RX 0, TX 1, RTS 2, CTS 3. Every line returns through circuit ground (the
  // adapter's GND, which has no pin), so these do not sum to zero.
  pinCurrents: elementPins(4, [
    ["RRX", 0, -1],
    ["RTX", -1, 1],
    ["RRTS", -1, 2],
    ["RCTS", 3, -1],
  ]),
};
