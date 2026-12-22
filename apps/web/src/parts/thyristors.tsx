/**
 * SCRs, TRIACs and DIACs (engine element `thyristor`), each with presets
 * of common parts. Parameter values are datasheet typical values, or the
 * maximum where no typical value is given (IGT, IH): see the engine's
 * `devices::thyristor` for the model.
 */
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { PartDef } from "./registry";

type Kind = "scr" | "triac" | "diac" | "put";
interface Preset {
  name: string;
  title: string;
  model: Record<string, number>;
}

export const THYRISTORS: Record<Kind, Preset[]> = {
  scr: [
    {
      name: "BT151-500R",
      title: "BT151-500R (500 V, 12 A)",
      model: { VDRM: 500, IGT: 2e-3, VGT: 0.6, IH: 7e-3, VT0: 1.06, RT: 0.03 },
    },
    {
      name: "C106D",
      title: "C106D (400 V, 4 A, sensitive gate)",
      model: { VDRM: 400, IGT: 200e-6, VGT: 0.6, IH: 3e-3, VT0: 1.0, RT: 0.12 },
    },
    {
      name: "2N5060",
      title: "2N5060 (30 V, 0.8 A, sensitive gate)",
      model: { VDRM: 30, IGT: 200e-6, VGT: 0.6, IH: 5e-3, VT0: 1.1, RT: 0.3 },
    },
    {
      name: "TYN612",
      title: "TYN612 (600 V, 12 A)",
      model: { VDRM: 600, IGT: 15e-3, VGT: 1.0, IH: 40e-3, VT0: 0.85, RT: 0.03 },
    },
  ],
  triac: [
    {
      name: "BT136-600",
      title: "BT136-600 (600 V, 4 A)",
      model: { VDRM: 600, IGT: 5e-3, VGT: 0.7, IH: 2.2e-3, VT0: 1.0, RT: 0.08 },
    },
    {
      name: "BTA16-600B",
      title: "BTA16-600B (600 V, 16 A)",
      model: { VDRM: 600, IGT: 50e-3, VGT: 1.3, IH: 50e-3, VT0: 0.85, RT: 0.025 },
    },
    {
      name: "MAC97A6",
      title: "MAC97A6 (400 V, 0.6 A, TO-92)",
      model: { VDRM: 400, IGT: 5e-3, VGT: 0.8, IH: 10e-3, VT0: 1.2, RT: 0.8 },
    },
  ],
  put: [
    {
      name: "2N6027",
      title: "2N6027 (40 V, programmable unijunction)",
      model: { VDRM: 40, IGT: 4e-6, VGT: 0.6, IH: 70e-6, VT0: 1.0, RT: 10 },
    },
    {
      name: "2N6028",
      title: "2N6028 (40 V, low peak current)",
      model: { VDRM: 40, IGT: 1e-6, VGT: 0.6, IH: 25e-6, VT0: 1.0, RT: 10 },
    },
  ],
  diac: [
    { name: "DB3", title: "DB3 (32 V)", model: { VBO: 32, DV: 6, IH: 50e-6, VT0: 1, RT: 1 } },
    { name: "DB4", title: "DB4 (40 V)", model: { VBO: 40, DV: 6, IH: 50e-6, VT0: 1, RT: 1 } },
  ],
};

const presetOf = (kind: Kind, part: Part) =>
  THYRISTORS[kind].find((t) => t.name === part.model) ?? THYRISTORS[kind][0];

function thyristor(kind: Kind, label: string, prefix: string): PartDef {
  const gated = kind !== "diac";
  return {
    kind,
    label,
    prefix,
    pins: gated
      ? [
          [-40, 0],
          [40, 0],
          [20, 40],
        ]
      : [
          [-40, 0],
          [40, 0],
        ],
    pinNames:
      kind === "scr" || kind === "put"
        ? ["anode", "cathode", "gate"]
        : gated
          ? ["MT2", "MT1", "gate"]
          : ["A1", "A2"],
    types: THYRISTORS[kind].map(({ name, title }) => ({ name, title })),
    params: [],
    summary: (part) => presetOf(kind, part).name,
    toElements: (part, [a, k, g]): ElementSpec[] => [
      { kind: "thyristor", id: part.id, what: kind, a, k, g: g ?? "", model: presetOf(kind, part).model },
    ],
  };
}

export const scr = thyristor("scr", "SCR (thyristor)", "Q");
export const triac = thyristor("triac", "TRIAC", "Q");
export const diac = thyristor("diac", "DIAC", "D");
/** Programmable unijunction transistor: its gate is on the anode side. */
export const put: PartDef = {
  ...thyristor("put", "PUT (programmable UJT)", "Q"),
  pins: [
    [-40, 0],
    [40, 0],
    [-20, 40],
  ],
};

/** Schematic symbols, leads to ±40 and the gate down to (20, 40). */
export function ThyristorSymbol({ kind }: { kind: string }) {
  const leads = "M-40 0H-12M12 0H40";
  if (kind === "put")
    return (
      <>
        <path d={leads} />
        <path d="M-12 -11L10 0L-12 11Z" className="fill-panel" />
        <path d="M12 -11V11M-8 -9L-20 -20M-20 40V8L-8 -2" />
      </>
    );
  if (kind === "scr")
    return (
      <>
        <path d={leads} />
        <path d="M-12 -11L10 0L-12 11Z" className="fill-panel" />
        <path d="M12 -11V11M10 4L20 14V40" />
      </>
    );
  return (
    <>
      <path d={leads} />
      <path d="M-12 -15V15M12 -15V15" />
      <path d="M-12 -15L12 -7.5L-12 0Z" className="fill-panel" />
      <path d="M12 0L-12 7.5L12 15Z" className="fill-panel" />
      {kind === "triac" && <path d="M12 12L20 20V40" />}
    </>
  );
}
