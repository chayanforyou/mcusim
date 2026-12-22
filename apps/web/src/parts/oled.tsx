/**
 * 0.96" 128 × 64 OLED module on I2C (engine chip `ssd1306`), drawn as its
 * 21.74 × 10.86 mm active area at true scale (0.1" = 20) above the 4-pin
 * header GND VCC SCL SDA (the common order, from memory; some boards swap
 * GND and VCC), in the board layout of the other displays (`displayLayout`).
 *
 * The chip runs only with VCC and GND wired (the module's regulator feeds it
 * 3.3 V); the I2C address is 0x3C or 0x3D (the board's SA0 resistor).
 *
 * Assumed: the module draws a fixed 5 mA at 5 V (VCC to GND); the board's
 * 4.7 kΩ pull-ups on SCL and SDA go to VCC (some boards use 10 kΩ, or pull
 * up to the 3.3 V supply); white dots.
 */
import { useEffect, useRef } from "react";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import type { ElementSpec } from "@/engine/protocol";
import type { ShownScreen } from "@/engine/runner";
import { displayLayout } from "./displayLayout";
import { PinRow } from "./outline";
import type { PartDef } from "./registry";
import { supplyPins } from "./supplyPins";
import { Upright } from "./upright";

const UNITS_PER_MM = 20 / 2.54;
const PINS = ["GND", "VCC", "SCL", "SDA"];

/** Board and active area: the screen above the header (`displayLayout`). */
export const oledLayout = () =>
  displayLayout(PINS, [21.74 * UNITS_PER_MM, 10.86 * UNITS_PER_MM], { bezel: 18, gap: 18 });

export const oled: PartDef = {
  kind: "oled",
  label: "OLED 128×64 (I2C)",
  prefix: "OLED",
  openPins: true,
  pins: PINS.map((_, k): Pt => [20 * k, 0]),
  pinNames: () => PINS,
  params: [
    {
      key: "sa0",
      name: "I2C address",
      unit: "",
      default: 0,
      choices: [
        { value: 0, label: "0x3C" },
        { value: 1, label: "0x3D" },
      ],
    },
  ],
  summary: (part) => (part.params.sa0 ? "SSD1306 0x3D" : "SSD1306 0x3C"),
  toElements: (part, nets, { open }) => {
    const n = (k: number) => (open.includes(k) ? "" : nets[k]);
    const [gnd, vcc, scl, sda] = [0, 1, 2, 3].map(n);
    const out: ElementSpec[] = [
      {
        kind: "logic",
        id: part.id,
        chip: "ssd1306",
        pins: [scl, sda],
        model: { SA0: part.params.sa0 },
        power: supplyPins(vcc, gnd),
      },
    ];
    if (vcc && gnd) out.push({ kind: "resistor", id: `${part.id}:Rsupply`, a: vcc, b: gnd, ohms: 5 / 5e-3 });
    if (vcc) {
      for (const [line, net] of [
        ["SCL", scl],
        ["SDA", sda],
      ]) {
        if (net) out.push({ kind: "resistor", id: `${part.id}:R${line}`, a: vcc, b: net, ohms: 4.7e3 });
      }
    }
    return out;
  },
  pinCurrents: (part, dev) => {
    const i = (id: string) => dev[`${part.id}:${id}`]?.[0] ?? 0;
    const [s, scl, sda] = [i("Rsupply"), i("RSCL"), i("RSDA")];
    return [-s, s + scl + sda, -scl, -sda];
  },
};

/** The module drawing: board, header and the 128 × 64 dots (from the controller). */
export function OledArt({ part, screen }: { part?: Part; screen?: ShownScreen }) {
  const { board, view } = oledLayout();
  const canvas = useRef<HTMLCanvasElement>(null);
  const dots = screen?.type === "dots" ? screen : undefined;
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(128, 64);
    const level = dots?.on ? dots.level : 0;
    for (let y = 0; y < 64; y++)
      for (let x = 0; x < 128; x++) {
        const on = (dots?.pixels[y * 16 + (x >> 3)] ?? 0) & (0x80 >> (x & 7));
        const k = 4 * (y * 128 + x);
        // Lit dots glow white on the black panel, dimmer at a low contrast.
        const v = on ? Math.round(40 + 215 * level) : 8;
        [img.data[k], img.data[k + 1], img.data[k + 2]] = [v, v, v];
        img.data[k + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
  }, [dots]);
  const [x0, y0, x1, y1] = board;
  const [vx0, vy0, vx1, vy1] = view;
  return (
    <g>
      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={6} fill="var(--surface)" />
      <PinRow pins={PINS.map((_, k): Pt => [20 * k, 0])} names={PINS} side="bottom" />
      <rect x={vx0 - 6} y={vy0 - 6} width={vx1 - vx0 + 12} height={vy1 - vy0 + 12} rx={3} strokeWidth={1.2} />
      <Upright box={view}>
        <foreignObject x={vx0} y={vy0} width={vx1 - vx0} height={vy1 - vy0}>
          <canvas
            ref={canvas}
            width={128}
            height={64}
            data-testid={part ? `oled-${part.id}` : undefined}
            style={{
              width: "100%",
              height: "100%",
              display: "block",
              imageRendering: "pixelated",
              background: "#080808",
            }}
          />
        </foreignObject>
      </Upright>
    </g>
  );
}
