/**
 * Palette and panel icons: every part at one size with one stroke weight.
 * Schematic symbols are drawn from `SymbolBody` at a common scale (text left
 * out, strokes not scaled); chips, boards, displays, instruments and modules,
 * which would shrink to noise, get a simple dedicated glyph instead.
 */
import type { ReactNode } from "react";
import type { Part } from "@/editor/model";
import { defaultParams, pinOffsets, type PartKind } from "./registry";
import { SymbolBody } from "./symbols";

/** Glyphs in a 24 × 24 box. */
const dip = (
  <>
    <rect x={6} y={3} width={12} height={18} rx={1} />
    <path d="M10.5 3a1.5 1.5 0 0 0 3 0M3 7h3M3 12h3M3 17h3M18 7h3M18 12h3M18 17h3" />
  </>
);
const board = (
  <>
    <rect x={2} y={5} width={20} height={14} rx={1.5} />
    <path d="M5 8h14M5 16h14" strokeDasharray="1 2" />
    <rect x={9} y={10} width={6} height={4} />
  </>
);
const charDisplay = (
  <>
    <rect x={2} y={5} width={20} height={11} rx={1} />
    <rect x={4.5} y={7.5} width={15} height={6} />
    <path d="M5 16v3M8 16v3M11 16v3M14 16v3M17 16v3M20 16v2.5" />
  </>
);
const dotGrid = (cols: number, rows: number, w: number, h: number) => {
  const [x0, y0] = [12 - w / 2, 12 - h / 2];
  return (
    <>
      <rect x={x0} y={y0} width={w} height={h} rx={1} />
      {Array.from({ length: cols * rows }, (_, k) => (
        <circle
          key={k}
          cx={x0 + ((k % cols) + 0.5) * (w / cols)}
          cy={y0 + (Math.floor(k / cols) + 0.5) * (h / rows)}
          r={0.6}
          className="fill-current"
          stroke="none"
        />
      ))}
    </>
  );
};
const meter = (inner: ReactNode, leads = "M1 12h3M20 12h3") => (
  <>
    <path d={leads} />
    <rect x={4} y={6} width={16} height={12} rx={1.5} />
    {inner}
  </>
);

const GLYPHS: Partial<Record<PartKind, ReactNode>> = {
  lcd: charDisplay,
  glcd: (
    <>
      <rect x={2} y={4} width={20} height={13} rx={1} />
      <rect x={4.5} y={6.5} width={15} height={8} />
      <path d="M6 12l3-3 3 2 4-4" />
      <path d="M5 17v3M9 17v3M13 17v3M17 17v3" />
    </>
  ),
  tft: (
    <>
      <rect x={6} y={2} width={12} height={17} rx={1} />
      <rect x={8} y={4} width={8} height={11} />
      <path d="M8 19v3M11 19v3M14 19v3M17 19v2" />
    </>
  ),
  max7219: dotGrid(8, 4, 20, 10),
  hub75: dotGrid(8, 4, 20, 12),
  ledMatrix: dotGrid(5, 5, 16, 16),
  sevenSeg: (
    <>
      <rect x={6} y={2} width={12} height={20} rx={1} />
      <path d="M9.5 5.5h5M15 6.5v4.5M15 13v4.5M9.5 18.5h5M9 13v4.5M9 6.5v4.5M9.5 12h5" />
    </>
  ),
  scope: meter(<path d="M6 12c1.5-4 3-4 4 0s2.5 4 4 0 2.5-4 4 0" />, "M1 9h3M1 15h3"),
  logicAnalyzer: meter(<path d="M6 14h2v-4h3v4h3v-4h2v4h2" />, "M1 9h3M1 12h3M1 15h3"),
  funcGen: meter(<path d="M7 12c1.5-4 3-4 4 0s2.5 4 4 0" />, "M12 1v5M12 18v5"),
  freqCounter: meter(<rect x={6.5} y={9} width={11} height={4} />, "M1 12h3"),
  voltmeter: meter(<rect x={6.5} y={9} width={11} height={4} />),
  ammeter: meter(<rect x={6.5} y={9} width={11} height={4} />),
  wattmeter: meter(<rect x={6.5} y={9} width={11} height={4} />, "M1 12h3M20 12h3M12 1v5M12 18v5"),
  terminal: meter(<path d="M7 10l2.5 2L7 14M11 14.5h5" />, "M1 9h3M1 12h3M1 15h3"),
  servo: (
    <>
      <rect x={3} y={7} width={16} height={10} rx={1} />
      <circle cx={14} cy={12} r={2.5} />
      <path d="M14 12l7-3" />
    </>
  ),
  stepper: (
    <>
      <path d="M2 12h3M19 12h3" />
      <circle cx={12} cy={12} r={7} />
      <circle cx={12} cy={12} r={2} />
    </>
  ),
  hcsr04: (
    <>
      <rect x={2} y={6} width={20} height={11} rx={1} />
      <circle cx={7.5} cy={11.5} r={3} />
      <circle cx={16.5} cy={11.5} r={3} />
      <path d="M9 17v3M11 17v3M13 17v3M15 17v3" />
    </>
  ),
  dht: (
    <>
      <rect x={7} y={3} width={10} height={14} rx={1} />
      <path d="M9 6.5h6M9 9h6M9 11.5h6M9 14h6M10 17v4M12 17v4M14 17v4" />
    </>
  ),
  pir: (
    <>
      <rect x={4} y={9} width={16} height={8} rx={1} />
      <path d="M7 9a5 5 0 0 1 10 0M9 17v4M12 17v4M15 17v4" />
    </>
  ),
  gasSensor: (
    <>
      <rect x={4} y={4} width={16} height={13} rx={1} />
      <circle cx={12} cy={10.5} r={4} />
      <path d="M9 17v4M12 17v4M15 17v4" />
    </>
  ),
  relay: (
    <>
      <rect x={3} y={8} width={6} height={8} />
      <path d="M3 9.5l6 5M9 12h4" strokeDasharray="1.5 1.5" />
      <path d="M14 18l6-9M21 6v3M14 18v3" />
    </>
  ),
};
for (const k of [
  "chip",
  "adc",
  "dac",
  "atmega328p",
  "dspic30f2010",
  "dspic30f4013",
  "picmid",
  "tlp250",
  "uln",
  "opto",
  "ssr",
  "patternGen",
  "timer555",
  "subckt",
  "ir2104",
  "ir2110",
  "rtc",
] as PartKind[])
  GLYPHS[k] = dip;
for (const k of [
  "arduinoUno",
  "arduinoNano",
  "arduinoProMini",
  "bluePill",
  "blackPill",
  "nodemcu",
  "d1mini",
  "esp32devkit",
  "esp01",
  "esp01s",
] as PartKind[])
  GLYPHS[k] = board;

/** Half the size of the square a symbol is drawn in: its pins at the common scale, or more. */
function reach(kind: PartKind) {
  const part: Part = { id: "", kind, at: [0, 0], rot: 0, params: defaultParams(kind) };
  const far = Math.max(0, ...pinOffsets(part).flat().map(Math.abs));
  return Math.max(44, far + 4);
}

const ICON = "size-6 shrink-0 text-fg";
/** One stroke weight at icon size whatever the symbol's scale. */
const STROKE = "[&_*]:[vector-effect:non-scaling-stroke] [&_*]:[stroke-width:1.2px] [&_text]:hidden";

/** Small preview of a part for the palette and the properties panel. */
export function SymbolIcon({ kind }: { kind: PartKind }) {
  const glyph = GLYPHS[kind];
  if (glyph) {
    return (
      <svg viewBox="0 0 24 24" className={ICON} aria-hidden>
        <g fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round">
          {glyph}
        </g>
      </svg>
    );
  }
  const r = reach(kind);
  return (
    <svg viewBox={`${-r} ${-r} ${2 * r} ${2 * r}`} className={`${ICON} ${STROKE}`} aria-hidden>
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.2}
        strokeLinecap="round"
        strokeLinejoin="round"
        transform={
          kind === "ground"
            ? "translate(0 -16) scale(1.8)"
            : kind === "power"
              ? "translate(0 11) scale(1.8)"
              : undefined
        }
      >
        {kind === "label" ? <path d="M-30 0L-18 -14H30V14H-18Z" /> : <SymbolBody kind={kind} />}
      </g>
    </svg>
  );
}
