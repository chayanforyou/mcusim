/**
 * Common driver parts built from transistors, resistors and diodes:
 * Darlington transistors (TIP120 family, BC517), the ULN2003A / ULN2803A
 * Darlington arrays, and transistor-output optocouplers (PC817, 4N35 ...).
 *
 * Internal networks follow the parts' datasheet equivalent circuits; the
 * transistor models are fitted from typical figures (`popular.ts`), so the
 * DC behaviour (VBE(on), VCE(sat), gain, CTR) is approximate and assumed.
 */
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ElementSpec, ModelParams } from "@/engine/protocol";
import { boxPins, type ChipPin } from "./chips";
import { bjtFit } from "./popular";
import type { PartDef } from "./registry";

/** Three-terminal transistor pins [c, b, e] (as the other transistors). */
const TRANSISTOR: Pt[] = [
  [20, -40],
  [-40, 0],
  [20, 40],
];

interface DarlingtonType {
  name: string;
  title: string;
  pnp: boolean;
  driver: ModelParams;
  output: ModelParams;
  /** Resistors across the driver's and the output's base-emitter (Ω), if fitted. */
  r1?: number;
  r2?: number;
  /** Collector-emitter protection diode. */
  diode: boolean;
}

// TIP12x: hFE ≥ 1000 at 3 A, VCE(sat) 2 V at 3 A, VBE(on) 2.5 V; R1 ≈ 8 kΩ, R2 ≈ 120 Ω.
const tipDriver = bjtFit({ hfe: 60, vbe: 0.7, ic: 50e-3, icMax: 0.5, ft: 30e6, cob: 20e-12 });
const tipOutput = bjtFit({ hfe: 40, vbe: 0.9, ic: 2, icMax: 5, ft: 4e6, cob: 150e-12, rb: 1, rc: 0.1 });
const tipDarlington = (name: string, title: string, pnp: boolean): DarlingtonType => ({
  name,
  title,
  pnp,
  driver: tipDriver,
  output: tipOutput,
  r1: 8e3,
  r2: 120,
  diode: true,
});

export const DARLINGTON_TYPES: DarlingtonType[] = [
  tipDarlington("TIP122", "NPN, 100 V 5 A", false),
  tipDarlington("TIP120", "NPN, 60 V 5 A", false),
  tipDarlington("TIP127", "PNP, −100 V −5 A", true),
  tipDarlington("TIP125", "PNP, −60 V −5 A", true),
  {
    // hFE ≈ 30 000 at 20 mA, no internal resistors.
    name: "BC517",
    title: "NPN, 30 V 1 A, small signal",
    pnp: false,
    driver: bjtFit({ hfe: 150, vbe: 0.6, ic: 0.2e-3, icMax: 0.1, ft: 150e6, cob: 3e-12 }),
    output: bjtFit({ hfe: 200, vbe: 0.65, ic: 20e-3, icMax: 1, ft: 200e6, cob: 8e-12 }),
    diode: false,
  },
];

export const darlingtonType = (p?: Part) =>
  DARLINGTON_TYPES.find((t) => t.name === p?.model) ?? DARLINGTON_TYPES[0];

const PROTECTION_DIODE: ModelParams = { IS: 1e-12, N: 1.8, RS: 0.05, BV: 120 };

export const darlington: PartDef = {
  kind: "darlington",
  label: "Darlington transistor",
  prefix: "Q",
  pins: TRANSISTOR,
  pinNames: ["collector", "base", "emitter"],
  params: [],
  types: DARLINGTON_TYPES.map(({ name, title }) => ({ name, title })),
  summary: (part) => darlingtonType(part).name,
  toElements: (part, [c, b, e]) => {
    const t = darlingtonType(part);
    const m = `${part.id}_m`;
    const out: ElementSpec[] = [
      { kind: "bjt", id: `${part.id}:Q1`, c, b, e: m, pnp: t.pnp, model: t.driver },
      { kind: "bjt", id: `${part.id}:Q2`, c, b: m, e, pnp: t.pnp, model: t.output },
    ];
    if (t.r1) out.push({ kind: "resistor", id: `${part.id}:R1`, a: b, b: m, ohms: t.r1 });
    if (t.r2) out.push({ kind: "resistor", id: `${part.id}:R2`, a: m, b: e, ohms: t.r2 });
    if (t.diode) {
      // From emitter to collector (NPN), the other way round for PNP.
      const [anode, cathode] = t.pnp ? [c, e] : [e, c];
      out.push({ kind: "diode", id: `${part.id}:D`, anode, cathode, model: PROTECTION_DIODE });
    }
    return out;
  },
  // Collector and emitter currents of the pair, base from the driver plus R1.
  pinCurrents: (part, dev) => {
    const [q1, q2, r1, d] = ["Q1", "Q2", "R1", "D"].map((k) => dev[`${part.id}:${k}`]);
    if (!q1 || !q2) return undefined;
    const t = darlingtonType(part);
    const ir1 = r1?.[0] ?? 0;
    const id = d ? (t.pnp ? d[0] : -d[1]) : 0;
    const ic = q1[0] + q2[0] + (t.pnp ? id : -id);
    const ib = q1[1] + ir1;
    return [ic, ib, -(ic + ib)];
  },
};

interface UlnType {
  name: string;
  title: string;
  channels: number;
}

export const ULN_TYPES: UlnType[] = [
  { name: "ULN2003A", title: "7 Darlington drivers, 500 mA", channels: 7 },
  { name: "ULN2803A", title: "8 Darlington drivers, 500 mA", channels: 8 },
];
export const ulnType = (p?: Part) => ULN_TYPES.find((t) => t.name === p?.model) ?? ULN_TYPES[0];

/** Pins: IN1–INn and GND on the left, OUT1–OUTn and COM on the right. */
export function ulnPins(p?: Part): ChipPin[] {
  const n = ulnType(p).channels;
  return [
    ...Array.from({ length: n }, (_, k): ChipPin => ({ name: `IN${k + 1}`, kind: "in" })),
    { name: "GND", kind: "in" },
    ...Array.from({ length: n }, (_, k): ChipPin => ({ name: `OUT${k + 1}`, kind: "out" })),
    { name: "COM", kind: "out" },
  ];
}

// ULN2003A channel: 2.7 kΩ input, 7.2 kΩ and 3 kΩ base-emitter resistors;
// VCE(sat) about 1 V at 350 mA, rated 500 mA.
const ulnDriver = bjtFit({ hfe: 100, vbe: 0.7, ic: 10e-3, icMax: 0.1, ft: 100e6, cob: 5e-12 });
const ulnOutput = bjtFit({ hfe: 60, vbe: 0.8, ic: 0.3, icMax: 0.8, ft: 50e6, cob: 15e-12, rb: 2, rc: 0.5 });

export const uln: PartDef = {
  kind: "uln",
  label: "Darlington array (ULN2003)",
  prefix: "U",
  openPins: true,
  pins: (part) => boxPins(ulnPins(part)),
  pinNames: (part) => ulnPins(part).map((q) => q.name),
  params: [],
  types: ULN_TYPES.map(({ name, title }) => ({ name, title })),
  summary: (part) => ulnType(part).name,
  toElements: (part, nets, { open }) => {
    const n = ulnType(part).channels;
    const gnd = nets[n];
    const com = nets[2 * n + 1];
    if (open.includes(n)) return [];
    const out: ElementSpec[] = [];
    for (let k = 0; k < n; k++) {
      // A channel with its input or output unconnected does nothing.
      if (open.includes(k) || open.includes(n + 1 + k)) continue;
      const [inp, o] = [nets[k], nets[n + 1 + k]];
      const id = (s: string) => `${part.id}:${s}${k + 1}`;
      const [b1, b2] = [`${part.id}_b1_${k + 1}`, `${part.id}_b2_${k + 1}`];
      out.push(
        { kind: "resistor", id: id("RIN"), a: inp, b: b1, ohms: 2.7e3 },
        { kind: "resistor", id: id("R1"), a: b1, b: gnd, ohms: 7.2e3 },
        { kind: "bjt", id: id("Q1"), c: o, b: b1, e: b2, model: ulnDriver },
        { kind: "resistor", id: id("R2"), a: b2, b: gnd, ohms: 3e3 },
        { kind: "bjt", id: id("Q2"), c: o, b: b2, e: gnd, model: ulnOutput },
      );
      if (!open.includes(2 * n + 1)) {
        out.push({ kind: "diode", id: id("D"), anode: o, cathode: com, model: PROTECTION_DIODE });
      }
    }
    return out;
  },
  pinCurrents: (part, dev) => {
    const n = ulnType(part).channels;
    const cur = new Array<number>(2 * n + 2).fill(0);
    for (let k = 0; k < n; k++) {
      const at = (s: string) => dev[`${part.id}:${s}${k + 1}`];
      const [rin, q1, q2, d] = [at("RIN"), at("Q1"), at("Q2"), at("D")];
      if (!rin || !q1 || !q2) continue;
      cur[k] = rin[0];
      cur[n + 1 + k] = q1[0] + q2[0] + (d?.[0] ?? 0);
      cur[2 * n + 1] += d?.[1] ?? 0;
    }
    // Whatever goes in leaves at GND.
    cur[n] = -cur.reduce((sum, v) => sum + v, 0);
    return cur;
  },
};

interface OptoType {
  name: string;
  title: string;
  /** Current transfer ratio IC / IF in the active region. */
  ctr: number;
  /** Phototransistor gain, capacitances (set the switching speed). */
  hfe: number;
  cob: number;
}

export const OPTO_TYPES: OptoType[] = [
  { name: "PC817", title: "CTR 50–600 % (100 % used), 80 V", ctr: 1, hfe: 400, cob: 10e-12 },
  { name: "EL817", title: "PC817 equivalent", ctr: 1, hfe: 400, cob: 10e-12 },
  { name: "4N35", title: "CTR ≥ 100 %, 30 V", ctr: 1, hfe: 500, cob: 8e-12 },
  { name: "4N25", title: "CTR ≥ 20 % (50 % used), 30 V", ctr: 0.5, hfe: 500, cob: 8e-12 },
];
export const optoType = (p?: Part) => OPTO_TYPES.find((t) => t.name === p?.model) ?? OPTO_TYPES[0];

export const OPTO_PINS: ChipPin[] = [
  { name: "A", kind: "in" },
  { name: "K", kind: "in" },
  { name: "C", kind: "out" },
  { name: "E", kind: "out" },
];

/** Infrared LED: VF ≈ 1.2 V at 20 mA. */
const IR_LED: ModelParams = { IS: 1.2e-13, N: 1.8, RS: 1, BV: 6, IBV: 10e-6 };

/**
 * Transistor-output optocoupler: the LED's current (sensed by a 0 V source)
 * drives the phototransistor's base through a current-controlled source of
 * gain CTR / hFE, so IC = CTR · IF until the transistor saturates.
 */
export const opto: PartDef = {
  kind: "opto",
  label: "Optocoupler",
  prefix: "U",
  pins: boxPins(OPTO_PINS),
  pinNames: OPTO_PINS.map((q) => q.name),
  params: [],
  types: OPTO_TYPES.map(({ name, title }) => ({ name, title })),
  summary: (part) => optoType(part).name,
  toElements: (part, [a, k, c, e]) => {
    const t = optoType(part);
    const [nk, nb] = [`${part.id}_k`, `${part.id}_b`];
    return [
      { kind: "diode", id: `${part.id}:LED`, anode: a, cathode: nk, model: IR_LED },
      { kind: "voltageSource", id: `${part.id}:IF`, pos: nk, neg: k, volts: 0 },
      { kind: "cccs", id: `${part.id}:F`, pos: e, neg: nb, control: `${part.id}:IF`, gain: t.ctr / t.hfe },
      {
        kind: "bjt",
        id: `${part.id}:Q`,
        c,
        b: nb,
        e,
        model: bjtFit({ hfe: t.hfe, vbe: 0.6, ic: 1e-3, icMax: 0.1, ft: 300e3, cob: t.cob }),
      },
      // Leakage that keeps the floating base defined.
      { kind: "resistor", id: `${part.id}:RB`, a: nb, b: e, ohms: 100e6 },
    ];
  },
  pinCurrents: (part, dev) => {
    const led = dev[`${part.id}:LED`];
    const q = dev[`${part.id}:Q`];
    if (!led || !q) return undefined;
    return [led[0], -led[0], q[0], -q[0]];
  },
};

export const SSR_PINS: ChipPin[] = [
  { name: "+", kind: "in" },
  { name: "−", kind: "in" },
  { name: "L1", kind: "out" },
  { name: "L2", kind: "out" },
];

/**
 * Solid-state relay (input LED, isolated bidirectional switch): the LED's
 * current, sensed by a 0 V source, is copied into 1 kΩ on an internal
 * control node that drives an analog switch between L1 and L2 (on from about
 * 3.5 mA, off below about 1.5 mA, with the switch's logic thresholds at 5 V).
 * The output is a 0.1 Ω switch in either direction (MOSFET-output style):
 * no zero-cross turn-on, no triac holding current. Assumed figures.
 */
export const ssr: PartDef = {
  kind: "ssr",
  label: "Solid-state relay",
  prefix: "K",
  openPins: true,
  pins: boxPins(SSR_PINS),
  pinNames: SSR_PINS.map((q) => q.name),
  params: [],
  summary: () => "SSR",
  toElements: (part, [plus, minus, l1, l2], { open }) => {
    if (open.includes(0) || open.includes(1)) return [];
    const [nk, ctrl] = [`${part.id}_k`, `${part.id}_ctrl`];
    const out: ElementSpec[] = [
      { kind: "diode", id: `${part.id}:LED`, anode: plus, cathode: nk, model: IR_LED },
      { kind: "voltageSource", id: `${part.id}:IF`, pos: nk, neg: minus, volts: 0 },
      { kind: "cccs", id: `${part.id}:F`, pos: "0", neg: ctrl, control: `${part.id}:IF`, gain: 1 },
      { kind: "resistor", id: `${part.id}:RC`, a: ctrl, b: "0", ohms: 1e3 },
    ];
    if (!open.includes(2) && !open.includes(3)) {
      out.push({
        kind: "logic",
        id: `${part.id}:SW`,
        chip: "aswitch",
        pins: [l1, l2, ctrl],
        model: { VCC: 5, RON: 0.1 },
      });
    }
    return out;
  },
  pinCurrents: (part, dev) => {
    const led = dev[`${part.id}:LED`];
    if (!led) return undefined;
    const sw = dev[`${part.id}:SW:SW0`]?.[0] ?? 0;
    return [led[0], -led[0], sw, -sw];
  },
};
