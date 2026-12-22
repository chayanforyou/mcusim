/**
 * Half-bridge gate drivers with bootstrap high side, built from behavioural
 * sources (outputs switch between their rails through the output resistance).
 *
 * - IR2104: IN (HO follows it, LO the opposite) and SD (low = both off),
 *   inputs referred to COM, threshold 1.9 V (VIL 0.8 / VIH 3 V). Dead time
 *   520 ns: IN goes through an RC (τ = 473 ns) and the turning-off output
 *   switches at 25 %, the turning-on one at 75 % of it. Source 130 mA / sink
 *   270 mA at 15 V, taken as 110 Ω / 55 Ω. UVLO: VCC < 8.9 V or VBS < 8 V
 *   turns the outputs off.
 * - IR2110: independent HIN / LIN, SD high = both off, inputs referred to VSS
 *   at half of VDD − VSS; 2 A outputs (7.5 Ω); same UVLO; no dead time.
 *
 * Verified by tests: switching, dead time, shutdown and a bootstrapped high
 * side. Assumed: propagation delays (about 100 ns) and the level shifter's
 * dV/dt limits are not modelled; quiescent currents as resistors. Each
 * output sources from its high rail (VB, VCC) and sinks to its low one
 * (VS, COM), so pin currents add up as in the chip.
 */
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import { elementPins } from "./currents";
import { PIN, PinLead, PinName } from "./outline";
import type { PartDef } from "./registry";
import { SymbolText } from "./upright";

/** A smooth step from 0 to 1 as `x` crosses 0, over about ±2·`w` (Newton needs a slope). */
const step = (x: string, w: number) => `(0.5 + 0.5 * tanh((${x}) / ${w}))`;

/**
 * An output stage: `out` driven to `hi` while `on` (an expression, 0–1), else
 * to `lo`, through `r`. The source sits on internal node `id`, referred to
 * `lo`; a current source from `hi` to `lo` carries the sourced part of the
 * output current, so it comes in through `hi` (sunk current leaves through
 * `lo`), as in the chip's push-pull stage.
 */
export function pushPull(
  id: string,
  out: string,
  hi: string,
  lo: string,
  on: string,
  r: number,
): ElementSpec[] {
  return [
    { kind: "behavioralVoltage", id: `${id}:E`, pos: id, neg: lo, expr: `V(${hi}, ${lo}) * (${on})` },
    { kind: "resistor", id: `${id}:R`, a: id, b: out, ohms: r },
    { kind: "behavioralCurrent", id: `${id}:S`, pos: hi, neg: lo, expr: `max(V(${id}, ${out}) / ${r}, 0)` },
  ];
}

/** `elementPins` links of a `pushPull` stage named `name` with its pins `out`, `hi`, `lo`. */
export const pushPullPins = (name: string, out: number, hi: number, lo: number): [string, ...number[]][] => [
  [`${name}:E`, -1, lo],
  [`${name}:R`, -1, out],
  [`${name}:S`, hi, lo],
];

const uvlo = (vcc: string, com: string, vb: string, vs: string) => {
  const low = step(`V(${vcc}, ${com}) - 8.9`, 0.1);
  return { low, high: `${low} * ${step(`V(${vb}, ${vs}) - 8`, 0.1)}` };
};

/** IR2104 (DIP-8; IR PD60046-O): VCC, IN, SD, COM, LO, VS, HO, VB. */
export const ir2104: PartDef = {
  kind: "ir2104",
  label: "IR2104 half-bridge driver",
  prefix: "U",
  pins: [
    [-60, -40],
    [-60, -20],
    [-60, 0],
    [-60, 40],
    [60, 40],
    [60, 0],
    [60, -20],
    [60, -40],
  ],
  pinNames: ["VCC", "IN", "SD", "COM", "LO", "VS", "HO", "VB"],
  params: [],
  summary: () => "IR2104",
  toElements: (part, [vcc, inp, sd, com, lo, vs, ho, vb]): ElementSpec[] => {
    const id = (s: string) => `${part.id}:${s}`;
    const d = `V(${id("d")}, ${com})`;
    const enabled = step(`V(${sd}, ${com}) - 1.9`, 0.2);
    const u = uvlo(vcc, com, vb, vs);
    return [
      // Input through the dead-time RC (0 to 1 V).
      {
        kind: "behavioralVoltage",
        id: id("Ein"),
        pos: id("i"),
        neg: com,
        expr: step(`V(${inp}, ${com}) - 1.9`, 0.2),
      },
      { kind: "resistor", id: id("Rd"), a: id("i"), b: id("d"), ohms: 473 },
      { kind: "capacitor", id: id("Cd"), a: id("d"), b: com, farads: 1e-9 },
      ...pushPull(id("ho"), ho, vb, vs, `${step(`${d} - 0.75`, 0.02)} * ${enabled} * ${u.high}`, 110),
      ...pushPull(id("lo"), lo, vcc, com, `${step(`0.25 - ${d}`, 0.02)} * ${enabled} * ${u.low}`, 55),
      { kind: "resistor", id: id("Rq"), a: vcc, b: com, ohms: 15 / 1.6e-3 },
      { kind: "resistor", id: id("Rqbs"), a: vb, b: vs, ohms: 15 / 50e-6 },
    ];
  },
  // VCC 0, IN 1, SD 2, COM 3, LO 4, VS 5, HO 6, VB 7; IN and SD only sense.
  pinCurrents: elementPins(8, [
    ["Ein", -1, 3],
    ["Cd", -1, 3],
    ...pushPullPins("ho", 6, 7, 5),
    ...pushPullPins("lo", 4, 0, 3),
    ["Rq", 0, 3],
    ["Rqbs", 7, 5],
  ]),
};

/** IR2110 (DIP-14, without the NC pins 4, 8, 14; IR PD60147 Rev.T): LO, COM, VCC, VS, VB, HO, VDD, HIN, SD, LIN, VSS. */
export const ir2110: PartDef = {
  kind: "ir2110",
  label: "IR2110 high/low-side driver",
  prefix: "U",
  pins: [
    [60, 60],
    [60, 80],
    [-60, -60],
    [60, 0],
    [60, -40],
    [60, -20],
    [-60, -40],
    [-60, 0],
    [-60, 20],
    [-60, 40],
    [-60, 80],
  ],
  pinNames: ["LO", "COM", "VCC", "VS", "VB", "HO", "VDD", "HIN", "SD", "LIN", "VSS"],
  params: [],
  summary: () => "IR2110",
  toElements: (part, [lo, com, vcc, vs, vb, ho, vdd, hin, sd, lin, vss]): ElementSpec[] => {
    const th = (pin: string) => step(`V(${pin}, ${vss}) - 0.5 * V(${vdd}, ${vss})`, 0.2);
    const run = `(1 - ${th(sd)})`;
    const u = uvlo(vcc, com, vb, vs);
    return [
      ...pushPull(`${part.id}:ho`, ho, vb, vs, `${th(hin)} * ${run} * ${u.high}`, 7.5),
      ...pushPull(`${part.id}:lo`, lo, vcc, com, `${th(lin)} * ${run} * ${u.low}`, 7.5),
      { kind: "resistor", id: `${part.id}:Rq`, a: vcc, b: com, ohms: 15 / 125e-6 },
      { kind: "resistor", id: `${part.id}:Rqdd`, a: vdd, b: vss, ohms: 15 / 15e-6 },
      { kind: "resistor", id: `${part.id}:Rqbs`, a: vb, b: vs, ohms: 15 / 125e-6 },
    ];
  },
  // LO 0, COM 1, VCC 2, VS 3, VB 4, HO 5, VDD 6, HIN 7, SD 8, LIN 9, VSS 10; inputs only sense.
  pinCurrents: elementPins(11, [
    ...pushPullPins("ho", 5, 4, 3),
    ...pushPullPins("lo", 0, 2, 1),
    ["Rq", 2, 1],
    ["Rqdd", 6, 10],
    ["Rqbs", 4, 3],
  ]),
};

/** Box edge: one shared lead inside the pins at x ±60. */
const EDGE = 60 - PIN.lead;

/** A box with the pin names inside, for both drivers. */
export function GateDriverSymbol({ part, kind }: { part?: Part; kind: string }) {
  const def = kind === "ir2104" ? ir2104 : ir2110;
  const names = def.pinNames as string[];
  const pins = def.pins as [number, number][];
  const [top, bottom] = [Math.min(...pins.map((q) => q[1])) - 20, Math.max(...pins.map((q) => q[1])) + 20];
  return (
    <>
      <rect x={-EDGE} y={top} width={2 * EDGE} height={bottom - top} className="fill-panel" />
      {pins.map(([x, y], k) => (
        <g key={k}>
          <PinLead at={[x, y]} to={[0, y]} />
          <PinName x={Math.sign(x) * (EDGE - PIN.gap)} y={y} anchor={x < 0 ? "start" : "end"}>
            {names[k]}
          </PinName>
        </g>
      ))}
      <SymbolText
        x={0}
        y={bottom - 6}
        textAnchor="middle"
        fontSize={7}
        stroke="none"
        className="fill-current select-none"
      >
        {part ? def.summary!(part) : kind.toUpperCase()}
      </SymbolText>
    </>
  );
}
