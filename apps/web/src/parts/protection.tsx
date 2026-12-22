/**
 * Fuse: conducts with its cold resistance until the current through it
 * reaches the rated current, then opens and stays open until the run restarts.
 *
 * Built from engine primitives, no fuse device in the engine: a 0 V source
 * senses the current; a current-controlled source copies it into the coil of
 * a relay whose drop-out current is 0, so once the coil current reaches the
 * pull-in current the relay latches; its normally-closed contact carries the
 * fuse current. The coil loop sits on pin b and the latch-indicator loop on
 * the contact's common, so neither puts current into the circuit outside.
 *
 * - Pull-in is checked at every accepted time point (and while finding the
 *   operating point), so a fuse blows as soon as the current reaches its
 *   rating: a fast fuse with no I²t, no melting time and no arc.
 * - Shown blown: the indicator loop (1 V across 1 kΩ through the relay's
 *   normally-open contact) carries 1 mA once the relay has latched.
 *
 * Verified by tests: no effect below the rating, open above it and still open
 * after the overload goes away, blows during the operating point. Assumed:
 * the instant blow (real fuses take from milliseconds to minutes).
 */
import { formatSI } from "@/lib/units";
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { PartDef } from "./registry";

/** Coil and shunt of the sensing loop: the coil carries RSH / (RSH + RCOIL) of the fuse current. */
const RCOIL = 1;
const RSH = 9;
const SHARE = RSH / (RSH + RCOIL);
/** Indicator loop current once blown (A). */
const FLAG = 1e-3;

export const fuse: PartDef = {
  kind: "fuse",
  label: "Fuse",
  prefix: "F",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  params: [
    { key: "amps", name: "Rated current", unit: "A", default: 1, positive: true },
    { key: "ohms", name: "Cold resistance", unit: "Ω", default: 0.05, positive: true },
  ],
  summary: (part) => formatSI(part.params.amps, "A"),
  toElements: (part: Part, [a, b]): ElementSpec[] => {
    const [s, m, x, h] = ["s", "m", "x", "h"].map((n) => `${part.id}:${n}`);
    return [
      { kind: "voltageSource", id: `${part.id}:I`, pos: a, neg: s, volts: 0 },
      { kind: "cccs", id: `${part.id}:F`, pos: b, neg: m, control: `${part.id}:I`, gain: 1 },
      { kind: "resistor", id: `${part.id}:Rsh`, a: m, b, ohms: RSH },
      {
        kind: "relay",
        id: part.id,
        coil1: m,
        coil2: b,
        com: s,
        nc: b,
        no: h,
        model: {
          RCOIL,
          LCOIL: 1e-6,
          ION: SHARE * part.params.amps,
          IOFF: 0,
          RON: part.params.ohms,
          ROFF: 1e9,
        },
      },
      { kind: "voltageSource", id: `${part.id}:Vh`, pos: x, neg: s, volts: FLAG * 1e3 },
      { kind: "resistor", id: `${part.id}:Rh`, a: x, b: h, ohms: 1e3 },
    ];
  },
  currentElement: "I",
  // Pin currents from the sensing source; a third value, 1 once blown, is for the symbol.
  pinCurrents: (part, dev) => {
    const sense = dev[`${part.id}:I`];
    const relay = dev[part.id];
    if (!sense || !relay) return undefined;
    return [sense[0], -sense[0], Math.abs(relay[4] ?? 0) > FLAG / 2 ? 1 : 0];
  },
};

/** Fuse symbol: a box with the wire running through; broken in the middle once blown. */
export function FuseSymbol({ blown }: { blown: boolean }) {
  return (
    <>
      <path d="M-40 0H-20M20 0H40" />
      <rect x={-20} y={-8} width={40} height={16} rx={2} className="fill-panel" />
      <path d={blown ? "M-20 0H-6L-2 -5M20 0H6L2 5" : "M-20 0H20"} />
    </>
  );
}
