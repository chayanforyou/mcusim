/**
 * Tri-state buffer: Y follows A while enabled, else floats (high impedance).
 * Built from engine logic parts: a buffer from A to an internal node and an
 * analog switch (1 Ω on) from there to Y, closed by EN (active high) or by
 * ~OE low (active low, as each gate of a 74HC125). Disabled, Y is the open
 * switch (1 GΩ), so a pull resistor or another driver sets its level.
 * Timing and levels are the 74HC family's (VCC parameter).
 */
import { formatSI } from "@/lib/units";
import type { ElementSpec } from "@/engine/protocol";
import type { PartDef } from "./registry";

export const TRISTATE_TYPES = [
  { name: "high", title: "Enable active high (EN)" },
  { name: "low", title: "Enable active low (~OE, 74HC125)" },
];
const activeLow = (model?: string) => model === "low";

export const tristate: PartDef = {
  kind: "tristate",
  label: "Tri-state buffer",
  prefix: "U",
  openPins: true,
  pins: [
    [-40, 0],
    [0, -40],
    [40, 0],
  ],
  pinNames: (part) => ["A", activeLow(part.model) ? "~OE" : "EN", "Y"],
  types: TRISTATE_TYPES,
  params: [{ key: "vcc", name: "Supply (VCC)", unit: "V", default: 5, positive: true }],
  summary: (part) => (activeLow(part.model) ? "~OE" : `${formatSI(part.params.vcc, "V")}`),
  toElements: (part, [a, en, y], { open }) => {
    if (open.includes(0) || open.includes(2)) return [];
    const model = { VCC: part.params.vcc };
    const [mid, ctrl] = [`${part.id}_y`, `${part.id}_en`];
    // An unconnected enable reads low: enabled for ~OE, disabled for EN.
    const enable = open.includes(1) ? "0" : en;
    const out: ElementSpec[] = [
      { kind: "logic", id: `${part.id}:BUF`, chip: "buf", pins: [a, mid], model },
      {
        kind: "logic",
        id: `${part.id}:SW`,
        chip: "aswitch",
        pins: [mid, y, activeLow(part.model) ? ctrl : enable],
        model: { ...model, RON: 1 },
      },
    ];
    if (activeLow(part.model))
      out.push({ kind: "logic", id: `${part.id}:INV`, chip: "not", pins: [enable, ctrl], model });
    return out;
  },
  // A and the enable draw only input leakage; Y carries the switch's current.
  pinCurrents: (part, dev) => {
    const at = (bridge: string) => dev[`${part.id}:${bridge}`]?.[0] ?? 0;
    return [at("BUF:A"), at(activeLow(part.model) ? "INV:A" : "SW:CTRL"), -at("SW:SW0")];
  },
};

/** Buffer triangle with the enable lead from above (a bubble for active low). */
export function TristateSymbol({ low }: { low: boolean }) {
  return (
    <>
      <path d="M-40 0H-20M20 0H40" />
      <path d={`M0 -40V${low ? -18 : -10}`} />
      {low && <circle cx={0} cy={-14} r={4} className="fill-panel" />}
      <path d="M-20 -20V20L20 0Z" className="fill-panel" />
    </>
  );
}
