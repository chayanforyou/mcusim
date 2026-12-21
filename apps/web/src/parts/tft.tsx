/**
 * Colour TFT modules on SPI (engine chips `st7789`, `st7735`, `ili9341`):
 * the 14-pin 2.4" / 2.8" / 3.2" boards (touch pins present but not modelled)
 * and the 8-pin 1.8" ST7735 board, drawn as the screen at true scale
 * (0.1" = 20) above the header, in a thin bezel (`displayLayout`). The interface is 4-wire
 * (DC pin) or 3-wire with 9-bit frames (DC unused).
 *
 * Header orders (pin 1 first) as LCD wiki MSP2807 (14-pin) and MSP1803 (8-pin).
 *
 * Without VCC and GND the module is off; its regulator makes the logic supply,
 * so the "Logic level" setting, not VCC, sets the levels.
 *
 * Assumed: viewing-area sizes from common modules; a 150 Ω supply
 * load between VCC and GND; LED is a 10 kΩ input and the backlight is on
 * above 1 V on it (an open LED pin leaves it dark, as on the real boards);
 * an open RST is pulled high and an open CS low, as with the pins tied.
 */
import { useEffect, useRef } from "react";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ShownScreen } from "@/engine/runner";
import type { ElementSpec } from "@/engine/protocol";
import { displayLayout } from "./displayLayout";
import { PinRow, shortName } from "./outline";
import type { PartDef } from "./registry";
import { supplyPins } from "./supplyPins";
import { Upright } from "./upright";

const MM = 20 / 2.54;

const PINS_14 = [
  "VCC",
  "GND",
  "CS",
  "RESET",
  "DC",
  "SDI (MOSI)",
  "SCK",
  "LED",
  "SDO (MISO)",
  "T_CLK",
  "T_CS",
  "T_DIN",
  "T_DO",
  "T_IRQ",
];
const PINS_8 = ["VCC", "GND", "CS", "RESET", "A0 (DC)", "SDA", "SCK", "LED"];

/** Module types: `part.model`. `view`: the viewing area in mm. */
export const TFT_TYPES = [
  {
    name: "st7789-28",
    title: 'ST7789 2.8" 240×320',
    chip: "st7789",
    w: 240,
    h: 320,
    view: [43.2, 57.6],
  },
  {
    name: "ili9341-28",
    title: 'ILI9341 2.8" 240×320',
    chip: "ili9341",
    w: 240,
    h: 320,
    view: [43.2, 57.6],
  },
  {
    name: "ili9341-24",
    title: 'ILI9341 2.4" 240×320',
    chip: "ili9341",
    w: 240,
    h: 320,
    view: [36.7, 49],
  },
  {
    name: "ili9341-32",
    title: 'ILI9341 3.2" 240×320',
    chip: "ili9341",
    w: 240,
    h: 320,
    view: [48.6, 64.8],
  },
  {
    name: "st7735-18",
    title: 'ST7735 1.8" 128×160',
    chip: "st7735",
    w: 128,
    h: 160,
    view: [28, 35],
  },
];

export const tftType = (p?: Part) => TFT_TYPES.find((t) => t.name === p?.model) ?? TFT_TYPES[0];
const pinNames = (p?: Part) => (tftType(p).chip === "st7735" ? PINS_8 : PINS_14);

/** Header pins along the top edge, pin 1 at the origin. */
export const tftPins = (p?: Part): Pt[] => pinNames(p).map((_, k): Pt => [20 * k, 0]);

/**
 * Board [x0, y0, x1, y1] and viewing area of part `p`: the screen at its true
 * size above the header, the board hugging it (`displayLayout`; the owner's
 * layout for displays, where the snapshot had the header along the top edge
 * of the full-size module board).
 */
export function tftLayout(p?: Part) {
  const [w, h] = tftType(p).view;
  return displayLayout(pinNames(p).map(shortName), [w * MM, h * MM]);
}

const index = (p: Part, ...names: string[]) => pinNames(p).findIndex((n) => names.includes(n));

export const tft: PartDef = {
  kind: "tft",
  label: "TFT display (SPI)",
  prefix: "TFT",
  openPins: true,
  pins: tftPins,
  pinNames: (p) => pinNames(p),
  types: TFT_TYPES.map(({ name, title }) => ({ name, title })),
  params: [
    {
      key: "iface",
      name: "Interface",
      unit: "",
      default: 0,
      choices: [
        { value: 0, label: "4-wire SPI (DC pin)" },
        { value: 1, label: "3-wire SPI (9-bit, no DC)" },
      ],
    },
    // The controller's I/O supply: inputs clamp above it (not 5 V tolerant:
    // ST7735S VIN ≤ VDDI + 0.3 V, VDDI ≤ 3.7 V, Sitronix ST7735S V1.1 §7.1;
    // ILI9341 VIN ≤ VDDI + 0.3 V, VDDI ≤ 3.3 V, ILI9341 DS V1.11 §18). 5 V
    // stands for a module with on-board level shifters (assumed, not a
    // specific board).
    { key: "vcc", name: "Logic level", unit: "V", default: 3.3, positive: true },
  ],
  summary: (p) => tftType(p).title,
  toElements: (p, nets, { open }) => {
    const t = tftType(p);
    const pin = (...names: string[]) => {
      const k = index(p, ...names);
      return open.includes(k) ? "" : nets[k];
    };
    const [vcc, gnd, led] = [pin("VCC"), pin("GND"), pin("LED")];
    const out: ElementSpec[] = [
      {
        kind: "logic",
        id: p.id,
        chip: t.chip,
        pins: [
          pin("CS") || "0",
          pin("SCK"),
          pin("SDI (MOSI)", "SDA"),
          p.params.iface >= 0.5 ? "" : pin("DC", "A0 (DC)"),
          pin("RESET"),
        ],
        model: { WIDTH: t.w, HEIGHT: t.h, IFACE: p.params.iface, VCC: p.params.vcc },
        power: supplyPins(vcc, gnd),
      },
    ];
    if (vcc && gnd) out.push({ kind: "resistor", id: `${p.id}:Rsupply`, a: vcc, b: gnd, ohms: 150 });
    if (led) out.push({ kind: "resistor", id: `${p.id}:Rled`, a: led, b: gnd || "0", ohms: 10e3 });
    return out;
  },
  pinCurrents: (p, dev) => {
    const i = dev[`${p.id}:Rsupply`]?.[0] ?? 0;
    const led = dev[`${p.id}:Rled`]?.[0] ?? 0;
    return pinNames(p).map((n) => (n === "VCC" ? i : n === "GND" ? -i - led : n === "LED" ? led : 0));
  },
};

/** The module drawing; the picture comes from the controller's memory. */
export function TftArt({
  part,
  screen,
  ledCurrent,
}: {
  part?: Part;
  screen?: ShownScreen;
  ledCurrent: number;
}) {
  const { board, view } = tftLayout(part);
  const t = tftType(part);
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = screen?.type === "frame" ? screen : undefined;
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !frame) return;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height), 0, 0);
  }, [frame, frame?.version]);
  // Backlight on above 1 V on LED (0.1 mA into 10 kΩ); without it the panel is nearly black.
  const lit = ledCurrent > 0.1e-3;
  const showing = frame?.on ?? false;
  const [x0, y0, x1, y1] = board;
  const [vx0, vy0, vx1, vy1] = view;
  const names = pinNames(part);
  return (
    <g>
      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={6} fill="var(--surface)" />
      <PinRow pins={tftPins(part)} names={names.map(shortName)} side="bottom" />
      <rect x={vx0 - 6} y={vy0 - 6} width={vx1 - vx0 + 12} height={vy1 - vy0 + 12} rx={3} strokeWidth={1.2} />
      <Upright box={view}>
        <foreignObject x={vx0} y={vy0} width={vx1 - vx0} height={vy1 - vy0}>
          <canvas
            ref={canvas}
            width={t.w}
            height={t.h}
            data-testid={part ? `tft-${part.id}` : undefined}
            data-on={showing && lit ? "" : undefined}
            style={{
              width: "100%",
              height: "100%",
              display: "block",
              imageRendering: "pixelated",
              background: "#000",
              visibility: showing ? "visible" : "hidden",
              filter: `${frame?.invert ? "invert(1) " : ""}brightness(${lit ? 1 : 0.12})`,
            }}
          />
        </foreignObject>
      </Upright>
      {!showing && <rect x={vx0} y={vy0} width={vx1 - vx0} height={vy1 - vy0} fill="#111" stroke="none" />}
    </g>
  );
}
