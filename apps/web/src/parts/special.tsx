/**
 * IGBT, UJT and tunnel diode, built from the engine's primitives.
 *
 * - IGBT: the usual equivalent circuit, an N-MOSFET driving the base of a
 *   low-gain PNP (collector = PNP emitter), plus Cge and Cgc. Presets are
 *   fitted to the datasheets' threshold and Vce(sat) at rated current with
 *   VGE = 15 V (PNP β = 1, so the MOSFET carries half the current).
 * - UJT (2N2646): the interbase divider (RBB 7 kΩ, η 0.65) and, from the
 *   emitter to B1, a latching switch that fires a diode drop above the
 *   divider's point (peak current 5 µA) and holds down to the valley current
 *   4 mA at about 2 V: the peak and valley points without the negative
 *   resistance in between (which a transient solver cannot follow).
 * - Tunnel diode (1N3712-like, germanium): I = Ip·(V/Vp)·e^(1 − V/Vp) +
 *   IS·(e^(V/VT) − 1), peak 1 mA at 65 mV, valley about 0.07 mA near 350 mV,
 *   1 mA again at about 0.5 V; 5 pF.
 *
 * Verified by tests: IGBT Vce(sat) and threshold, the UJT relaxation
 * oscillator's frequency against 1 / (RC ln(1 / (1 − η))), the tunnel
 * diode's peak and valley. Assumed: fitted macro models, not the makers'.
 */
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { PartDef } from "./registry";
import { elementPins } from "./currents";

const TRANSISTOR: [number, number][] = [
  [20, -40],
  [-40, 0],
  [20, 40],
];

export const IGBTS = [
  {
    name: "FGA25N120",
    title: "FGA25N120 (1200 V, 25 A)",
    vth: 5.5,
    ic: 25,
    vsat: 2.0,
    cge: 2.5e-9,
    cgc: 70e-12,
  },
  {
    name: "FGH40N60",
    title: "FGH40N60SFD (600 V, 40 A)",
    vth: 5.0,
    ic: 40,
    vsat: 1.8,
    cge: 2.0e-9,
    cgc: 50e-12,
  },
  {
    name: "IRG4BC30U",
    title: "IRG4BC30U (600 V, 12 A)",
    vth: 4.5,
    ic: 12,
    vsat: 1.95,
    cge: 1.1e-9,
    cgc: 40e-12,
  },
];
const igbtType = (part: Part) => IGBTS.find((t) => t.name === part.model) ?? IGBTS[0];

/** Thermal voltage at 300 K. */
const THERMAL_VOLTAGE = 0.025852;
/** The PNP's saturation current (its VBE is about 0.72 V at 12 A). */
const IS_PNP = 1e-11;

/** MOSFET KP so that VCE = vsat at IC = ic with VGE = 15 V. */
export function igbtKp(t: (typeof IGBTS)[number]) {
  const vbe = THERMAL_VOLTAGE * Math.log(t.ic / IS_PNP);
  const vds = t.vsat - vbe;
  const vov = 15 - t.vth;
  // Linear region (W = L): Id = KP (vov·vds − vds²/2), Id = ic / 2.
  return t.ic / 2 / (vov * vds - (vds * vds) / 2);
}

export const igbt: PartDef = {
  kind: "igbt",
  label: "IGBT",
  prefix: "Q",
  pins: TRANSISTOR,
  pinNames: ["collector", "gate", "emitter"],
  types: IGBTS.map(({ name, title }) => ({ name, title })),
  params: [],
  summary: (part) => igbtType(part).name,
  toElements: (part, [c, g, e]): ElementSpec[] => {
    const t = igbtType(part);
    const n = `${part.id}:n`;
    return [
      {
        kind: "mosfet",
        id: `${part.id}:M`,
        d: n,
        g,
        s: e,
        b: e,
        model: { VTO: t.vth, KP: igbtKp(t), LAMBDA: 0.001 },
      },
      { kind: "bjt", id: `${part.id}:Q`, c: e, b: n, e: c, pnp: true, model: { IS: IS_PNP, BF: 1, BR: 0.1 } },
      { kind: "capacitor", id: `${part.id}:Cge`, a: g, b: e, farads: t.cge },
      { kind: "capacitor", id: `${part.id}:Cgc`, a: g, b: c, farads: t.cgc },
    ];
  },
  // Collector 0, gate 1, emitter 2. MOSFET d, g, s, b; PNP c, b, e.
  pinCurrents: elementPins(3, [
    ["M", -1, 1, 2, 2],
    ["Q", 2, -1, 0],
    ["Cge", 1, 2],
    ["Cgc", 1, 0],
  ]),
};

/** 2N2646: RBB 7 kΩ, η 0.65; the switch (a PUT, see `devices::thyristor`) has its peak current IP, valley IV. */
const UJT = { rbb: 7e3, eta: 0.65 };
const UJT_SWITCH = { VDRM: 30, IGT: 5e-6, VGT: 0.5, IH: 4e-3, VT0: 2.0, RT: 20 };

export const ujt: PartDef = {
  kind: "ujt",
  label: "UJT (2N2646)",
  prefix: "Q",
  pins: [
    [-40, 20],
    [20, -40],
    [20, 40],
  ],
  pinNames: ["emitter", "B2", "B1"],
  params: [],
  summary: () => "2N2646",
  toElements: (part, [e, b2, b1]): ElementSpec[] => {
    const n = `${part.id}:n`;
    return [
      { kind: "resistor", id: `${part.id}:RB2`, a: b2, b: n, ohms: UJT.rbb * (1 - UJT.eta) },
      { kind: "resistor", id: `${part.id}:RB1`, a: n, b: b1, ohms: UJT.rbb * UJT.eta },
      { kind: "thyristor", id: part.id, what: "put", a: e, k: b1, g: n, model: UJT_SWITCH },
    ];
  },
  // Emitter 0, B2 1, B1 2; the switch's terminals are a, k, g.
  pinCurrents: elementPins(3, [
    ["", 0, 2, -1],
    ["RB2", 1, -1],
    ["RB1", -1, 2],
  ]),
};

/** 1N3712-like germanium tunnel diode. */
const TUNNEL = { ip: 1e-3, vp: 0.065, is: 1e-3 / Math.exp(0.5 / THERMAL_VOLTAGE), cj: 5e-12 };

export const tunnel: PartDef = {
  kind: "tunnel",
  label: "Tunnel diode",
  prefix: "D",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  pinNames: ["anode", "cathode"],
  params: [],
  summary: () => "1N3712",
  toElements: (part, [a, k]): ElementSpec[] => {
    const v = `V(${a}, ${k})`;
    const { ip, vp, is, cj } = TUNNEL;
    return [
      {
        kind: "behavioralCurrent",
        id: part.id,
        pos: a,
        neg: k,
        expr: `${ip} * (${v} / ${vp}) * exp(1 - ${v} / ${vp}) + ${is} * (exp(min(${v}, 1) / ${THERMAL_VOLTAGE}) - 1)`,
      },
      { kind: "capacitor", id: `${part.id}:C`, a, b: k, farads: cj },
    ];
  },
  pinCurrents: elementPins(2, [
    ["", 0, 1],
    ["C", 0, 1],
  ]),
};

/** Schematic symbols. */
export function SpecialSymbol({ kind }: { kind: string }) {
  switch (kind) {
    case "igbt":
      // Insulated gate (MOSFET) with a BJT emitter arrow.
      return (
        <>
          <path d="M-40 0H-14M-14 -14V14M-6 -16V16M-6 -8L20 -24V-40M-6 8L20 24V40" />
          <path d="M20 24L9 23.5L13 17Z" className="fill-current" />
        </>
      );
    case "ujt":
      return (
        <>
          <path d="M-6 -20V20M-6 -14H20V-40M-6 14H20V40M-40 20L-6 8" />
          <path d="M-6 8L-14 15L-17 8Z" className="fill-current" />
        </>
      );
    case "tunnel":
      return (
        <>
          <path d="M-40 0H-12M12 0H40" />
          <path d="M-12 -11L10 0L-12 11Z" className="fill-panel" />
          <path d="M6 -11H12V11H6" />
        </>
      );
    default:
      return null;
  }
}
