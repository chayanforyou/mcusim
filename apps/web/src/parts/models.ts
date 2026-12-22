/**
 * Built-in device models ("presets") and their lookup, together with models
 * imported from SPICE text.
 *
 * Parameter names are SPICE names in upper case, as the engine reads them.
 * The values are typical published figures for each part, fitted to the
 * engine's models where those are simpler (macro-models, LEDs, crystals).
 * They have not been checked against measured curves: treat them as
 * reasonable starting points, not as datasheet-exact.
 */
import type { ImportedLibrary, ModelParams } from "@/engine/protocol";
import {
  POPULAR_COMPARATORS,
  POPULAR_NMOS,
  POPULAR_NPN,
  POPULAR_OPAMPS,
  POPULAR_PMOS,
  POPULAR_PNP,
  POPULAR_REGULATORS,
} from "./popular";

export type ModelFamily =
  | "diode"
  | "zener"
  | "led"
  | "npn"
  | "pnp"
  | "nmos"
  | "pmos"
  | "njf"
  | "pjf"
  | "opamp"
  | "comparator"
  | "regulator"
  | "timer555"
  | "crystal";

export interface ModelPreset {
  name: string;
  /** One-line description shown next to the name. */
  note?: string;
  params: ModelParams;
  /** Light colour (LEDs). */
  color?: string;
}

/** The engine's `.model` type that each family can use from an imported library. */
const IMPORTED_KIND: Partial<Record<ModelFamily, string>> = {
  diode: "d",
  zener: "d",
  led: "d",
  npn: "npn",
  pnp: "pnp",
  nmos: "nmos",
  pmos: "pmos",
  njf: "njf",
  pjf: "pjf",
};

const ledPreset = (name: string, color: string, is: number, n: number, rs: number): ModelPreset => ({
  name,
  note: `${color} LED`,
  color,
  params: { IS: is, N: n, RS: rs, CJO: 20e-12, BV: 5, IBV: 10e-6 },
});

const xtal = (name: string, rm: number, lm: number, cm: number, c0: number): ModelPreset => ({
  name,
  params: { RM: rm, LM: lm, CM: cm, C0: c0 },
});

/** Presets per family; the first is the default for a new part. */
export const PRESETS: Record<ModelFamily, ModelPreset[]> = {
  diode: [
    {
      name: "1N4148",
      note: "small-signal switching",
      params: { IS: 2.52e-9, RS: 0.568, N: 1.752, CJO: 4e-12, M: 0.4, TT: 20e-9, BV: 100, IBV: 100e-6 },
    },
    {
      name: "1N4007",
      note: "1 A rectifier",
      params: {
        IS: 7.03e-9,
        RS: 0.0341,
        N: 1.81,
        CJO: 10e-12,
        VJ: 0.7,
        M: 0.5,
        TT: 100e-9,
        BV: 1000,
        IBV: 0.1,
      },
    },
    {
      name: "1N5819",
      note: "1 A Schottky",
      params: { IS: 31.7e-6, RS: 0.051, N: 1.373, CJO: 110e-12, M: 0.35, BV: 40, IBV: 1e-3 },
    },
    { name: "Ideal-ish", note: "IS = 10 fA, N = 1", params: { IS: 1e-14, N: 1 } },
  ],
  zener: [
    {
      name: "1N4733A",
      note: "5.1 V zener",
      params: { IS: 1e-12, N: 1.1, RS: 2, CJO: 200e-12, BV: 5.1, IBV: 49e-3 },
    },
    {
      name: "1N4728A",
      note: "3.3 V zener",
      params: { IS: 1e-12, N: 1.1, RS: 3, CJO: 300e-12, BV: 3.3, IBV: 76e-3 },
    },
    {
      name: "1N4742A",
      note: "12 V zener",
      params: { IS: 1e-12, N: 1.1, RS: 4, CJO: 80e-12, BV: 12, IBV: 21e-3 },
    },
  ],
  led: [
    ledPreset("Red", "#ff3b30", 1.05e-16, 2, 10),
    ledPreset("Yellow", "#ffcc00", 1.52e-17, 2, 10),
    ledPreset("Green", "#34c759", 2.2e-18, 2, 10),
    ledPreset("Blue", "#0a84ff", 1.21e-21, 2.5, 12),
    ledPreset("White", "#f5f5f0", 1.21e-21, 2.5, 12),
  ],
  npn: [
    {
      name: "2N3904",
      note: "general purpose",
      params: {
        IS: 6.734e-15,
        BF: 416.4,
        NE: 1.259,
        ISE: 6.734e-15,
        IKF: 66.78e-3,
        VAF: 74.03,
        BR: 0.7371,
        NC: 2,
        RB: 10,
        RC: 1,
        CJE: 4.493e-12,
        MJE: 0.2593,
        VJE: 0.75,
        CJC: 3.638e-12,
        MJC: 0.3085,
        VJC: 0.75,
        FC: 0.5,
        TF: 301.2e-12,
        XTF: 2,
        VTF: 4,
        ITF: 0.4,
        TR: 239.5e-9,
        XTB: 1.5,
      },
    },
    {
      name: "2N2222A",
      note: "general purpose, 600 mA",
      params: {
        IS: 14.34e-15,
        BF: 255.9,
        NE: 1.307,
        ISE: 14.34e-15,
        IKF: 0.2847,
        VAF: 74.03,
        BR: 6.092,
        NC: 2,
        RB: 10,
        RC: 1,
        CJE: 22.01e-12,
        MJE: 0.377,
        VJE: 0.75,
        CJC: 7.306e-12,
        MJC: 0.3416,
        VJC: 0.75,
        FC: 0.5,
        TF: 411.1e-12,
        XTF: 3,
        VTF: 1.7,
        ITF: 0.6,
        TR: 46.91e-9,
        XTB: 1.5,
      },
    },
    {
      name: "BC547B",
      note: "general purpose",
      params: {
        IS: 2.39e-14,
        NF: 1.008,
        ISE: 3.545e-15,
        NE: 1.541,
        BF: 294.3,
        IKF: 0.1357,
        VAF: 63.2,
        NR: 1.004,
        ISC: 6.272e-14,
        NC: 1.243,
        BR: 7.946,
        IKR: 0.1144,
        VAR: 25.9,
        RB: 1,
        RE: 0.4683,
        RC: 0.85,
        CJE: 1.358e-11,
        VJE: 0.65,
        MJE: 0.3279,
        TF: 4.391e-10,
        XTF: 120,
        VTF: 2.643,
        ITF: 0.7495,
        CJC: 3.728e-12,
        VJC: 0.3997,
        MJC: 0.2955,
        XCJC: 0.6193,
        FC: 0.9579,
      },
    },
    ...POPULAR_NPN,
    { name: "Generic NPN", note: "BF = 100", params: { IS: 1e-14, BF: 100, VAF: 100 } },
  ],
  pnp: [
    {
      name: "2N3906",
      note: "general purpose",
      params: {
        IS: 1.41e-15,
        BF: 180.7,
        NE: 1.5,
        IKF: 80e-3,
        VAF: 18.7,
        BR: 4.977,
        NC: 2,
        RB: 10,
        RC: 2.5,
        CJE: 8.063e-12,
        MJE: 0.3677,
        VJE: 0.75,
        CJC: 9.728e-12,
        MJC: 0.5776,
        VJC: 0.75,
        FC: 0.5,
        TF: 179.3e-12,
        XTF: 6,
        VTF: 4,
        ITF: 0.4,
        TR: 33.42e-9,
        XTB: 1.5,
      },
    },
    {
      name: "BC557B",
      note: "general purpose",
      params: {
        IS: 3.83e-14,
        NF: 1.008,
        ISE: 1.22e-14,
        NE: 1.528,
        BF: 344.4,
        IKF: 0.08039,
        VAF: 21.11,
        NR: 1.005,
        ISC: 2.85e-13,
        NC: 1.28,
        BR: 14.84,
        IKR: 0.047,
        VAR: 32.02,
        RB: 1,
        RE: 0.6202,
        RC: 0.5713,
        CJE: 1.23e-11,
        VJE: 0.6106,
        MJE: 0.378,
        TF: 5.6e-10,
        XTF: 3.414,
        VTF: 5.23,
        ITF: 0.1483,
        CJC: 1.08e-11,
        VJC: 0.1022,
        MJC: 0.3563,
        XCJC: 0.6288,
        FC: 0.8027,
      },
    },
    ...POPULAR_PNP,
    { name: "Generic PNP", note: "BF = 100", params: { IS: 1e-14, BF: 100, VAF: 100 } },
  ],
  nmos: [
    {
      name: "2N7000",
      note: "small-signal, 200 mA",
      params: {
        LEVEL: 1,
        VTO: 2.1,
        KP: 0.1,
        W: 1,
        L: 1,
        LAMBDA: 0.01,
        RD: 0.3,
        RS: 0.3,
        CGSO: 15e-12,
        CGDO: 5e-12,
        CBD: 20e-12,
      },
    },
    {
      name: "BS170",
      note: "small-signal, 500 mA",
      params: {
        LEVEL: 1,
        VTO: 2.0,
        KP: 0.15,
        W: 1,
        L: 1,
        LAMBDA: 0.01,
        RD: 0.5,
        RS: 0.5,
        CGSO: 20e-12,
        CGDO: 5e-12,
        CBD: 25e-12,
      },
    },
    {
      name: "IRF540N",
      note: "power, 33 A",
      params: {
        LEVEL: 1,
        VTO: 3.5,
        KP: 20,
        W: 1,
        L: 1,
        LAMBDA: 1e-3,
        RD: 0.01,
        RS: 0.01,
        CGSO: 1.5e-9,
        CGDO: 0.3e-9,
        CBD: 1e-9,
      },
    },
    {
      // Level-1 fit to the datasheet: VGS(th) 2–4 V, RDS(on) 8 mΩ at 10 V
      // (channel ≈ 3 mΩ + RD + RS), Ciss 3.2 nF, Crss 0.21 nF, Coss 0.78 nF.
      name: "IRF3205",
      note: "power, 55 V 110 A, 8 mΩ",
      params: {
        LEVEL: 1,
        VTO: 3.0,
        KP: 50,
        W: 1,
        L: 1,
        LAMBDA: 1e-3,
        RD: 2.5e-3,
        RS: 2.5e-3,
        CGSO: 3.0e-9,
        CGDO: 0.21e-9,
        CBD: 0.78e-9,
      },
    },
    ...POPULAR_NMOS,
    {
      name: "IC NMOS (level 1)",
      note: "W/L = 10 µm / 1 µm",
      params: { LEVEL: 1, VTO: 0.7, KP: 110e-6, GAMMA: 0.4, PHI: 0.7, LAMBDA: 0.04, W: 10e-6, L: 1e-6 },
    },
    {
      name: "IC NMOS (EKV)",
      note: "W/L = 10 µm / 1 µm, weak to strong inversion",
      params: { LEVEL: 44, VTO: 0.6, KP: 110e-6, GAMMA: 0.5, PHI: 0.7, LAMBDA: 0.04, W: 10e-6, L: 1e-6 },
    },
  ],
  pmos: [
    {
      name: "BS250",
      note: "small-signal, 250 mA",
      params: {
        LEVEL: 1,
        VTO: -2.5,
        KP: 0.08,
        W: 1,
        L: 1,
        LAMBDA: 0.01,
        RD: 1,
        RS: 1,
        CGSO: 20e-12,
        CGDO: 5e-12,
        CBD: 20e-12,
      },
    },
    {
      name: "IRF9540N",
      note: "power, 23 A",
      params: {
        LEVEL: 1,
        VTO: -3.5,
        KP: 8,
        W: 1,
        L: 1,
        LAMBDA: 1e-3,
        RD: 0.02,
        RS: 0.02,
        CGSO: 1.2e-9,
        CGDO: 0.3e-9,
        CBD: 1e-9,
      },
    },
    ...POPULAR_PMOS,
    {
      name: "IC PMOS (level 1)",
      note: "W/L = 10 µm / 1 µm",
      params: { LEVEL: 1, VTO: -0.7, KP: 50e-6, GAMMA: 0.4, PHI: 0.7, LAMBDA: 0.05, W: 10e-6, L: 1e-6 },
    },
  ],
  njf: [
    {
      name: "J201",
      note: "low cut-off N-JFET",
      params: {
        VTO: -0.8,
        BETA: 1.304e-3,
        LAMBDA: 2.25e-3,
        RD: 1,
        RS: 1,
        IS: 114.5e-15,
        CGD: 4.6e-12,
        CGS: 4.6e-12,
      },
    },
    {
      name: "2N5457",
      note: "general purpose N-JFET",
      params: {
        VTO: -1.372,
        BETA: 1.125e-3,
        LAMBDA: 2.3e-3,
        RD: 1,
        RS: 1,
        IS: 181.3e-15,
        CGD: 6e-12,
        CGS: 4.333e-12,
      },
    },
  ],
  pjf: [
    {
      name: "2N5460",
      note: "general purpose P-JFET",
      params: { VTO: -1.8, BETA: 0.8e-3, LAMBDA: 5e-3, RD: 1, RS: 1, IS: 1e-15, CGD: 7e-12, CGS: 7e-12 },
    },
    { name: "Generic P-JFET", params: { VTO: -2, BETA: 1e-3, LAMBDA: 2e-3 } },
  ],
  // IQ: supply current per amplifier. Read: LM741 1.7 mA typ (TI SNOSC25D),
  // LM358 0.5 mA typ at 30 V (0.35 mA at 5 V; TI SLOS068AB), TL072 1.4 mA
  // typ (TI SLOS080W). Assumed: NE5532 and the generic presets.
  opamp: [
    {
      name: "LM741",
      note: "1 MHz, 0.5 V/µs",
      params: { AOL: 2e5, GBW: 1e6, SR: 0.5e6, ROUT: 75, RIN: 2e6, VDROP: 1.5, IQ: 1.7e-3 },
    },
    {
      name: "LM358",
      note: "1 MHz, 0.3 V/µs, single supply",
      params: { AOL: 1e5, GBW: 1e6, SR: 0.3e6, ROUT: 50, RIN: 10e6, VDROP: 1.5, IQ: 0.5e-3 },
    },
    {
      name: "TL072",
      note: "JFET input, 3 MHz, 13 V/µs",
      params: { AOL: 2e5, GBW: 3e6, SR: 13e6, ROUT: 100, RIN: 1e12, VDROP: 1.5, IQ: 1.4e-3 },
    },
    {
      name: "NE5532",
      note: "low noise, 10 MHz, 9 V/µs",
      params: { AOL: 1e5, GBW: 10e6, SR: 9e6, ROUT: 50, RIN: 300e3, VDROP: 1.5, IQ: 4e-3 },
    },
    ...POPULAR_OPAMPS,
    {
      name: "Rail-to-rail",
      note: "generic, 1 MHz",
      params: { AOL: 1e5, GBW: 1e6, SR: 1e6, ROUT: 50, RIN: 1e12, VDROP: 0.05, IQ: 1e-3 },
    },
  ],
  // IQ per comparator. Read: LM393 0.45 mA typ for both (TI SLCS005AH).
  // Assumed: LM311 and the generic preset.
  comparator: [
    {
      name: "LM393",
      note: "open collector",
      params: { OC: 1, TD: 300e-9, RON: 60, IQ: 0.225e-3 },
    },
    {
      name: "LM311",
      note: "open collector, fast",
      params: { OC: 1, TD: 200e-9, RON: 20, IQ: 5e-3 },
    },
    ...POPULAR_COMPARATORS,
    {
      name: "Push-pull",
      note: "generic rail-to-rail output",
      params: { OC: 0, TD: 100e-9, ROUT: 50, IQ: 0.4e-3 },
    },
  ],
  regulator: [
    { name: "7805", note: "5 V, 1.5 A", params: { VOUT: 5, DROPOUT: 2, IMAX: 1.5, IQ: 5e-3 } },
    { name: "7812", note: "12 V, 1.5 A", params: { VOUT: 12, DROPOUT: 2, IMAX: 1.5, IQ: 5e-3 } },
    {
      name: "LM1117-3.3",
      note: "3.3 V LDO, 0.8 A",
      params: { VOUT: 3.3, DROPOUT: 1.1, IMAX: 0.8, IQ: 5e-3 },
    },
    ...POPULAR_REGULATORS,
    { name: "LDO 5 V", note: "generic, 0.5 V dropout", params: { VOUT: 5, DROPOUT: 0.5, IMAX: 1, IQ: 1e-3 } },
  ],
  timer555: [
    { name: "NE555", note: "bipolar", params: {} },
    {
      name: "TLC555",
      note: "CMOS, near-rail output",
      params: { RDIV: 100e3, VOH_DROP: 0.1, ROUT: 30, RDIS: 20 },
    },
  ],
  crystal: [
    xtal("32.768 kHz", 40e3, 9436.3, 2.5e-15, 1.5e-12),
    xtal("4 MHz", 40, 0.15831, 10e-15, 4e-12),
    xtal("8 MHz", 30, 0.026386, 15e-15, 5e-12),
    xtal("16 MHz", 25, 0.0049473, 20e-15, 6e-12),
  ],
};

export interface ResolvedModel {
  name: string;
  note?: string;
  params: ModelParams;
  color?: string;
  /** From the document's SPICE library rather than built in. */
  imported: boolean;
}

/** Model names offered for `family`: presets first, then imported ones. */
export function modelChoices(family: ModelFamily, lib: ImportedLibrary | null): ResolvedModel[] {
  const kind = IMPORTED_KIND[family];
  const imported = (lib?.models ?? [])
    .filter((m) => m.kind === kind)
    .map((m) => ({ name: m.name, params: m.params, imported: true }));
  return [...PRESETS[family].map((p) => ({ ...p, imported: false })), ...imported];
}

/**
 * The model `name` of `family` (the default preset when `name` is absent)
 * with `overrides` applied. Null if there is no such model.
 */
export function resolveModel(
  family: ModelFamily,
  name: string | undefined,
  overrides: Record<string, number>,
  lib: ImportedLibrary | null,
): ResolvedModel | null {
  const choices = modelChoices(family, lib);
  const base =
    name === undefined ? choices[0] : choices.find((m) => m.name.toLowerCase() === name.toLowerCase());
  if (!base) return null;
  const params = { ...base.params };
  for (const [k, v] of Object.entries(overrides)) params[k.toUpperCase()] = v;
  return { ...base, params };
}
