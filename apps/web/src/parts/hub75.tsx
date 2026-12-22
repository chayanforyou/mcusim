/**
 * HUB75 RGB LED matrix panels (engine chip `hub75`), drawn at true scale:
 * the panel is WIDTH × pitch by HEIGHT × pitch, with the 16-pin input header
 * (R1 G1 B1 GND R2 G2 B2 E A B C D CLK LAT OE GND) down its left edge.
 * The picture is each LED's average brightness (see the engine chip).
 *
 * Assumed: the panel's 5 V supply current is not modelled (it is separate
 * from the logic header); unconnected inputs read low (E on panels with
 * fewer rows is tied to GND).
 */
import { useEffect, useRef } from "react";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ShownScreen } from "@/engine/runner";
import { PIN, PinRow } from "./outline";
import type { PartDef } from "./registry";
import { Upright } from "./upright";

const UNITS_PER_MM = 20 / 2.54;

export const HUB75_TYPES = [
  { name: "p4-64x32", title: "P4 64×32 (256 × 128 mm, 1/16 scan)", w: 64, h: 32, pitch: 4 },
  { name: "p3-64x32", title: "P3 64×32 (192 × 96 mm, 1/16 scan)", w: 64, h: 32, pitch: 3 },
  { name: "p5-64x32", title: "P5 64×32 (320 × 160 mm, 1/16 scan)", w: 64, h: 32, pitch: 5 },
  { name: "p6-32x16", title: "P6 32×16 (192 × 96 mm, 1/8 scan)", w: 32, h: 16, pitch: 6 },
  { name: "p2.5-64x64", title: "P2.5 64×64 (160 × 160 mm, 1/32 scan)", w: 64, h: 64, pitch: 2.5 },
];
export const hub75Type = (p?: Part) => HUB75_TYPES.find((t) => t.name === p?.model) ?? HUB75_TYPES[0];

/**
 * IDC-16 input header, pin 1 first (Adafruit's 32x16/32x32 RGB matrix guide).
 * Pin 8 is E on 1/32-scan panels (GND on the others; Adafruit RGB Matrix
 * Bonnet guide); some panels put E on pin 4 instead (hzeller
 * rpi-rgb-led-matrix wiring.md).
 */
const HEADER = [
  "R1",
  "G1",
  "B1",
  "GND",
  "R2",
  "G2",
  "B2",
  "E",
  "A",
  "B",
  "C",
  "D",
  "CLK",
  "LAT",
  "OE",
  "GND ",
];
/** Engine pin order: R1 G1 B1 R2 G2 B2 A B C D E CLK LAT OE, as header indexes. */
const ENGINE = [0, 1, 2, 4, 5, 6, 8, 9, 10, 11, 7, 12, 13, 14];

export function hub75Layout(p?: Part) {
  const t = hub75Type(p);
  const [w, h] = [t.w * t.pitch * UNITS_PER_MM, t.h * t.pitch * UNITS_PER_MM];
  const view: [number, number, number, number] = [40, -h / 2 + 150, 40 + w, h / 2 + 150];
  const board: [number, number, number, number] = [
    PIN.lead,
    Math.min(-10, view[1] - 10),
    view[2] + 10,
    Math.max(320, view[3] + 10),
  ];
  return { view, board };
}

export const hub75: PartDef = {
  kind: "hub75",
  label: "HUB75 RGB LED panel",
  prefix: "LED",
  openPins: true,
  pins: HEADER.map((_, k): Pt => [0, 20 * k]),
  pinNames: HEADER,
  types: HUB75_TYPES.map(({ name, title }) => ({ name, title })),
  params: [],
  summary: (part) => hub75Type(part).title.split(" (")[0],
  toElements: (part, nets, { open }) => {
    const t = hub75Type(part);
    const n = (k: number) => (open.includes(k) ? "0" : nets[k]);
    return [
      { kind: "logic", id: part.id, chip: "hub75", pins: ENGINE.map(n), model: { WIDTH: t.w, HEIGHT: t.h } },
    ];
  },
};

export function Hub75Art({ part, screen }: { part?: Part; screen?: ShownScreen }) {
  const t = hub75Type(part);
  const { view, board } = hub75Layout(part);
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = screen?.type === "frame" ? screen : undefined;
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !frame) return;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height), 0, 0);
  }, [frame, frame?.version]);
  const [x0, y0, x1, y1] = board;
  const [vx0, vy0, vx1, vy1] = view;
  return (
    <g>
      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={4} fill="var(--surface)" />
      <PinRow pins={HEADER.map((_, k): Pt => [0, 20 * k])} names={HEADER.map((n) => n.trim())} side="left" />
      <Upright box={view}>
        <foreignObject x={vx0} y={vy0} width={vx1 - vx0} height={vy1 - vy0}>
          <canvas
            ref={canvas}
            width={t.w}
            height={t.h}
            data-testid={part ? `hub75-${part.id}` : undefined}
            style={{
              width: "100%",
              height: "100%",
              display: "block",
              imageRendering: "pixelated",
              background: "#111",
              visibility: frame ? "visible" : "hidden",
            }}
          />
        </foreignObject>
      </Upright>
    </g>
  );
}
