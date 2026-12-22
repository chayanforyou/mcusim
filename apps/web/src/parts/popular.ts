/**
 * Widely used discrete transistors, op-amps and regulators (the ones found
 * in most local markets and repair work: IPS/UPS, inverters, audio, chargers).
 *
 * No vendor SPICE files are copied: every model here is fitted from a few
 * typical datasheet figures with the helpers below, so it reproduces the main
 * DC and switching behaviour (VBE or VGS(th), gain or RDS(on), capacitances,
 * transition frequency), not every curve. The figures are typical values from
 * the parts' datasheets as remembered; they are marked assumed in
 * ARCHITECTURE.md and should be checked before being relied on.
 */
import type { ModelParams } from "@/engine/protocol";
import type { ModelPreset } from "./models";

const THERMAL_VOLTAGE = 0.02585;

/** Datasheet figures of a bipolar transistor (magnitudes for PNP). */
interface BjtFigures {
  /** Typical DC current gain. */
  hfe: number;
  /** VBE at `ic` (V). */
  vbe: number;
  /** Collector current for `vbe` (A). */
  ic: number;
  /** Rated collector current (A): the gain falls off near half of it. */
  icMax: number;
  /** Transition frequency (Hz). */
  ft: number;
  /** Output capacitance Cob (F). */
  cob: number;
  /** Early voltage (V). */
  vaf?: number;
  /** Base, collector and emitter resistances for power parts (Ω). */
  rb?: number;
  rc?: number;
  re?: number;
}

/** Gummel-Poon parameters from datasheet figures. */
export function bjtFit(f: BjtFigures): ModelParams {
  return {
    IS: f.ic / Math.exp(f.vbe / THERMAL_VOLTAGE),
    BF: f.hfe,
    BR: Math.max(1, f.hfe / 40),
    IKF: f.icMax / 2,
    VAF: f.vaf ?? 80,
    RB: f.rb ?? 10,
    RC: f.rc ?? 0.5,
    RE: f.re ?? 0.1,
    CJE: 4 * f.cob,
    CJC: f.cob,
    MJC: 0.33,
    VJC: 0.75,
    MJE: 0.33,
    VJE: 0.75,
    FC: 0.5,
    TF: 1 / (2 * Math.PI * f.ft),
    // Storage time: about 100 forward transit times.
    TR: 100 / (2 * Math.PI * f.ft),
  };
}

/** Datasheet figures of a power or small-signal MOSFET (magnitudes for P-channel). */
interface MosFigures {
  /** Typical VGS(th) (V). */
  vth: number;
  /** RDS(on) (Ω) at `vgs`. */
  rds: number;
  /** Gate drive of the RDS(on) figure (V). */
  vgs: number;
  ciss: number;
  coss: number;
  crss: number;
}

/**
 * Level-1 parameters: 40 % of RDS(on) in the channel at the rated drive, the
 * rest split into RD and RS; Cgs = Ciss − Crss, Cgd = Crss, Cbd = Coss − Crss.
 */
export function mosFit(f: MosFigures, pmos = false): ModelParams {
  const channel = 0.4 * f.rds;
  return {
    LEVEL: 1,
    VTO: pmos ? -f.vth : f.vth,
    KP: 1 / (channel * (f.vgs - f.vth)),
    W: 1,
    L: 1,
    LAMBDA: 1e-3,
    RD: 0.3 * f.rds,
    RS: 0.3 * f.rds,
    CGSO: f.ciss - f.crss,
    CGDO: f.crss,
    CBD: Math.max(f.coss - f.crss, f.crss),
  };
}

const bjtPreset = (name: string, note: string, f: BjtFigures): ModelPreset => ({
  name,
  note,
  params: bjtFit(f),
});
const mosPreset = (name: string, note: string, f: MosFigures, pmos = false): ModelPreset => ({
  name,
  note,
  params: mosFit(f, pmos),
});

export const POPULAR_NPN: ModelPreset[] = [
  bjtPreset("BC548B", "general purpose, 100 mA", {
    hfe: 290,
    vbe: 0.66,
    ic: 2e-3,
    icMax: 0.1,
    ft: 300e6,
    cob: 3.5e-12,
  }),
  bjtPreset("BC337-25", "general purpose, 800 mA", {
    hfe: 250,
    vbe: 0.7,
    ic: 0.1,
    icMax: 0.8,
    ft: 200e6,
    cob: 12e-12,
  }),
  bjtPreset("S8050", "general purpose, 1.5 A (SS8050)", {
    hfe: 200,
    vbe: 0.72,
    ic: 0.1,
    icMax: 1.5,
    ft: 150e6,
    cob: 9e-12,
  }),
  bjtPreset("2SC1815", "C1815, audio, 150 mA", {
    hfe: 250,
    vbe: 0.65,
    ic: 2e-3,
    icMax: 0.15,
    ft: 80e6,
    cob: 2e-12,
  }),
  bjtPreset("2N5551", "160 V, 600 mA", {
    hfe: 120,
    vbe: 0.7,
    ic: 10e-3,
    icMax: 0.6,
    ft: 150e6,
    cob: 6e-12,
    vaf: 150,
  }),
  bjtPreset("2SD882", "D882, 30 V 3 A", {
    hfe: 200,
    vbe: 0.75,
    ic: 0.5,
    icMax: 3,
    ft: 90e6,
    cob: 45e-12,
    rb: 2,
    rc: 0.1,
  }),
  bjtPreset("BD139", "80 V 1.5 A", {
    hfe: 100,
    vbe: 0.75,
    ic: 0.15,
    icMax: 1.5,
    ft: 100e6,
    cob: 20e-12,
    rb: 3,
    rc: 0.2,
  }),
  bjtPreset("TIP31C", "100 V 3 A, power", {
    hfe: 50,
    vbe: 0.85,
    ic: 1,
    icMax: 3,
    ft: 3e6,
    cob: 80e-12,
    rb: 1,
    rc: 0.1,
  }),
  bjtPreset("TIP41C", "100 V 6 A, power", {
    hfe: 50,
    vbe: 0.9,
    ic: 3,
    icMax: 6,
    ft: 3e6,
    cob: 120e-12,
    rb: 1,
    rc: 0.05,
  }),
  bjtPreset("2N3055", "60 V 15 A, power", {
    hfe: 40,
    vbe: 0.95,
    ic: 4,
    icMax: 15,
    ft: 2.5e6,
    cob: 300e-12,
    rb: 0.5,
    rc: 0.03,
    re: 0.01,
  }),
  bjtPreset("MJE13003", "13003, 400 V 1.5 A, SMPS", {
    hfe: 20,
    vbe: 0.85,
    ic: 0.5,
    icMax: 1.5,
    ft: 4e6,
    cob: 21e-12,
    vaf: 300,
    rb: 2,
    rc: 0.5,
  }),
];

export const POPULAR_PNP: ModelPreset[] = [
  bjtPreset("BC558B", "general purpose, 100 mA", {
    hfe: 290,
    vbe: 0.66,
    ic: 2e-3,
    icMax: 0.1,
    ft: 150e6,
    cob: 6e-12,
  }),
  bjtPreset("BC327-25", "general purpose, 800 mA", {
    hfe: 250,
    vbe: 0.7,
    ic: 0.1,
    icMax: 0.8,
    ft: 100e6,
    cob: 18e-12,
  }),
  bjtPreset("S8550", "general purpose, 1.5 A (SS8550)", {
    hfe: 200,
    vbe: 0.72,
    ic: 0.1,
    icMax: 1.5,
    ft: 150e6,
    cob: 15e-12,
  }),
  bjtPreset("2SA1015", "A1015, audio, 150 mA", {
    hfe: 250,
    vbe: 0.65,
    ic: 2e-3,
    icMax: 0.15,
    ft: 80e6,
    cob: 4e-12,
  }),
  bjtPreset("2N5401", "150 V, 600 mA", {
    hfe: 120,
    vbe: 0.7,
    ic: 10e-3,
    icMax: 0.6,
    ft: 200e6,
    cob: 6e-12,
    vaf: 150,
  }),
  bjtPreset("2SB772", "B772, 30 V 3 A", {
    hfe: 200,
    vbe: 0.75,
    ic: 0.5,
    icMax: 3,
    ft: 80e6,
    cob: 60e-12,
    rb: 2,
    rc: 0.1,
  }),
  bjtPreset("BD140", "80 V 1.5 A", {
    hfe: 100,
    vbe: 0.75,
    ic: 0.15,
    icMax: 1.5,
    ft: 75e6,
    cob: 30e-12,
    rb: 3,
    rc: 0.2,
  }),
  bjtPreset("TIP32C", "100 V 3 A, power", {
    hfe: 50,
    vbe: 0.85,
    ic: 1,
    icMax: 3,
    ft: 3e6,
    cob: 100e-12,
    rb: 1,
    rc: 0.1,
  }),
  bjtPreset("TIP42C", "100 V 6 A, power", {
    hfe: 50,
    vbe: 0.9,
    ic: 3,
    icMax: 6,
    ft: 3e6,
    cob: 150e-12,
    rb: 1,
    rc: 0.05,
  }),
  bjtPreset("MJ2955", "60 V 15 A, power", {
    hfe: 40,
    vbe: 0.95,
    ic: 4,
    icMax: 15,
    ft: 2.5e6,
    cob: 400e-12,
    rb: 0.5,
    rc: 0.03,
    re: 0.01,
  }),
];

export const POPULAR_NMOS: ModelPreset[] = [
  mosPreset("IRFZ44N", "55 V 49 A, 17.5 mΩ", {
    vth: 3,
    rds: 17.5e-3,
    vgs: 10,
    ciss: 1470e-12,
    coss: 360e-12,
    crss: 88e-12,
  }),
  mosPreset("IRLZ44N", "55 V 47 A, logic level, 25 mΩ at 5 V", {
    vth: 1.5,
    rds: 25e-3,
    vgs: 5,
    ciss: 1700e-12,
    coss: 400e-12,
    crss: 150e-12,
  }),
  mosPreset("IRF3710", "100 V 57 A, 23 mΩ", {
    vth: 3,
    rds: 23e-3,
    vgs: 10,
    ciss: 3130e-12,
    coss: 410e-12,
    crss: 72e-12,
  }),
  mosPreset("IRF1010E", "60 V 84 A, 12 mΩ", {
    vth: 3,
    rds: 12e-3,
    vgs: 10,
    ciss: 3210e-12,
    coss: 690e-12,
    crss: 130e-12,
  }),
  mosPreset("IRF520N", "100 V 9.7 A, 0.2 Ω", {
    vth: 3,
    rds: 0.2,
    vgs: 10,
    ciss: 330e-12,
    coss: 92e-12,
    crss: 54e-12,
  }),
  mosPreset("IRF630", "200 V 9 A, 0.4 Ω", {
    vth: 3,
    rds: 0.4,
    vgs: 10,
    ciss: 800e-12,
    coss: 240e-12,
    crss: 76e-12,
  }),
  mosPreset("IRFP250N", "200 V 30 A, 75 mΩ", {
    vth: 3,
    rds: 75e-3,
    vgs: 10,
    ciss: 2160e-12,
    coss: 315e-12,
    crss: 83e-12,
  }),
  mosPreset("IRF740", "400 V 10 A, 0.55 Ω", {
    vth: 3,
    rds: 0.55,
    vgs: 10,
    ciss: 1400e-12,
    coss: 330e-12,
    crss: 120e-12,
  }),
  mosPreset("IRF840", "500 V 8 A, 0.85 Ω", {
    vth: 3,
    rds: 0.85,
    vgs: 10,
    ciss: 1300e-12,
    coss: 310e-12,
    crss: 120e-12,
  }),
  mosPreset("IRFP460", "500 V 20 A, 0.27 Ω", {
    vth: 3,
    rds: 0.27,
    vgs: 10,
    ciss: 4200e-12,
    coss: 870e-12,
    crss: 350e-12,
  }),
  mosPreset("AO3400", "30 V 5.7 A SMD, logic level, 33 mΩ at 4.5 V", {
    vth: 1.4,
    rds: 33e-3,
    vgs: 4.5,
    ciss: 630e-12,
    coss: 75e-12,
    crss: 50e-12,
  }),
];

export const POPULAR_PMOS: ModelPreset[] = [
  mosPreset(
    "IRF4905",
    "−55 V −74 A, 20 mΩ",
    { vth: 3, rds: 20e-3, vgs: 10, ciss: 3400e-12, coss: 1400e-12, crss: 640e-12 },
    true,
  ),
  mosPreset(
    "IRF5305",
    "−55 V −31 A, 60 mΩ",
    { vth: 3, rds: 60e-3, vgs: 10, ciss: 1200e-12, coss: 520e-12, crss: 250e-12 },
    true,
  ),
  mosPreset(
    "AO3401",
    "−30 V −4 A SMD, logic level, 60 mΩ at 4.5 V",
    { vth: 0.9, rds: 60e-3, vgs: 4.5, ciss: 650e-12, coss: 90e-12, crss: 60e-12 },
    true,
  ),
];

const opAmpPreset = (name: string, note: string, params: ModelParams): ModelPreset => ({
  name,
  note,
  params,
});

export const POPULAR_OPAMPS: ModelPreset[] = [
  opAmpPreset("LM324", "quad, 1 MHz, 0.5 V/µs, single supply", {
    AOL: 1e5,
    GBW: 1.2e6,
    SR: 0.5e6,
    ROUT: 50,
    RIN: 10e6,
    VDROP: 1.5,
    IQ: 0.2e-3,
  }),
  opAmpPreset("JRC4558", "dual, audio, 3 MHz, 1 V/µs", {
    AOL: 1e5,
    GBW: 3e6,
    SR: 1e6,
    ROUT: 75,
    RIN: 5e6,
    VDROP: 1.5,
    IQ: 1.25e-3,
  }),
  opAmpPreset("TL082", "dual JFET input, 3 MHz, 13 V/µs", {
    AOL: 2e5,
    GBW: 3e6,
    SR: 13e6,
    ROUT: 100,
    RIN: 1e12,
    VDROP: 1.5,
    IQ: 1.4e-3,
  }),
  opAmpPreset("TL071", "JFET input, low noise, 3 MHz, 13 V/µs", {
    AOL: 2e5,
    GBW: 3e6,
    SR: 13e6,
    ROUT: 100,
    RIN: 1e12,
    VDROP: 1.5,
    IQ: 1.4e-3,
  }),
  opAmpPreset("LM833", "dual, audio, 15 MHz, 7 V/µs", {
    AOL: 3e5,
    GBW: 15e6,
    SR: 7e6,
    ROUT: 40,
    RIN: 175e3,
    VDROP: 1.5,
    IQ: 2.5e-3,
  }),
  opAmpPreset("OP07", "precision, 0.6 MHz, 0.3 V/µs", {
    AOL: 4e5,
    GBW: 0.6e6,
    SR: 0.3e6,
    ROUT: 60,
    RIN: 50e6,
    VDROP: 1.5,
    IQ: 2.5e-3,
  }),
  opAmpPreset("CA3140", "MOSFET input, 4.5 MHz, 9 V/µs", {
    AOL: 1e5,
    GBW: 4.5e6,
    SR: 9e6,
    ROUT: 60,
    RIN: 1.5e12,
    VDROP: 1.5,
    IQ: 4e-3,
  }),
  opAmpPreset("MCP6002", "dual, rail-to-rail, 1 MHz, 1.8 V–6 V", {
    AOL: 1.3e5,
    GBW: 1e6,
    SR: 0.6e6,
    ROUT: 100,
    RIN: 1e13,
    VDROP: 0.025,
    IQ: 0.1e-3,
  }),
];

export const POPULAR_COMPARATORS: ModelPreset[] = [
  { name: "LM339", note: "quad, open collector", params: { OC: 1, TD: 300e-9, RON: 60, IQ: 0.2e-3 } },
];

const regulatorPreset = (
  name: string,
  note: string,
  vout: number,
  dropout: number,
  imax: number,
  iq: number,
): ModelPreset => ({
  name,
  note,
  params: { VOUT: vout, DROPOUT: dropout, IMAX: imax, IQ: iq },
});

export const POPULAR_REGULATORS: ModelPreset[] = [
  regulatorPreset("7806", "6 V, 1.5 A", 6, 2, 1.5, 5e-3),
  regulatorPreset("7808", "8 V, 1.5 A", 8, 2, 1.5, 5e-3),
  regulatorPreset("7809", "9 V, 1.5 A", 9, 2, 1.5, 5e-3),
  regulatorPreset("7815", "15 V, 1.5 A", 15, 2, 1.5, 5e-3),
  regulatorPreset("7824", "24 V, 1.5 A", 24, 2, 1.5, 5e-3),
  regulatorPreset("78L05", "5 V, 100 mA", 5, 1.7, 0.1, 3e-3),
  regulatorPreset("AMS1117-5.0", "5 V LDO, 1 A", 5, 1.1, 1, 5e-3),
  regulatorPreset("AMS1117-3.3", "3.3 V LDO, 1 A", 3.3, 1.1, 1, 5e-3),
];
