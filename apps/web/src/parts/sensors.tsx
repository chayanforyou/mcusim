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
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { PartDef } from "./registry";
import type { Slider } from "./slider";
import { elementPins } from "./currents";
import { PIN, PinLead } from "./outline";

/** Lead length of the sensor modules' pins (shared). */
const L = PIN.lead;
/** Leads from pins at x `xs` on y 0 up to a module's bottom edge. */
const Leads = ({ xs }: { xs: number[] }) => (
  <>
    {xs.map((x) => (
      <PinLead key={x} at={[x, 0]} to={[x, -L]} />
    ))}
  </>
);

const MM = 20 / 2.54;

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
const supply = (p: Part, a: string, b: string, amps: number, volts = 5): ElementSpec[] =>
  a && b ? [{ kind: "resistor", id: `${p.id}:Rsupply`, a, b, ohms: volts / amps }] : [];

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
  summary: (p) => `${shown(p.params.temp)} °C`,
  // The output needs the supply: without it the pin floats.
  toElements: (p, [vs, out, gnd], { open }) =>
    open.includes(0) || open.includes(2) || open.includes(1)
      ? []
      : [
          {
            kind: "variable",
            id: p.id,
            a: out,
            b: gnd,
            what: "voltage",
            value: p.params.temp * 0.01,
            rout: 1,
          },
          ...supply(p, vs, gnd, 60e-6),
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
  summary: (p) => `${shown(p.params.temp)} °C`,
  toElements: (p, [a, b]) => [
    {
      kind: "variable",
      id: p.id,
      a,
      b,
      what: "resistor",
      value: p.params.r25 * Math.exp(p.params.beta * (1 / (p.params.temp + 273.15) - 1 / 298.15)),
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
  summary: (p) => `${shown(p.params.lux)} lx`,
  toElements: (p, [a, b]) => [
    {
      kind: "variable",
      id: p.id,
      a,
      b,
      what: "resistor",
      value: Math.min(p.params.rdark, p.params.r10 * (p.params.lux / 10) ** -p.params.gamma),
    },
  ],
};

/** HC-SR04 board: 45 × 20 mm, header VCC, Trig, Echo, Gnd along the bottom edge (Elecfreaks HC-SR04 datasheet). */
const SR_W = 45 * MM;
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
  summary: (p) => `${shown(p.params.cm)} cm`,
  toElements: (p, [vcc, trig, echo, gnd], { open }) => {
    if (open.includes(0) || open.includes(3)) return [];
    const d = `${p.id}:d`;
    return [
      { kind: "logic", id: p.id, chip: "hcsr04", pins: [trig, echo, d], model: {} },
      { kind: "variable", id: `${p.id}:D`, a: d, b: "0", what: "voltage", value: p.params.cm / 100 },
      ...supply(p, vcc, gnd, 15e-3),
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
  summary: (p) => `${isDht22(p) ? "DHT22" : "DHT11"} ${shown(p.params.temp)} °C ${shown(p.params.hum)} %`,
  toElements: (p, [vcc, data, gnd], { open }) => {
    if (open.includes(0) || open.includes(2)) return [];
    const [t, h] = [`${p.id}:t`, `${p.id}:h`];
    return [
      {
        kind: "logic",
        id: p.id,
        chip: isDht22(p) ? "dht22" : "dht11",
        pins: [data || `${p.id}:data`, t, h],
        model: {},
      },
      { kind: "variable", id: `${p.id}:T`, a: t, b: "0", what: "voltage", value: p.params.temp * 0.01 },
      { kind: "variable", id: `${p.id}:H`, a: h, b: "0", what: "voltage", value: p.params.hum * 0.01 },
      ...(data
        ? [{ kind: "resistor", id: `${p.id}:Rpull`, a: vcc, b: data, ohms: 10e3 } as ElementSpec]
        : []),
      ...supply(p, vcc, gnd, 1.5e-3),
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
  summary: (p) => `${solarType(p).title.split(" (")[0]}, ${shown(p.params.sun)} W/m²`,
  toElements: (p, [plus, minus]): ElementSpec[] => {
    const t = solarType(p);
    const j = `${p.id}:j`;
    const n = 1.3 * t.cells;
    const is = t.isc / (Math.exp(t.voc / (n * 0.025852)) - 1);
    return [
      { kind: "variable", id: p.id, a: j, b: minus, what: "current", value: (t.isc * p.params.sun) / 1000 },
      { kind: "diode", id: `${p.id}:D`, anode: j, cathode: minus, model: { IS: is, N: n } },
      { kind: "resistor", id: `${p.id}:Rsh`, a: j, b: minus, ohms: 300 * t.cells },
      { kind: "resistor", id: `${p.id}:Rs`, a: j, b: plus, ohms: 0.01 * t.cells },
    ];
  },
  pinCurrents: elementPins(2, [
    ["Rs", -1, 0],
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
  summary: (p) => `${shown(p.params.lux)} lx`,
  toElements: (p, [a, k]) => [
    { kind: "variable", id: p.id, a, b: k, what: "current", value: p.params.sens * p.params.lux },
    { kind: "diode", id: `${p.id}:D`, anode: a, cathode: k, model: { IS: 2e-9, N: 1.1, CJO: 70e-12 } },
  ],
  // The current through the pins: the junction's minus the photocurrent.
  pinCurrents: (p, dev) => {
    const d = dev[`${p.id}:D`]?.[0];
    const ph = dev[p.id]?.[0];
    if (d === undefined || ph === undefined) return undefined;
    return [d + ph, -(d + ph)];
  },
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
  summary: (p) => (p.params.closed >= 0.5 ? "motion" : "no motion"),
  toElements: (p, [vcc, out, gnd], { open }) =>
    open.includes(0) || open.includes(2)
      ? []
      : [
          ...(open.includes(1)
            ? []
            : [
                {
                  kind: "variable",
                  id: p.id,
                  a: out,
                  b: gnd,
                  what: "voltage",
                  value: p.params.closed >= 0.5 ? 3.3 : 0,
                  rout: 100,
                } as ElementSpec,
              ]),
          ...supply(p, vcc, gnd, 65e-6),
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
  summary: (p) => `${shown(p.params.ppm)} ppm`,
  toElements: (p, [vcc, ao, gnd], { open }) =>
    open.includes(0) || open.includes(2)
      ? []
      : [
          {
            kind: "variable",
            id: p.id,
            a: vcc,
            b: ao || `${p.id}:ao`,
            what: "resistor",
            value: gasResistance(p.params.ppm),
          },
          { kind: "resistor", id: `${p.id}:RL`, a: ao || `${p.id}:ao`, b: gnd, ohms: 10e3 },
          { kind: "resistor", id: `${p.id}:Rheater`, a: vcc, b: gnd, ohms: 5 / 0.15 },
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
  summary: (p) => `${shown(p.params.moisture)} %`,
  toElements: (p, [a, b]) => [
    { kind: "variable", id: p.id, a, b, what: "resistor", value: soilResistance(p.params.moisture) },
  ],
};

/** The drawing of each sensor kind (true scale for the packages and boards). */
export function SensorArt({ kind, part }: { kind: string; part?: Part }) {
  switch (kind) {
    case "lm35": {
      const w = 4.8 * MM;
      return (
        <g>
          <path d="M-20 40V14M0 40V14M20 40V14" />
          <path d={`M${-w / 2} 14V-8A${w / 2} ${w / 2} 0 0 1 ${w / 2} -8V14Z`} className="fill-panel" />
          <text
            x={0}
            y={4}
            textAnchor="middle"
            fontSize={6}
            stroke="none"
            className="fill-current select-none"
          >
            LM35
          </text>
        </g>
      );
    }
    case "ntc":
    case "ldr": {
      const r = (kind === "ntc" ? 5 : 5.1) * MM * 0.5;
      return (
        <g>
          <path d={`M-40 0H${-r}M${r} 0H40`} />
          <circle r={r} className="fill-panel" />
          {kind === "ldr" ? (
            <path
              d={`M${-r * 0.6} ${-r * 0.5}h${r * 0.4}v${r * 0.5}h${r * 0.4}v${r * 0.5}h${r * 0.4}`}
              strokeWidth={1}
            />
          ) : (
            <text y={3} textAnchor="middle" fontSize={7} stroke="none" className="fill-current select-none">
              NTC
            </text>
          )}
        </g>
      );
    }
    case "hcsr04": {
      const [h, eye] = [20 * MM, 8 * MM];
      return (
        <g>
          <Leads xs={[-30, -10, 10, 30]} />
          <rect x={-SR_W / 2} y={-L - h} width={SR_W} height={h} rx={3} className="fill-panel" />
          {[-1, 1].map((k) => (
            <g key={k}>
              <circle cx={k * 13 * MM} cy={-L - h / 2} r={eye} />
              <circle cx={k * 13 * MM} cy={-L - h / 2} r={eye * 0.6} strokeDasharray="2 2" strokeWidth={1} />
            </g>
          ))}
          <text
            x={0}
            y={-20}
            textAnchor="middle"
            fontSize={7}
            stroke="none"
            className="fill-current select-none"
          >
            HC-SR04
          </text>
        </g>
      );
    }
    case "solar":
      return (
        <g>
          <path d="M0 -40V-4M0 4V40M-16 -4H16" />
          <path d="M-9 4H9" strokeWidth={3} />
          <rect x={-22} y={-14} width={44} height={28} rx={2} fill="none" strokeWidth={1} />
          <text x={12} y={-22} fontSize={8} stroke="none" className="fill-current select-none">
            +
          </text>
          <path d="M-34 -34l8 8M-40 -24l10 4M-24 -40l4 10" strokeWidth={1} />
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
      return (
        <g>
          <path d="M-40 0H-12M12 0H40" />
          <path
            d="M-12 -8V14L-9 20L-6 14V-8ZM6 -8V14L9 20L12 14V-8Z"
            className="fill-panel"
            strokeWidth={1}
          />
          <path d="M-14 -8H14" />
        </g>
      );
    // PIR and gas modules: drawn in the style of the HC-SR04 and DHT (leads, board, name).
    case "pir":
      return (
        <g>
          <Leads xs={[-20, 0, 20]} />
          <rect x={-30} y={-L - 46} width={60} height={46} rx={3} className="fill-panel" />
          <path
            d="M-16 -38A16 16 0 0 1 16 -38Z"
            strokeWidth={1}
            style={part && part.params.closed >= 0.5 ? { fill: "var(--go)" } : undefined}
            className="fill-panel"
          />
          <path
            d="M-12 -46l-6 -6M12 -46l6 -6M0 -54v-8"
            strokeWidth={1}
            opacity={part && part.params.closed >= 0.5 ? 1 : 0}
          />
          <text
            x={0}
            y={-22}
            textAnchor="middle"
            fontSize={7}
            stroke="none"
            className="fill-current select-none"
          >
            HC-SR501
          </text>
        </g>
      );
    case "gasSensor":
      return (
        <g>
          <Leads xs={[-20, 0, 20]} />
          <rect x={-30} y={-L - 50} width={60} height={50} rx={3} className="fill-panel" />
          <circle cx={0} cy={-44} r={11} strokeWidth={1} className="fill-panel" />
          <path d="M-7 -44h14M0 -51v14M-5 -49l10 10M5 -49l-10 10" strokeWidth={0.6} />
          <text
            x={0}
            y={-22}
            textAnchor="middle"
            fontSize={7}
            stroke="none"
            className="fill-current select-none"
          >
            MQ-2
          </text>
        </g>
      );
    case "dht": {
      const [w, h] = isDht22(part) ? [15.1 * MM, 25 * MM] : [12 * MM, 15.5 * MM];
      return (
        <g>
          <Leads xs={[-20, 0, 20]} />
          <rect x={-w / 2} y={-L - h} width={w} height={h} rx={2} className="fill-panel" />
          {[0.25, 0.4, 0.55, 0.7].map((f) => (
            <line key={f} x1={-w / 2 + 6} x2={w / 2 - 6} y1={-L - h * f} y2={-L - h * f} strokeWidth={1} />
          ))}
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
      return [-40, -40, 22, 40];
    case "hcsr04":
      return [-SR_W / 2, -L - 20 * MM, SR_W / 2, 0];
    case "dht": {
      const [w, h] = isDht22(part) ? [15.1 * MM, 25 * MM] : [12 * MM, 15.5 * MM];
      return [-w / 2, -L - h, w / 2, 0];
    }
    case "photodiode":
      return [-40, -30, 40, 11];
    case "soilProbe":
      return [-40, -8, 40, 20];
    case "pir":
      return [-30, -62, 30, 0];
    case "gasSensor":
      return [-30, -L - 50, 30, 0];
    default:
      return [-40, -20, 40, 20];
  }
}
