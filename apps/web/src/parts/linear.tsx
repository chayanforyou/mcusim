/**
 * Instrumentation amplifier, sample-and-hold and VCO.
 *
 * - In-amp: the classic three-op-amp circuit, as inside INA128 / AD620 /
 *   INA333: two input op-amps with internal feedback resistors RF (gain
 *   1 + 2·RF/RG, RG between the RG pins; open: gain 1) and a unity-gain
 *   difference stage referred to REF.
 * - Sample-and-hold (LF398): while LOGIC − LOGIC REF > 1.4 V the hold
 *   capacitor on CH follows IN through the acquisition resistance (580 Ω:
 *   4 µs to 0.1 % with 1 nF, as the datasheet's typical); otherwise it holds.
 *   A unity-gain op-amp buffers CH to OUT. The input draws no current.
 * - VCO: engine chip `vco` (square, 4046-style linear tuning).
 * - TL431 shunt reference: sinks cathode current Imax·(1 + tanh(x / w)) / 2
 *   with x = V(REF) − V(A) − 2.495 V (Imax 100 mA, w 0.5 mV, so about 100 A/V
 *   near the set point) once the cathode is a volt above the anode, plus the
 *   anode-to-cathode diode. With REF on the cathode it holds 2.49 V from
 *   1 mA to 50 mA; with a divider, 2.495 V · (1 + R1 / R2). REF draws no current.
 *
 * Assumed: op-amp macro-model figures from the datasheets (GBW, slew, swing);
 * no hold step, feedthrough or droop on the S/H.
 */
import { PIN } from "./outline";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { PartDef } from "./registry";
import { elementPins } from "./currents";
import { SymbolText, Upright } from "./upright";

export const IN_AMPS = [
  {
    name: "INA128",
    title: "INA128 (G = 1 + 50 kΩ / RG)",
    rf: 25e3,
    rd: 40e3,
    op: { GBW: 1.3e6, SR: 4e6, VDROP: 1.4, IQ: 0.25e-3 },
  },
  {
    name: "AD620",
    title: "AD620 (G = 1 + 49.4 kΩ / RG)",
    rf: 24.7e3,
    rd: 10e3,
    op: { GBW: 1e6, SR: 1.2e6, VDROP: 1.2, IQ: 0.3e-3 },
  },
  {
    name: "INA333",
    title: "INA333 (G = 1 + 100 kΩ / RG, rail to rail)",
    rf: 50e3,
    rd: 50e3,
    op: { GBW: 150e3, SR: 0.16e6, VDROP: 0.05, IQ: 25e-6 },
  },
];
const inAmpType = (part: Part) => IN_AMPS.find((t) => t.name === part.model) ?? IN_AMPS[0];

/** Pins: −IN, +IN, RG, RG, OUT, REF, +VS, −VS. */
export const inAmp: PartDef = {
  kind: "inAmp",
  label: "Instrumentation amplifier",
  prefix: "U",
  pins: [
    [-60, -20],
    [-60, 20],
    [-60, -40],
    [-60, 40],
    [60, 0],
    [20, 40],
    [0, -60],
    [0, 60],
  ],
  pinNames: ["−IN", "+IN", "RG", "RG ", "OUT", "REF", "+VS", "−VS"],
  types: IN_AMPS.map(({ name, title }) => ({ name, title })),
  params: [],
  summary: (part) => inAmpType(part).name,
  toElements: (part, [inn, inp, rg1, rg2, out, ref, vcc, vee]): ElementSpec[] => {
    const t = inAmpType(part);
    const n = (s: string) => `${part.id}:${s}`;
    const op = (id: string, ip: string, im: string, o: string): ElementSpec => ({
      kind: "opAmp",
      id: n(id),
      inp: ip,
      inn: im,
      out: o,
      vcc,
      vee,
      model: t.op,
    });
    const r = (id: string, a: string, b: string, ohms: number): ElementSpec => ({
      kind: "resistor",
      id: n(id),
      a,
      b,
      ohms,
    });
    return [
      op("A1", inp, rg1, n("o1")),
      op("A2", inn, rg2, n("o2")),
      r("RF1", n("o1"), rg1, t.rf),
      r("RF2", n("o2"), rg2, t.rf),
      op("A3", n("p"), n("m"), out),
      r("R3", n("o2"), n("m"), t.rd),
      r("R4", n("m"), out, t.rd),
      r("R5", n("o1"), n("p"), t.rd),
      r("R6", n("p"), ref, t.rd),
    ];
  },
  // −IN 0, +IN 1, RG 2, RG 3, OUT 4, REF 5, +VS 6, −VS 7; op-amp terminals: in+, in−, out, v+, v−.
  pinCurrents: elementPins(8, [
    ["A1", 1, 2, -1, 6, 7],
    ["A2", 0, 3, -1, 6, 7],
    ["A3", -1, -1, 4, 6, 7],
    ["RF1", -1, 2],
    ["RF2", -1, 3],
    ["R4", -1, 4],
    ["R6", -1, 5],
  ]),
};

/** LF398 pins, in the part's own order (not the DIP-8 order): IN, OUT, CH, LOGIC, LOGIC REF, V+, V−. */
export const sampleHold: PartDef = {
  kind: "sampleHold",
  label: "Sample and hold (LF398)",
  prefix: "U",
  pins: [
    [-60, -20],
    [60, 0],
    [20, 40],
    [-60, 20],
    [-20, 40],
    [0, -40],
    [0, 60],
  ] as Pt[],
  pinNames: ["IN", "OUT", "CH", "LOGIC", "LOGIC REF", "V+", "V−"],
  params: [],
  summary: () => "LF398",
  toElements: (part, [inp, out, ch, logic, lref, vcc, vee]): ElementSpec[] => {
    // Hold-capacitor charging current: sourced from V+, sunk into V−.
    const i = `(V(${inp}) - V(${ch})) / 580 * (V(${logic}, ${lref}) > 1.4)`;
    return [
      { kind: "behavioralCurrent", id: `${part.id}:S+`, pos: vcc, neg: ch, expr: `max(${i}, 0)` },
      { kind: "behavioralCurrent", id: `${part.id}:S-`, pos: ch, neg: vee, expr: `max(-(${i}), 0)` },
      {
        kind: "opAmp",
        id: `${part.id}:B`,
        inp: ch,
        inn: out,
        out,
        vcc,
        vee,
        // IQ: LF398 supply current 4.5 mA typ (TI SNOSBI3C).
        model: { GBW: 1e6, SR: 5e6, VDROP: 2, IQ: 4.5e-3 },
      },
    ];
  },
  // IN 0, OUT 1, CH 2, LOGIC 3, LOGIC REF 4, V+ 5, V− 6; IN and the logic inputs only sense.
  // The buffer's in− and out share the OUT net, and a terminal's current is
  // its net's whole row, so only `out` is mapped (else counted twice).
  pinCurrents: elementPins(7, [
    ["S+", 5, 2],
    ["S-", 2, 6],
    ["B", 2, -1, 1, 5, 6],
  ]),
};

/** VCO: VIN, INH, OUT; FMIN at VIN = 0, FMAX at VIN = VCC. */
export const vco: PartDef = {
  kind: "vco",
  label: "VCO (square)",
  prefix: "U",
  openPins: true,
  pins: [
    [-40, -20],
    [-40, 20],
    [40, 0],
  ],
  pinNames: ["VIN", "INH", "OUT"],
  params: [
    { key: "fmin", name: "Frequency at VIN = 0", unit: "Hz", default: 100, nonNegative: true },
    { key: "fmax", name: "Frequency at VIN = VCC", unit: "Hz", default: 10e3, positive: true },
    { key: "vcc", name: "Supply (output high, VIN full scale)", unit: "V", default: 5, positive: true },
  ],
  summary: (part) => `${part.params.fmin}–${part.params.fmax} Hz`,
  toElements: (part, [vin, inh, out], { open }) => [
    {
      kind: "logic",
      id: part.id,
      chip: "vco",
      pins: [open.includes(0) ? "0" : vin, open.includes(1) ? "0" : inh, out],
      model: { FMIN: part.params.fmin, FMAX: part.params.fmax, VCC: part.params.vcc },
    },
  ],
};

/** TL431: reference voltage, largest sink current, softness of the error amplifier. */
export const TL431 = { vref: 2.495, imax: 0.1, w: 0.5e-3 };

export const tl431: PartDef = {
  kind: "tl431",
  label: "TL431 shunt reference",
  prefix: "U",
  pins: [
    [0, -40],
    [0, 40],
    [-40, 0],
  ],
  pinNames: ["cathode", "anode", "ref"],
  params: [],
  summary: () => "TL431",
  toElements: (part, [k, a, ref]): ElementSpec[] => {
    const { vref, imax, w } = TL431;
    return [
      {
        kind: "behavioralCurrent",
        id: part.id,
        pos: k,
        neg: a,
        expr: `${imax / 2} * (1 + tanh((V(${ref}, ${a}) - ${vref}) / ${w})) * (1 + tanh((V(${k}, ${a}) - 1) / 0.1)) / 2`,
      },
      { kind: "diode", id: `${part.id}:D`, anode: a, cathode: k, model: { IS: 1e-14, N: 1 } },
    ];
  },
  pinCurrents: (part, dev) => {
    const [i, d] = [dev[part.id]?.[0], dev[`${part.id}:D`]?.[0]];
    if (i === undefined || d === undefined) return undefined;
    return [i - d, d - i, 0];
  },
};

/** Schematic symbols. */
export function LinearSymbol({ kind }: { kind: string }) {
  switch (kind) {
    case "inAmp":
      return (
        <>
          <path d="M-40 -50V50L50 0Z" className="fill-panel" />
          <path d="M-60 -20H-40M-60 20H-40M-60 -40H-40M-60 40H-40M50 0H60M0 -60V-28M0 60V28M20 40V17" />
          <SymbolText x={-34} y={-17} fontSize={10} stroke="none" className="fill-current select-none">
            −
          </SymbolText>
          <SymbolText x={-34} y={24} fontSize={10} stroke="none" className="fill-current select-none">
            +
          </SymbolText>
          <SymbolText
            x={-34}
            y={-37}
            fontSize={PIN.name}
            stroke="none"
            className="fill-[var(--part)] font-mono select-none"
          >
            RG
          </SymbolText>
          <SymbolText
            x={-34}
            y={43}
            fontSize={PIN.name}
            stroke="none"
            className="fill-[var(--part)] font-mono select-none"
          >
            RG
          </SymbolText>
          <SymbolText
            x={23}
            y={36}
            fontSize={PIN.name}
            stroke="none"
            className="fill-[var(--part)] font-mono select-none"
          >
            REF
          </SymbolText>
        </>
      );
    case "sampleHold":
      return (
        <>
          <rect x={-40} y={-30} width={80} height={60} className="fill-panel" />
          <path d="M-60 -20H-40M-60 20H-40M40 0H60M20 30V40M-20 30V40M0 -40V-30M0 30V60" />
          <path d="M-30 -20H-14L-2 -28M2 -20H12M12 -26V-14M16 -26V-14" strokeWidth={1} />
          <SymbolText x={-36} y={23} fontSize={7} stroke="none" className="fill-current select-none">
            S/H
          </SymbolText>
        </>
      );
    case "tl431":
      // A zener-style diode, cathode up, with the reference lead from the left.
      return (
        <>
          <path d="M0 -40V-10M0 10V40M-40 0H-8" />
          <path d="M-12 10H12L0 -10Z" className="fill-panel" />
          <path d="M-12 -10H12M12 -10L16 -14" />
        </>
      );
    case "vco":
      return (
        <>
          <rect x={-30} y={-30} width={60} height={60} className="fill-panel" />
          <path d="M-40 -20H-30M-40 20H-30M30 0H40" />
          <Upright box={[-14, -6, 10, 6]}>
            <path d="M-14 6V-6H-6V6H2V-6H10V6" strokeWidth={1} />
          </Upright>
          <SymbolText
            x={0}
            y={22}
            textAnchor="middle"
            fontSize={8}
            stroke="none"
            className="fill-current select-none"
          >
            VCO
          </SymbolText>
        </>
      );
    default:
      return null;
  }
}
