/**
 * Sensors, each with a slider for what it senses (drag the part while
 * running; the value also stays editable as a parameter). The reading goes
 * into the circuit through a `variable` element, so changing it does not
 * restart the run.
 *
 * - LM35 (TO-92, pins +Vs, Vout, GND as TI SNIS159H): Vout = 10 mV/°C behind
 *   1 Ω; about 60 µA supply current.
 * - NTC thermistor: R = R25·exp(B(1/T − 1/298.15 K)).
 * - LDR (photoresistor): R = R10·(lux / 10)^−γ, at most the dark resistance.
 * - Solar cell / panel: photocurrent Isc·G/1000 (G: sunlight, W/m²) into a
 *   junction of `cells` cells in series (n = 1.3 each, IS from Voc), with
 *   10 mΩ series and 300 Ω shunt resistance per cell.
 * - HC-SR04 ultrasonic ranger and DHT11 / DHT22 modules: digital chips
 *   (`hcsr04`, `dht11`, `dht22`) that read the slider's value from a hidden
 *   analog input; the DHT module has its 10 kΩ data pull-up. Its 3-pin
 *   header + OUT − is one of the common orders (makers differ; the bare
 *   sensor is VDD DATA NC GND per Aosong's DHT11 V1.3 and DHT22 sheets).
 *
 * - Photodiode (BPW34-like): photocurrent `sens`·lux (50 nA/lx) from
 *   cathode to anode inside, in parallel with its junction (2 nA dark
 *   current at −5 V) and 70 pF.
 * - PIR motion module (HC-SR501-like): OUT is 3.3 V behind 100 Ω while
 *   motion is set (click it while running), else 0 V; 65 µA supply current.
 *   The module's own hold time is not modelled: OUT follows the click.
 *   Header GND OUT +Power from the jumper end (MPJA 31227SC), drawn from
 *   the other end; TTL out 3.3 V / 0 V there.
 * - Gas sensor module (MQ-2-like, analog output): the sensing element
 *   Rs = R0·(ppm / 1000)^−0.47 (R0 10 kΩ, at most 9.8·R0 in clean air)
 *   from VCC to AO, a 10 kΩ load from AO to GND, the 150 mA heater as a
 *   resistor. No warm-up, no humidity or temperature effect.
 * - Soil moisture probe: two prongs whose resistance falls from 500 kΩ (dry,
 *   0 %) to 1 kΩ (wet, 100 %) on a log scale.
 *
 * Assumed: typical part values (GL5528 LDR, 10 kΩ B3950 NTC, BPW34, HC-SR501,
 * MQ-2, a bare two-prong probe); supply currents 60 µA (LM35), 15 mA
 * (HC-SR04), 1.5 mA (DHT), 65 µA (PIR), 150 mA (MQ-2 heater) as resistors.
 */
import type { ReactNode } from "react";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { PartDef } from "./registry";
import type { Slider } from "./slider";
import { elementPins } from "./currents";
import { PIN, PinLead } from "./outline";
import { SymbolText } from "./upright";

/** Lead length of the sensor modules' pins (shared). */
const LEAD = PIN.lead;
/** Leads from pins at x `xs` on y 0 up to a module's bottom edge. */
const Leads = ({ xs }: { xs: number[] }) => (
  <>
    {xs.map((x) => (
      <PinLead key={x} at={[x, 0]} to={[x, -LEAD]} />
    ))}
  </>
);

const UNITS_PER_MM = 20 / 2.54;
/** Boards drawn smaller than true scale, so that they do not dwarf the circuit around them. */
const BOARD_MM = 0.6 * UNITS_PER_MM;

/** The part number printed on a sensor. */
const Mark = ({ y, size = 7, children }: { y: number; size?: number; children: string }) => (
  <SymbolText y={y} textAnchor="middle" fontSize={size} stroke="none" className="fill-current select-none">
    {children}
  </SymbolText>
);

/** A small module: its board above three leads, a mounting hole in each upper corner, its name below. */
const MODULE = { w: 64, h: 62, face: -LEAD - 37 };
const Module = ({ name, children }: { name: string; children: ReactNode }) => (
  <g>
    <Leads xs={[-20, 0, 20]} />
    <rect
      x={-MODULE.w / 2}
      y={-LEAD - MODULE.h}
      width={MODULE.w}
      height={MODULE.h}
      rx={4}
      className="fill-panel"
    />
    {[-1, 1].map((k) => (
      <circle key={k} cx={k * 26} cy={-LEAD - MODULE.h + 6} r={2.4} strokeWidth={1} />
    ))}
    <Mark y={-LEAD - 5}>{name}</Mark>
    <g transform={`translate(0 ${MODULE.face})`}>{children}</g>
  </g>
);

/** Chords of a circle of radius `r`, `step` apart both ways: a wire mesh. */
const mesh = (r: number, step: number) =>
  [-2, -1, 0, 1, 2]
    .map((k) => {
      const [d, c] = [k * step, Math.sqrt(r * r - (k * step) ** 2)];
      return `M${-c} ${d}H${c}M${d} ${-c}V${c}`;
    })
    .join("");

/** Radial lines from radius `a` to `b`, `n` of them. */
const spokes = (n: number, a: number, b: number) =>
  Array.from({ length: n }, (_, k) => {
    const [x, y] = [Math.sin((2 * Math.PI * k) / n), Math.cos((2 * Math.PI * k) / n)];
    return `M${x * a} ${y * a}L${x * b} ${y * b}`;
  }).join("");

/** A sensed value as the part's summary shows it: whole numbers from 100 up, else 3 significant digits. */
export const shown = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Number(v.toPrecision(3)).toString());

/** Slider of each sensor kind. */
export const SLIDERS: Record<string, Slider> = {
  lm35: { key: "temp", min: -55, max: 150 },
  ntc: { key: "temp", min: -40, max: 125 },
  ldr: { key: "lux", min: 0.1, max: 100e3, log: true },
  hcsr04: { key: "cm", min: 1, max: 450 },
  dht: { key: "temp", min: -40, max: 80 },
  solar: { key: "sun", min: 0, max: 1200 },
  photodiode: { key: "lux", min: 0.1, max: 100e3, log: true },
  gasSensor: { key: "ppm", min: 10, max: 10e3, log: true },
  soilProbe: { key: "moisture", min: 0, max: 100 },
};

const temp = (def: number) => ({ key: "temp", name: "Temperature", unit: "°C", default: def });
const supply = (part: Part, a: string, b: string, amps: number, volts = 5): ElementSpec[] =>
  a && b ? [{ kind: "resistor", id: `${part.id}:Rsupply`, a, b, ohms: volts / amps }] : [];

// Module `pinCurrents` (`elementPins`) leave out digital bridges (data pins): their currents are tiny.

export const lm35: PartDef = {
  kind: "lm35",
  label: "LM35 temperature sensor",
  prefix: "U",
  openPins: true,
  pins: [
    [-20, 40],
    [0, 40],
    [20, 40],
  ],
  pinNames: ["+Vs", "Vout", "GND"],
  params: [temp(25)],
  interactive: "slider",
  slider: SLIDERS.lm35,
  summary: (part) => `${shown(part.params.temp)} °C`,
  // The output needs the supply: without it the pin floats.
  toElements: (part, [vs, out, gnd], { open }) =>
    open.includes(0) || open.includes(2) || open.includes(1)
      ? []
      : [
          {
            kind: "variable",
            id: part.id,
            a: out,
            b: gnd,
            what: "voltage",
            value: part.params.temp * 0.01,
            rout: 1,
          },
          ...supply(part, vs, gnd, 60e-6),
        ],
  pinCurrents: elementPins(3, [
    ["", 1, 2],
    ["Rsupply", 0, 2],
  ]),
};

export const ntc: PartDef = {
  kind: "ntc",
  label: "NTC thermistor",
  prefix: "TH",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  params: [
    { key: "r25", name: "Resistance at 25 °C", unit: "Ω", default: 10e3, positive: true },
    { key: "beta", name: "B constant", unit: "K", default: 3950, positive: true },
    temp(25),
  ],
  interactive: "slider",
  slider: SLIDERS.ntc,
  summary: (part) => `${shown(part.params.temp)} °C`,
  toElements: (part, [a, b]) => [
    {
      kind: "variable",
      id: part.id,
      a,
      b,
      what: "resistor",
      value: part.params.r25 * Math.exp(part.params.beta * (1 / (part.params.temp + 273.15) - 1 / 298.15)),
    },
  ],
};

export const ldr: PartDef = {
  kind: "ldr",
  label: "LDR (photoresistor)",
  prefix: "LDR",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  params: [
    { key: "r10", name: "Resistance at 10 lux", unit: "Ω", default: 10e3, positive: true },
    { key: "gamma", name: "Gamma", unit: "", default: 0.7, positive: true },
    { key: "rdark", name: "Dark resistance", unit: "Ω", default: 1e6, positive: true },
    { key: "lux", name: "Light", unit: "lx", default: 100, positive: true },
  ],
  interactive: "slider",
  slider: SLIDERS.ldr,
  summary: (part) => `${shown(part.params.lux)} lx`,
  toElements: (part, [a, b]) => [
    {
      kind: "variable",
      id: part.id,
      a,
      b,
      what: "resistor",
      value: Math.min(part.params.rdark, part.params.r10 * (part.params.lux / 10) ** -part.params.gamma),
    },
  ],
};

/** HC-SR04 board: 45 × 20 mm (drawn at `BOARD_MM`), header VCC, Trig, Echo, Gnd along the bottom edge (Elecfreaks HC-SR04 datasheet). */
const SR_W = 45 * BOARD_MM;
const SR_H = 20 * BOARD_MM;
export const hcsr04: PartDef = {
  kind: "hcsr04",
  label: "HC-SR04 ultrasonic sensor",
  prefix: "US",
  openPins: true,
  pins: [0, 1, 2, 3].map((k): Pt => [20 * k - 30, 0]),
  pinNames: ["VCC", "Trig", "Echo", "Gnd"],
  params: [{ key: "cm", name: "Distance to the object", unit: "cm", default: 50, positive: true }],
  interactive: "slider",
  slider: SLIDERS.hcsr04,
  summary: (part) => `${shown(part.params.cm)} cm`,
  toElements: (part, [vcc, trig, echo, gnd], { open }) => {
    if (open.includes(0) || open.includes(3)) return [];
    const d = `${part.id}:d`;
    return [
      {
        kind: "logic",
        id: part.id,
        chip: "hcsr04",
        pins: [trig, echo, d],
        model: {},
        power: { vdd: vcc, vss: gnd },
      },
      { kind: "variable", id: `${part.id}:D`, a: d, b: "0", what: "voltage", value: part.params.cm / 100 },
      ...supply(part, vcc, gnd, 15e-3),
    ];
  },
  pinCurrents: elementPins(4, [["Rsupply", 0, 3]]),
};

export const DHT_TYPES = [
  { name: "dht11", title: "DHT11 (0–50 °C, 20–90 %RH, whole units)" },
  { name: "dht22", title: "DHT22 / AM2302 (−40–80 °C, 0.1 resolution)" },
];
const isDht22 = (p?: Part) => p?.model === "dht22";

export const dht: PartDef = {
  kind: "dht",
  label: "DHT temperature & humidity module",
  prefix: "U",
  openPins: true,
  pins: [
    [-20, 0],
    [0, 0],
    [20, 0],
  ],
  pinNames: ["+ (VCC)", "OUT (DATA)", "− (GND)"],
  types: DHT_TYPES,
  params: [
    temp(25),
    { key: "hum", name: "Relative humidity", unit: "%", default: 50, nonNegative: true, max: 100 },
  ],
  interactive: "slider",
  slider: SLIDERS.dht,
  summary: (part) =>
    `${isDht22(part) ? "DHT22" : "DHT11"} ${shown(part.params.temp)} °C ${shown(part.params.hum)} %`,
  toElements: (part, [vcc, data, gnd], { open }) => {
    if (open.includes(0) || open.includes(2)) return [];
    const [t, h] = [`${part.id}:t`, `${part.id}:h`];
    return [
      {
        kind: "logic",
        id: part.id,
        chip: isDht22(part) ? "dht22" : "dht11",
        pins: [data || `${part.id}:data`, t, h],
        model: {},
        power: { vdd: vcc, vss: gnd },
      },
      { kind: "variable", id: `${part.id}:T`, a: t, b: "0", what: "voltage", value: part.params.temp * 0.01 },
      { kind: "variable", id: `${part.id}:H`, a: h, b: "0", what: "voltage", value: part.params.hum * 0.01 },
      ...(data
        ? [{ kind: "resistor", id: `${part.id}:Rpull`, a: vcc, b: data, ohms: 10e3 } as ElementSpec]
        : []),
      ...supply(part, vcc, gnd, 1.5e-3),
    ];
  },
  pinCurrents: elementPins(3, [
    ["Rpull", 0, 1],
    ["Rsupply", 0, 2],
  ]),
};

export const SOLAR = [
  { name: "panel-6v-2w", title: "6 V 2 W panel (Voc 7.2 V, Isc 0.38 A)", voc: 7.2, isc: 0.38, cells: 12 },
  { name: "panel-5v-1w", title: "5 V 1 W mini panel (Voc 6 V, Isc 0.22 A)", voc: 6, isc: 0.22, cells: 10 },
  {
    name: "panel-18v-20w",
    title: "18 V 20 W panel (Voc 21.6 V, Isc 1.25 A)",
    voc: 21.6,
    isc: 1.25,
    cells: 36,
  },
  { name: "cell", title: "Single cell (Voc 0.6 V, Isc 0.5 A)", voc: 0.6, isc: 0.5, cells: 1 },
];
const solarType = (p?: Part) => SOLAR.find((t) => t.name === p?.model) ?? SOLAR[0];

export const solar: PartDef = {
  kind: "solar",
  label: "Solar cell / panel",
  prefix: "PV",
  pins: [
    [0, -40],
    [0, 40],
  ],
  pinNames: ["+", "−"],
  types: SOLAR.map(({ name, title }) => ({ name, title })),
  params: [{ key: "sun", name: "Sunlight", unit: "W/m²", default: 1000, nonNegative: true }],
  interactive: "slider",
  slider: SLIDERS.solar,
  summary: (part) => `${solarType(part).title.split(" (")[0]}, ${shown(part.params.sun)} W/m²`,
  toElements: (part, [plus, minus]): ElementSpec[] => {
    const t = solarType(part);
    const j = `${part.id}:j`;
    const n = 1.3 * t.cells;
    const is = t.isc / (Math.exp(t.voc / (n * 0.025852)) - 1);
    return [
      {
        kind: "variable",
        id: part.id,
        a: j,
        b: minus,
        what: "current",
        value: (t.isc * part.params.sun) / 1000,
      },
      { kind: "diode", id: `${part.id}:D`, anode: j, cathode: minus, model: { IS: is, N: n } },
      { kind: "resistor", id: `${part.id}:Rsh`, a: j, b: minus, ohms: 300 * t.cells },
      { kind: "resistor", id: `${part.id}:Rs`, a: plus, b: j, ohms: 0.01 * t.cells },
    ];
  },
  currentElement: "Rs",
  pinCurrents: elementPins(2, [
    ["Rs", 0, -1],
    ["", -1, 1],
    ["D", -1, 1],
    ["Rsh", -1, 1],
  ]),
};

export const photodiode: PartDef = {
  kind: "photodiode",
  label: "Photodiode",
  prefix: "D",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  pinNames: ["anode", "cathode"],
  params: [
    { key: "sens", name: "Sensitivity", unit: "A/lx", default: 50e-9, positive: true },
    { key: "lux", name: "Light", unit: "lx", default: 100, nonNegative: true },
  ],
  interactive: "slider",
  slider: SLIDERS.photodiode,
  summary: (part) => `${shown(part.params.lux)} lx`,
  // A 0 V source in series carries the pins' current: the junction's minus the photocurrent.
  toElements: (part, [a, k]) => {
    const s = `${part.id}:s`;
    return [
      { kind: "voltageSource", id: `${part.id}:I`, pos: a, neg: s, volts: 0 },
      {
        kind: "variable",
        id: part.id,
        a: s,
        b: k,
        what: "current",
        value: part.params.sens * part.params.lux,
      },
      { kind: "diode", id: `${part.id}:D`, anode: s, cathode: k, model: { IS: 2e-9, N: 1.1, CJO: 70e-12 } },
    ];
  },
  currentElement: "I",
  pinCurrents: elementPins(2, [
    ["I", 0, -1],
    ["", -1, 1],
    ["D", -1, 1],
  ]),
};

export const pir: PartDef = {
  kind: "pir",
  label: "PIR motion sensor",
  prefix: "U",
  openPins: true,
  pins: [
    [-20, 0],
    [0, 0],
    [20, 0],
  ],
  pinNames: ["VCC", "OUT", "GND"],
  params: [
    {
      key: "closed",
      name: "Motion",
      unit: "",
      default: 0,
      choices: [
        { value: 0, label: "None" },
        { value: 1, label: "Detected" },
      ],
    },
  ],
  interactive: "toggle",
  summary: (part) => (part.params.closed >= 0.5 ? "motion" : "no motion"),
  toElements: (part, [vcc, out, gnd], { open }) =>
    open.includes(0) || open.includes(2)
      ? []
      : [
          ...(open.includes(1)
            ? []
            : [
                {
                  kind: "variable",
                  id: part.id,
                  a: out,
                  b: gnd,
                  what: "voltage",
                  value: part.params.closed >= 0.5 ? 3.3 : 0,
                  rout: 100,
                } as ElementSpec,
              ]),
          ...supply(part, vcc, gnd, 65e-6),
        ],
  pinCurrents: elementPins(3, [
    ["", 1, 2],
    ["Rsupply", 0, 2],
  ]),
};

export const gasSensor: PartDef = {
  kind: "gasSensor",
  label: "Gas sensor module (MQ-2)",
  prefix: "U",
  openPins: true,
  pins: [
    [-20, 0],
    [0, 0],
    [20, 0],
  ],
  pinNames: ["VCC", "AO", "GND"],
  params: [{ key: "ppm", name: "Gas concentration", unit: "ppm", default: 100, positive: true }],
  interactive: "slider",
  slider: SLIDERS.gasSensor,
  summary: (part) => `${shown(part.params.ppm)} ppm`,
  toElements: (part, [vcc, ao, gnd], { open }) =>
    open.includes(0) || open.includes(2)
      ? []
      : [
          {
            kind: "variable",
            id: part.id,
            a: vcc,
            b: ao || `${part.id}:ao`,
            what: "resistor",
            value: gasResistance(part.params.ppm),
          },
          { kind: "resistor", id: `${part.id}:RL`, a: ao || `${part.id}:ao`, b: gnd, ohms: 10e3 },
          { kind: "resistor", id: `${part.id}:Rheater`, a: vcc, b: gnd, ohms: 5 / 0.15 },
        ],
  pinCurrents: elementPins(3, [
    ["", 0, 1],
    ["RL", 1, 2],
    ["Rheater", 0, 2],
  ]),
};

/** Sensing element resistance (Ω) of the gas sensor at `ppm`. */
export const gasResistance = (ppm: number) => 10e3 * Math.min(9.8, (Math.max(ppm, 1e-3) / 1000) ** -0.47);

/** Probe resistance (Ω) at `moisture` % (0 dry … 100 wet). */
export const soilResistance = (moisture: number) =>
  500e3 * (1e3 / 500e3) ** (Math.min(100, Math.max(0, moisture)) / 100);

export const soilProbe: PartDef = {
  kind: "soilProbe",
  label: "Soil moisture probe",
  prefix: "SP",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  params: [{ key: "moisture", name: "Moisture", unit: "%", default: 50, nonNegative: true, max: 100 }],
  interactive: "slider",
  slider: SLIDERS.soilProbe,
  summary: (part) => `${shown(part.params.moisture)} %`,
  toElements: (part, [a, b]) => [
    { kind: "variable", id: part.id, a, b, what: "resistor", value: soilResistance(part.params.moisture) },
  ],
};

/** DHT body width and height on the canvas. */
const dhtSize = (part?: Part) => (isDht22(part) ? [15.1, 25] : [12, 15.5]).map((mm) => mm * BOARD_MM);

/** The drawing of each sensor kind. */
export function SensorArt({ kind, part }: { kind: string; part?: Part }) {
  switch (kind) {
    case "lm35": {
      const r = 2.4 * UNITS_PER_MM;
      return (
        <g>
          <path d="M-20 40L-10 24V14M0 40V14M20 40L10 24V14" />
          <path d={`M${-r} 14V-8A${r} ${r} 0 0 1 ${r} -8V14Z`} className="fill-panel" />
          {/* The flat face of the TO-92 body. */}
          <path d={`M${-r + 4} 14V-5L${-r + 8} -10H${r - 8}L${r - 4} -5V14`} strokeWidth={1} opacity={0.5} />
          <Mark y={5}>LM35</Mark>
        </g>
      );
    }
    case "ntc":
    case "ldr": {
      const r = 2.55 * UNITS_PER_MM;
      return (
        <g>
          <path d={`M-40 0H${-r}M${r} 0H40`} />
          <circle r={r} className="fill-panel" />
          <circle r={r - 3.5} strokeWidth={1} opacity={0.5} />
          {kind === "ldr" ? (
            // The light-sensitive track winding between the two electrodes.
            <path
              d="M-11 0H-9V-6A1.8 1.8 0 0 1 -5.4 -6V6A1.8 1.8 0 0 0 -1.8 6V-6A1.8 1.8 0 0 1 1.8 -6V6A1.8 1.8 0 0 0 5.4 6V-6A1.8 1.8 0 0 1 9 -6V0H11"
              strokeWidth={1.4}
            />
          ) : (
            <Mark y={3}>NTC</Mark>
          )}
        </g>
      );
    }
    case "hcsr04":
      return (
        <g>
          <Leads xs={[-30, -10, 10, 30]} />
          <rect x={-SR_W / 2} y={-LEAD - SR_H} width={SR_W} height={SR_H} rx={4} className="fill-panel" />
          {[-1, 1].map((k) => (
            <g key={k} transform={`translate(${k * 13 * BOARD_MM} ${-LEAD - SR_H / 2})`}>
              <circle r={8 * BOARD_MM} className="fill-panel" />
              <circle r={6.4 * BOARD_MM} strokeWidth={1} opacity={0.5} />
              <circle r={4.8 * BOARD_MM} strokeDasharray="2 2" strokeWidth={1} />
            </g>
          ))}
          <Mark y={-LEAD - 5}>HC-SR04</Mark>
        </g>
      );
    case "solar":
      // A panel of 3 × 2 cells, each with its contact lines, and the sun on it.
      return (
        <g>
          <path d="M0 -40V-22M0 22V40" />
          <rect x={-30} y={-22} width={60} height={44} rx={2} className="fill-panel" />
          <path d="M-10 -22V22M10 -22V22M-30 0H30" strokeWidth={1} />
          <path d="M-30 -11H30M-30 11H30" strokeWidth={0.8} opacity={0.4} />
          <path d="M6 -31h6M9 -34v6M6 31h6" strokeWidth={1.2} />
          <path d="M-40 -40l9 9M-31 -35v4h-4M-28 -42l7 11M-21 -36v5h-5" strokeWidth={1} />
        </g>
      );
    case "photodiode":
      return (
        <g>
          <path d="M-40 0H-12M12 0H40" />
          <path d="M-12 -11L10 0L-12 11Z" className="fill-panel" />
          <path d="M12 -11V11M-14 -30L-4 -16M-4 -20V-16H-8M-4 -30L6 -16M6 -20V-16H2" strokeWidth={1} />
        </g>
      );
    case "soilProbe":
      // The bare fork: a head with the two pads, two long tinned prongs, and a drop of water.
      return (
        <g>
          <path d="M-40 0H-12M12 0H40" />
          <path
            d="M-18 -8Q-18 -11 -15 -11H15Q18 -11 18 -8V28L12 40L6 28V11H-6V28L-12 40L-18 28Z"
            className="fill-panel"
          />
          <path d="M-12 0V28M12 0V28" strokeWidth={3} opacity={0.4} />
          <circle cx={-12} r={2} className="fill-panel" strokeWidth={1} />
          <circle cx={12} r={2} className="fill-panel" strokeWidth={1} />
          <path d="M0 18Q4.5 24 4.5 27A4.5 4.5 0 0 1 -4.5 27Q-4.5 24 0 18Z" strokeWidth={1} />
        </g>
      );
    case "pir": {
      // The faceted lens; it lights up, with waves beside it, while there is motion.
      const motion = part !== undefined && part.params.closed >= 0.5;
      return (
        <Module name="HC-SR501">
          <circle r={18} className="fill-panel" style={motion ? { fill: "var(--go)" } : undefined} />
          <circle r={12} strokeWidth={1} opacity={0.6} />
          <circle r={5.5} strokeWidth={1} opacity={0.6} />
          <path d={spokes(6, 5.5, 12) + spokes(12, 12, 18)} strokeWidth={1} opacity={0.6} />
          <path
            d="M-22 -8A23.4 23.4 0 0 0 -22 8M22 -8A23.4 23.4 0 0 1 22 8M-26.5 -10A28.3 28.3 0 0 0 -26.5 10M26.5 -10A28.3 28.3 0 0 1 26.5 10"
            strokeWidth={1.2}
            opacity={motion ? 1 : 0}
          />
        </Module>
      );
    }
    case "gasSensor":
      // The steel can and the wire mesh in its opening.
      return (
        <Module name="MQ-2">
          <circle r={19} className="fill-panel" />
          <circle r={14.5} strokeWidth={1.2} />
          <path d={mesh(14.5, 5)} strokeWidth={0.8} opacity={0.6} />
        </Module>
      );
    case "dht": {
      // The slotted front, two columns of openings, above the type name.
      const [w, h] = dhtSize(part);
      const rows = isDht22(part) ? 7 : 4;
      const [x, slot] = [w / 2 - 7, (w - 14 - 5) / 2];
      const top = -LEAD - h + (isDht22(part) ? 18 : 8);
      const pitch = (-LEAD - 16 - top) / rows;
      return (
        <g>
          <Leads xs={[-20, 0, 20]} />
          <rect x={-w / 2} y={-LEAD - h} width={w} height={h} rx={3} className="fill-panel" />
          {isDht22(part) && <circle cy={-LEAD - h + 9} r={4} strokeWidth={1} />}
          {Array.from({ length: rows }, (_, k) =>
            [-x, x - slot].map((sx) => (
              <rect
                key={`${k} ${sx}`}
                x={sx}
                y={top + k * pitch}
                width={slot}
                height={pitch - 4}
                rx={2}
                strokeWidth={1}
              />
            )),
          )}
          <Mark y={-LEAD - 6}>{isDht22(part) ? "DHT22" : "DHT11"}</Mark>
        </g>
      );
    }
    default:
      return null;
  }
}

/** Drawn extent of each sensor kind (its slider is drawn with the part's value, see `PartView`). */
export function sensorBounds(kind: string, part?: Part): [number, number, number, number] {
  switch (kind) {
    case "lm35":
      return [-20, -28, 20, 40];
    case "solar":
      return [-40, -42, 30, 40];
    case "hcsr04":
      return [-SR_W / 2, -LEAD - SR_H, SR_W / 2, 0];
    case "dht": {
      const [w, h] = dhtSize(part);
      return [-w / 2, -LEAD - h, w / 2, 0];
    }
    case "photodiode":
      return [-40, -30, 40, 11];
    case "soilProbe":
      return [-40, -11, 40, 40];
    case "pir":
    case "gasSensor":
      return [-MODULE.w / 2, -LEAD - MODULE.h, MODULE.w / 2, 0];
    default:
      return [-40, -20, 40, 20];
  }
}
