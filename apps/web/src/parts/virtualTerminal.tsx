/**
 * The virtual terminal: a box whose two pins put a port of the Serial tab on the circuit
 * (`components/useSerial.ts`). The pins are named as the chip's they go to: TX to a chip's TX,
 * which the tab shows, and RX to its RX, which gets what is typed. The simulation knows nothing of the part itself; its transmitter joins the
 * netlist with those of the other ports.
 */
import type { Pt } from "@/editor/geometry";
import { BAUDS, DEFAULT_BAUD } from "@/lib/uart";
import { Frame, PinRow, Text, TEXT, Window, type Box } from "./outline";
import type { PartDef } from "./registry";

/** Pin indices. */
export const TERMINAL_TX = 0;
export const TERMINAL_RX = 1;
const PIN_NAMES = ["TX", "RX"];
const PINS: Pt[] = [
  [0, 0],
  [0, 40],
];
export const TERMINAL_BODY: Box = [20, -20, 140, 60];

export const virtualTerminal: PartDef = {
  kind: "virtualTerminal",
  label: "Virtual terminal",
  prefix: "VT",
  openPins: true,
  offCircuit: true,
  pins: PINS,
  pinNames: PIN_NAMES,
  params: [
    {
      key: "baud",
      name: "Baud rate",
      unit: "",
      default: DEFAULT_BAUD,
      choices: BAUDS.map((value) => ({ value, label: String(value) })),
    },
  ],
  summary: (part) => `${part.params.baud} baud`,
  toElements: () => [],
};

export function VirtualTerminalArt() {
  const [x0, y0, x1, y1] = TERMINAL_BODY;
  const screen: Box = [x0 + 32, y0 + 10, x1 - 10, y1 - 10];
  return (
    <>
      <Frame box={TERMINAL_BODY} r={6} />
      <PinRow pins={PINS} names={PIN_NAMES} side="left" />
      <Window box={screen}>
        <Text x={screen[0] + 8} y={screen[1] + 14} anchor="start" size={TEXT.value} tone="muted">
          {">_"}
        </Text>
      </Window>
    </>
  );
}
