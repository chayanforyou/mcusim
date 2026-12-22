/**
 * Indicators: buzzer, RGB LED and LED bar graph.
 *
 * - Buzzer, active (with its own oscillator, sounds on DC): a polarity diode
 *   and 140 Ω, so about 30 mA at 5 V; shown sounding from 10 mA forward.
 *   Passive (magnetic, needs a square wave): 16 Ω and 1 mH; shown sounding
 *   while 5 mA or more flows either way. The symbol shows sound waves, and a running circuit is
 *   heard (`lib/buzzerTone.ts`).
 * - RGB LED, common cathode or common anode: three LEDs with the red, green
 *   and blue LED models; the symbol mixes the three colours by brightness.
 * - LED bar graph: ten LEDs of one colour, anodes on the left, cathodes on
 *   the right (as the usual 20-pin DIP bar); unwired segments are left out.
 *
 * Assumed: typical figures (an active 5 V buzzer draws ~30 mA; passive
 * transducers ~16 Ω; an active one whistles at about 2.3 kHz); loudness is not modelled.
 */
import { PIN } from "./outline";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ElementSpec, ModelParams } from "@/engine/protocol";
import { PRESETS } from "./models";
import type { PartDef } from "./registry";
import { SymbolText } from "./upright";

const ledModel = (name: string): ModelParams => PRESETS.led.find((preset) => preset.name === name)!.params;
const ledColor = (name: string) => PRESETS.led.find((preset) => preset.name === name)?.color ?? "#ff3b30";
/** Brightness 0..1 at a forward current (full at 20 mA), as the LED symbol. */
const glow = (i: number | undefined) => (i !== undefined && i > 1e-6 ? Math.min(1, Math.sqrt(i / 20e-3)) : 0);

export const BUZZERS = [
  { name: "active", title: "Active 5 V (sounds on DC, ~30 mA)", on: 10e-3, ohms: 140 },
  { name: "passive", title: "Passive magnetic, 16 Ω (needs a square wave)", on: 5e-3, ohms: 16 },
];
export const buzzerType = (p?: Part) => BUZZERS.find((t) => t.name === p?.model) ?? BUZZERS[0];

/** Polarity diode of the active buzzer. */
const POLARITY: ModelParams = { IS: 1e-12, N: 1.5, RS: 0.5 };

export const buzzer: PartDef = {
  kind: "buzzer",
  label: "Buzzer",
  prefix: "BZ",
  pins: [
    [-40, 0],
    [40, 0],
  ],
  pinNames: ["+", "−"],
  params: [],
  types: BUZZERS.map(({ name, title }) => ({ name, title })),
  summary: (part) => buzzerType(part).name,
  toElements: (part, [plus, minus]): ElementSpec[] => {
    const n = `${part.id}:n`;
    const { name, ohms } = buzzerType(part);
    return name === "passive"
      ? [
          { kind: "resistor", id: `${part.id}:R`, a: plus, b: n, ohms },
          { kind: "inductor", id: `${part.id}:L`, a: n, b: minus, henries: 1e-3 },
        ]
      : [
          { kind: "diode", id: `${part.id}:D`, anode: plus, cathode: n, model: POLARITY },
          { kind: "resistor", id: `${part.id}:R`, a: n, b: minus, ohms },
        ];
  },
  currentElement: "R",
  pinCurrents: (part, dev) => {
    const r = dev[`${part.id}:R`];
    return r ? [r[0], -r[0]] : undefined;
  },
};

/** True if the buzzer sounds with `i` flowing in at its + pin. */
export function sounding(part: Part, i: number | undefined): boolean {
  if (i === undefined) return false;
  const t = buzzerType(part);
  return t.name === "passive" ? Math.abs(i) >= t.on : i >= t.on;
}

/** A half-disc whose curved side takes both leads; the flat side, facing away, gives the sound. */
export function BuzzerSymbol({ on }: { on: boolean }) {
  return (
    <>
      <path d="M-40 0H-10V-15M40 0H10V-15" />
      <path d="M-20 -32A20 20 0 0 0 20 -32Z" className="fill-panel" />
      <path d="M-27 -10h6M-24 -13v6" strokeWidth={1} />
      {on && <path d="M-7 -36a10 10 0 0 1 14 0M-11 -40a16 16 0 0 1 22 0" strokeWidth={1.2} />}
    </>
  );
}

export const RGB_TYPES = [
  { name: "cc", title: "Common cathode" },
  { name: "ca", title: "Common anode" },
];
const commonAnode = (p?: Part) => p?.model === "ca";
const RGB = [
  ["R", "Red"],
  ["G", "Green"],
  ["B", "Blue"],
] as const;

export const rgbLed: PartDef = {
  kind: "rgbLed",
  label: "RGB LED",
  prefix: "LED",
  openPins: true,
  pins: [
    [-40, -20],
    [-40, 0],
    [-40, 20],
    [40, 0],
  ],
  pinNames: (part) => ["R", "G", "B", commonAnode(part) ? "common anode" : "common cathode"],
  params: [],
  types: RGB_TYPES,
  summary: (part) => (commonAnode(part) ? "CA" : "CC"),
  toElements: (part, nets, { open }) => {
    if (open.includes(3)) return [];
    return RGB.flatMap(([pin, color], k): ElementSpec[] => {
      if (open.includes(k)) return [];
      const [anode, cathode] = commonAnode(part) ? [nets[3], nets[k]] : [nets[k], nets[3]];
      return [{ kind: "diode", id: `${part.id}:${pin}`, anode, cathode, model: ledModel(color) }];
    });
  },
  // Pins R, G, B and common; then each colour's forward current, for the symbol.
  pinCurrents: (part, dev) => {
    const fwd = RGB.map(([pin]) => dev[`${part.id}:${pin}`]?.[0] ?? 0);
    const sign = commonAnode(part) ? -1 : 1;
    return [...fwd.map((i) => sign * i), -sign * fwd.reduce((a, b) => a + b, 0), ...fwd];
  },
};

/** Light colour of an RGB LED with these forward currents (null when dark). */
export function rgbMix(fwd: number[]): string | null {
  const g = fwd.map(glow);
  if (Math.max(...g) === 0) return null;
  const hex = RGB.map(([, color]) => ledColor(color));
  const ch = (k: number) =>
    Math.min(
      255,
      Math.round(g.reduce((sum, v, c) => sum + v * parseInt(hex[c].slice(1 + 2 * k, 3 + 2 * k), 16), 0)),
    );
  return `rgb(${ch(0)}, ${ch(1)}, ${ch(2)})`;
}

export function RgbLedSymbol({ fwd }: { fwd?: number[] }) {
  const mix = fwd ? rgbMix(fwd) : null;
  return (
    <>
      <path d="M-40 -20H-22M-40 0H-22M-40 20H-22M22 0H40" />
      <circle r={18} className="fill-panel" style={mix ? { fill: mix } : undefined} />
      <path d="M-10 -9L6 0L-10 9ZM7 -9V9" />
      {["R", "G", "B"].map((c, k) => (
        <SymbolText
          key={c}
          x={-16}
          y={-17 + 20 * k}
          fontSize={PIN.name}
          stroke="none"
          className="fill-[var(--part)] font-mono select-none"
        >
          {c}
        </SymbolText>
      ))}
    </>
  );
}

export const BAR_SEGMENTS = 10;
const barY = (k: number) => -100 + 20 * k;
const BAR_COLORS = ["Red", "Green", "Yellow", "Blue", "White"];

export const ledBar: PartDef = {
  kind: "ledBar",
  label: "LED bar graph (10)",
  prefix: "BAR",
  openPins: true,
  pins: [
    ...Array.from({ length: BAR_SEGMENTS }, (_, k): Pt => [-40, barY(k)]),
    ...Array.from({ length: BAR_SEGMENTS }, (_, k): Pt => [40, barY(k)]),
  ],
  pinNames: [
    ...Array.from({ length: BAR_SEGMENTS }, (_, k) => `A${k + 1}`),
    ...Array.from({ length: BAR_SEGMENTS }, (_, k) => `K${k + 1}`),
  ],
  params: [],
  types: BAR_COLORS.map((c) => ({ name: c, title: `${c} segments` })),
  summary: (part) => part.model ?? BAR_COLORS[0],
  toElements: (part, nets, { open }) =>
    Array.from({ length: BAR_SEGMENTS }, (_, k): ElementSpec[] =>
      open.includes(k) || open.includes(BAR_SEGMENTS + k)
        ? []
        : [
            {
              kind: "diode",
              id: `${part.id}:${k + 1}`,
              anode: nets[k],
              cathode: nets[BAR_SEGMENTS + k],
              model: ledModel(part.model ?? BAR_COLORS[0]),
            },
          ],
    ).flat(),
  pinCurrents: (part, dev) => {
    const i = Array.from({ length: BAR_SEGMENTS }, (_, k) => dev[`${part.id}:${k + 1}`]?.[0] ?? 0);
    return [...i, ...i.map((x) => -x)];
  },
};

export function LedBarSymbol({ part, currents }: { part?: Part; currents?: number[] }) {
  const color = ledColor(part?.model ?? BAR_COLORS[0]);
  return (
    <>
      <path
        d={Array.from({ length: BAR_SEGMENTS }, (_, k) => `M-40 ${barY(k)}H-20M20 ${barY(k)}H40`).join("")}
        strokeWidth={1}
      />
      <rect x={-20} y={-112} width={40} height={204} rx={2} className="fill-panel" />
      {Array.from({ length: BAR_SEGMENTS }, (_, k) => {
        const g = glow(currents?.[k]);
        return (
          <rect
            key={k}
            x={-12}
            y={barY(k) - 6}
            width={24}
            height={12}
            rx={1}
            strokeWidth={1}
            style={g > 0 ? { fill: color, opacity: 0.35 + 0.65 * g } : undefined}
          />
        );
      })}
    </>
  );
}
