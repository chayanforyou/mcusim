/**
 * Character LCD module (HD44780, 16×2 / 20×4) as a compact schematic outline:
 * the 16 pins in a row at one grid step along the bottom (pin 1 at the part's
 * origin), short leads up to the frame, the pin names along its bottom edge
 * and the display window above them. Characters come from the running controller and are
 * scaled to the window. Canvas units (one grid step = 20).
 */
import type { ShownScreen as Screen, TextScreen } from "@/engine/runner";
import { Frame, nameDepth, PIN, PinRow, Window, type Box } from "./outline";
import { SymbolText, Upright } from "./upright";

/** Module pins, header order (pin 1 first; as Newhaven NHD-0216K1Z). */
export const LCD_PINS = [
  "VSS",
  "VDD",
  "V0",
  "RS",
  "RW",
  "E",
  "D0",
  "D1",
  "D2",
  "D3",
  "D4",
  "D5",
  "D6",
  "D7",
  "A",
  "K",
];

/** Glass colours (unlit, backlit) and the dark character ink: device colours in both themes. */
const GLASS = "#8aa33c";
const GLASS_LIT = "#a6d23f";
const INK = "#16230b";

/** The pin row spans x 0 to 300; the frame ends one lead above it. */
const SPAN = 20 * 15;
const EDGE = -PIN.lead;
/** Border around the window, also kept clear between the window and the pin names. */
const BEZEL = 18;
/** Window bottom, above the pin names, and its padding around the characters. */
const WINDOW_BOTTOM = EDGE - nameDepth("bottom", LCD_PINS) - BEZEL;
const PAD = 4;

export interface LcdLayout {
  board: Box;
  view: Box;
  /** Top-left of the first character cell. */
  text: [number, number];
  /** Cell pitch and size. */
  pitch: [number, number];
  cell: [number, number];
}

/**
 * Frame, window and character grid of a `cols` × `rows` module; cells keep
 * the 5 × 8 dot shape. The window spans the pin row and the frame hugs it
 * (a `BEZEL` at the top and sides), as the owner asked.
 */
export function lcdLayout(cols: number, rows: number): LcdLayout {
  const px = (SPAN - 2 * PAD) / (cols - 1 + 0.82);
  const [cw, ch] = [px * 0.82, px * 0.82 * 1.6];
  const py = ch + px * 0.3;
  const [tw, th] = [(cols - 1) * px + cw, (rows - 1) * py + ch];
  const mid = SPAN / 2;
  const top = WINDOW_BOTTOM - th - 2 * PAD;
  const view: Box = [mid - tw / 2 - PAD, top, mid + tw / 2 + PAD, WINDOW_BOTTOM];
  return {
    board: [-BEZEL, top - BEZEL, SPAN + BEZEL, EDGE],
    view,
    text: [mid - tw / 2, top + PAD],
    pitch: [px, py],
    cell: [cw, ch],
  };
}

/** Bounds (x0, y0, x1, y1) of a module, pins included. */
export function lcdBounds(cols: number, rows: number): Box {
  const [x0, y0, x1] = lcdLayout(cols, rows).board;
  return [x0, y0, x1, 0];
}

/** Character ROM codes (A00) outside ASCII that firmware commonly uses. */
const CHARACTER_ROM: Record<number, string> = {
  0x5c: "¥",
  0x7e: "→",
  0x7f: "←",
  0xa5: "·",
  0xdf: "°",
  0xe4: "µ",
  0xf4: "Ω",
  0xff: "█",
};
const glyph = (c: number) => CHARACTER_ROM[c] ?? (c >= 0x20 && c < 0x7e ? String.fromCharCode(c) : "");

export function LcdArt({
  cols,
  rows,
  screen,
  backlight,
}: {
  cols: number;
  rows: number;
  screen?: Screen;
  /** Backlight 0–1. */
  backlight: number;
}) {
  const l = lcdLayout(cols, rows);
  const [px, py] = l.pitch;
  const [cw, ch] = l.cell;
  const text: TextScreen | undefined = screen?.type === "text" ? screen : undefined;
  const live = text !== undefined;
  const on = text?.on ?? false;
  return (
    <g>
      <Frame box={l.board} />
      <PinRow pins={LCD_PINS.map((_, k) => [20 * k, 0])} names={LCD_PINS} side="bottom" />
      {/* While running, the glass shows: yellow-green, brighter with the backlight on. */}
      {live && (
        <rect
          x={l.view[0]}
          y={l.view[1]}
          width={l.view[2] - l.view[0]}
          height={l.view[3] - l.view[1]}
          stroke="none"
          fill={backlight > 0 ? GLASS_LIT : GLASS}
          fillOpacity={backlight > 0 ? 0.75 + 0.25 * backlight : 1}
          data-testid="lcd-glass"
        />
      )}
      <Window box={l.view} />
      <Upright box={l.view}>
        {Array.from({ length: rows }, (_, r) =>
          Array.from({ length: cols }, (_, c) => {
            const x = l.text[0] + c * px;
            const y = l.text[1] + r * py;
            const code = text?.rows[r]?.[c] ?? 0x20;
            const custom = code < 16;
            return (
              <g key={`${r},${c}`} stroke="none" data-testid={r === 0 && c === 0 ? "lcd-cell" : undefined}>
                {on && <rect x={x} y={y} width={cw} height={ch} fill={INK} fillOpacity={0.07} />}
                {on && custom && (
                  <Dots
                    x={x}
                    y={y}
                    w={cw}
                    h={ch}
                    bits={text!.cgram.slice((code & 7) * 8, (code & 7) * 8 + 8)}
                  />
                )}
                {on && !custom && (
                  <SymbolText
                    x={x + cw / 2}
                    y={y + ch / 2}
                    dy={0.35}
                    fontSize={ch * 0.95}
                    textAnchor="middle"
                    fill={INK}
                    className="font-mono select-none"
                  >
                    {glyph(code)}
                  </SymbolText>
                )}
                {on && text?.cursor?.[0] === r && text.cursor[1] === c && (
                  <rect x={x} y={y + ch - 2} width={cw} height={1.5} fill={INK} />
                )}
                {on && text?.blink?.[0] === r && text.blink[1] === c && (
                  <rect x={x} y={y} width={cw} height={ch} fill={INK} fillOpacity={0.6} />
                )}
              </g>
            );
          }),
        )}
      </Upright>
    </g>
  );
}

/** A CGRAM character: 8 rows of 5 dots (bit 4 = left) in a `w` × `h` cell. */
function Dots({ x, y, w: cw, h: ch, bits }: { x: number; y: number; w: number; h: number; bits: number[] }) {
  const [w, h] = [cw / 5, ch / 8];
  return (
    <>
      {bits.flatMap((row, r) =>
        [0, 1, 2, 3, 4].map((c) =>
          (row >> (4 - c)) & 1 ? (
            <rect
              key={`${r},${c}`}
              x={x + c * w + 0.2}
              y={y + r * h + 0.2}
              width={w - 0.4}
              height={h - 0.4}
              fill={INK}
            />
          ) : null,
        ),
      )}
    </>
  );
}
