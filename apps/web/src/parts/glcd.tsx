/**
 * 128 × 64 graphic LCD modules (engine chips `ks0108`, `st7920`) with the
 * common 20-pin header, drawn as the 72 × 40 mm viewing area at true scale
 * (0.1" = 20) above the header, in a thin bezel (`displayLayout`).
 *
 * - KS0108: 8-bit bus, D/I, R/W, E, CS1, CS2 (selected when high; a
 *   parameter flips it for active-low modules), RST.
 * - ST7920: serial mode only (RS = CS, R/W = SID, E = SCLK; PSB tied low on
 *   the board or by the user); graphics mode only.
 *
 * Header orders (pin 1 first) as Winstar WG12864E1-TMI-V#N (KS0108 type;
 * some KS0108 modules put CS1/CS2 elsewhere) and Waveshare LCD12864-ST (ST7920).
 *
 * The controller runs from VDD and VSS (off when either is open or the supply
 * is below its minimum) and its levels follow them.
 *
 * Assumed: 1.5 mA logic supply (VDD to VSS); the backlight is an LED with
 * a 10 Ω series resistor on the board; V0 / VEE (contrast) are 10 kΩ loads.
 */
import { useEffect, useRef } from "react";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { ShownScreen } from "@/engine/runner";
import { displayLayout } from "./displayLayout";
import { PinRow, shortName } from "./outline";
import type { PartDef } from "./registry";
import { supplyPins } from "./supplyPins";
import { Upright } from "./upright";

const UNITS_PER_MM = 20 / 2.54;

const KS_PINS = [
  "VSS",
  "VDD",
  "V0",
  "D/I",
  "R/W",
  "E",
  "DB0",
  "DB1",
  "DB2",
  "DB3",
  "DB4",
  "DB5",
  "DB6",
  "DB7",
  "CS1",
  "CS2",
  "RST",
  "VEE",
  "LED+",
  "LED−",
];
const ST_PINS = [
  "VSS",
  "VDD",
  "V0",
  "RS (CS)",
  "R/W (SID)",
  "E (SCLK)",
  "DB0",
  "DB1",
  "DB2",
  "DB3",
  "DB4",
  "DB5",
  "DB6",
  "DB7",
  "PSB",
  "NC",
  "RST",
  "VOUT",
  "BLA",
  "BLK",
];

export const GLCD_TYPES = [
  { name: "ks0108", title: "KS0108 128×64 (parallel)" },
  { name: "st7920", title: "ST7920 128×64 (serial)" },
];

const isSt = (p?: Part) => p?.model === "st7920";
const pinNames = (p?: Part) => (isSt(p) ? ST_PINS : KS_PINS);

/**
 * Board and viewing area: the 72 × 40 mm screen above the header, the board
 * hugging it (`displayLayout`; the owner's layout for displays, where the
 * snapshot drew the full 93 × 70 mm board with the header on top).
 */
export const glcdLayout = (p?: Part) =>
  displayLayout(
    pinNames(p).map(shortName),
    [72 * UNITS_PER_MM, 40 * UNITS_PER_MM],
    // One grid step of border all round, as the owner asked (TFTs keep the thin bezel).
    { bezel: 18, gap: 18 },
  );

export const glcd: PartDef = {
  kind: "glcd",
  label: "Graphic LCD 128×64",
  prefix: "GLCD",
  openPins: true,
  pins: KS_PINS.map((_, k): Pt => [20 * k, 0]),
  pinNames: (part) => pinNames(part),
  types: GLCD_TYPES,
  params: [
    { key: "vcc", name: "Logic supply", unit: "V", default: 5, positive: true },
    {
      key: "cshigh",
      name: "Chip selects (KS0108)",
      unit: "",
      default: 1,
      choices: [
        { value: 1, label: "Active high" },
        { value: 0, label: "Active low" },
      ],
    },
  ],
  summary: (part) => (isSt(part) ? "ST7920" : "KS0108"),
  toElements: (part, nets, { open }) => {
    const n = (k: number) => (open.includes(k) ? "" : nets[k]);
    const id = (s: string) => `${part.id}:${s}`;
    const st = isSt(part);
    const power = supplyPins(n(1), n(0));
    const out: ElementSpec[] = [
      st
        ? {
            kind: "logic",
            id: part.id,
            chip: "st7920",
            pins: [n(3), n(4), n(5), n(16)],
            model: { VCC: part.params.vcc },
            power,
          }
        : {
            kind: "logic",
            id: part.id,
            chip: "ks0108",
            pins: [n(3), n(4), n(5), ...[6, 7, 8, 9, 10, 11, 12, 13].map(n), n(14), n(15), n(16)],
            model: { VCC: part.params.vcc, CSHIGH: part.params.cshigh },
            power,
          },
    ];
    if (n(0) && n(1))
      out.push({ kind: "resistor", id: id("Rsupply"), a: n(1), b: n(0), ohms: part.params.vcc / 1.5e-3 });
    if (n(0) && n(2)) out.push({ kind: "resistor", id: id("Rcontrast"), a: n(2), b: n(0), ohms: 10e3 });
    if (n(18) && n(19)) {
      out.push(
        { kind: "resistor", id: id("Rbacklight"), a: n(18), b: id("bl"), ohms: 10 },
        {
          kind: "diode",
          id: id("BL"),
          anode: id("bl"),
          cathode: n(19),
          model: { IS: 1.21e-21, N: 2.5, RS: 12, CJO: 20e-12 },
        },
      );
    }
    return out;
  },
  pinCurrents: (part, dev) => {
    const i = dev[`${part.id}:BL`]?.[0] ?? 0;
    const s = dev[`${part.id}:Rsupply`]?.[0] ?? 0;
    return pinNames(part).map((_, k) => (k === 18 ? i : k === 19 ? -i : k === 1 ? s : k === 0 ? -s : 0));
  },
};

/** The module drawing: board, header and the 128 × 64 dots (from the controller). */
export function GlcdArt({
  part,
  screen,
  backlight,
}: {
  part?: Part;
  screen?: ShownScreen;
  backlight: number;
}) {
  const { board, view } = glcdLayout(part);
  const canvas = useRef<HTMLCanvasElement>(null);
  const dots = screen?.type === "dots" ? screen : undefined;
  const lit = Math.min(1, backlight / 20e-3);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(128, 64);
    for (let y = 0; y < 64; y++)
      for (let x = 0; x < 128; x++) {
        const on = dots?.on && (dots.pixels[y * 16 + (x >> 3)] >> (7 - (x & 7))) & 1;
        const k = 4 * (y * 128 + x);
        // Dark blue-grey dots on a yellow-green glass.
        [img.data[k], img.data[k + 1], img.data[k + 2]] = on ? [30, 40, 60] : [150, 180, 60];
        img.data[k + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
  }, [dots]);
  const [x0, y0, x1, y1] = board;
  const [vx0, vy0, vx1, vy1] = view;
  return (
    <g>
      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={6} fill="var(--surface)" />
      <PinRow
        pins={pinNames(part).map((_, k): Pt => [20 * k, 0])}
        names={pinNames(part).map(shortName)}
        side="bottom"
      />
      <rect x={vx0 - 6} y={vy0 - 6} width={vx1 - vx0 + 12} height={vy1 - vy0 + 12} rx={3} strokeWidth={1.2} />
      <Upright box={view}>
        <foreignObject x={vx0} y={vy0} width={vx1 - vx0} height={vy1 - vy0}>
          <canvas
            ref={canvas}
            width={128}
            height={64}
            data-testid={part ? `glcd-${part.id}` : undefined}
            style={{
              width: "100%",
              height: "100%",
              display: "block",
              imageRendering: "pixelated",
              filter: `brightness(${0.55 + 0.45 * lit})`,
              // Blank until the controller has drawn something, like the other displays.
              visibility: dots ? "visible" : "hidden",
            }}
          />
        </foreignObject>
      </Upright>
    </g>
  );
}
