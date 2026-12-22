/**
 * MAX7219 LED modules (engine chip `max7219`): 1–8 cascaded 8×8 dot-matrix
 * modules (the common FC-16 board, 32 × 32 mm each) or 8-digit 7-segment
 * boards (82 × 15 mm each), drawn as outlines at true scale (0.1" = 20). The
 * header layout depends on "Module wiring" (dot matrices only):
 *
 * - Generic (LedControl order, default): input header VCC GND DIN CS CLK
 *   on the left (VCC at the top), output header VCC GND DOUT CS CLK on the
 *   right, the chip nearest DIN leftmost; digit register d is row d from the
 *   top, bit 7 the leftmost dot of its module.
 * - FC-16 module: the common 4-in-1 FC-16 board as MD_MAX72XX's FC-16 page
 *   documents it (its FC16_HW type), drawn in its display orientation:
 *   input header on the right (CLK at the top), output header on the left,
 *   the chip nearest DIN rightmost; rows and bits as above.
 *
 * Both headers have five pins in the same order from top to bottom, so two
 * parts side by side chain pin to pin with straight wires. On the output
 * header VCC, GND, CS and CLK are the input pins of the same name passed
 * through (0 V ties `T<k>`, so currents flow on to the next part and show on
 * both headers); DOUT is the last chip's serial output. Their pin names carry
 * an " OUT" suffix ("VCC OUT"); the drawing names them as the board does.
 *
 * Header pin order (input VCC GND DIN CS CLK, output VCC GND DOUT CS CLK):
 * Last Minute Engineers' MAX7219 guide and MD_MAX72XX's FC-16 page agree,
 * de-facto (the FC-16 output order is from module photos and tutorials).
 * 7-segment boards use the generic layout. A part saved without the setting
 * keeps what it was: generic before pin-layout revision 5, FC-16 at
 * revisions 5–8 (FC-16 was the default then), generic from 9 (`ParamDef.before`);
 * before revision 6 DOUT was a single pin next to the board (see pinoutFix.ts).
 *
 * Supply: with VCC and GND wired (either header) the chip runs from them:
 * thresholds and DOUT's high level follow VCC − GND, and below the
 * datasheet's 4.0 V minimum it is off (blank, DOUT floating, registers back
 * to power-up; the under-voltage behaviour is assumed). Otherwise it runs
 * at the "Supply when VCC is not wired" setting.
 *
 * Assumed: the module's supply draw is a fixed 8 mA (the chip's quiescent
 * current plus a few lit LEDs); LED currents are not modelled.
 */
import type { ShownScreen as Screen } from "@/engine/runner";
import type { Pt } from "@/editor/geometry";
import type { Part } from "@/editor/model";
import { GLYPH, nameDepth, PIN, PinLead, PinName, PinRow, shortName } from "./outline";
import type { PartDef } from "./registry";
import { Upright } from "./upright";

/** Face of a running module. */
const FACE = { fill: "#141414" };

/** Input header, DOUT, then the output header's pass-through pins (indices 6–9 pass 0, 1, 3, 4 through). */
export const MAX7219_PINS = [
  "VCC",
  "GND",
  "DIN",
  "CS",
  "CLK",
  "DOUT",
  "VCC OUT",
  "GND OUT",
  "CS OUT",
  "CLK OUT",
];
/** Input pin each output pass-through pin (6–9) joins. */
const THROUGH = [0, 1, 3, 4];

const UNITS_PER_MM = 20 / 2.54;
/** Board sizes per chip. */
const MATRIX_W = 32 * UNITS_PER_MM;
const SEG_W = 82 * UNITS_PER_MM;
const SEG_H = 15 * UNITS_PER_MM;
/** Modules' left end before revision 6 (generic layout), right of the input header. */
const X0 = 60;
/** Left-hand pin names (the longest is four characters), in a strip left of the modules. */
const LEFT_NAMES = ["VCC", "GND", "DOUT", "CS", "CLK"];

export const LAYOUTS = [
  { value: 0, label: "8×8 dot matrix" },
  { value: 1, label: "8-digit 7-segment" },
];

/** "Module wiring" choices; generic (0) for new parts (the owner's choice, revision 9). */
export const WIRINGS = [
  { value: 0, label: "Generic (LedControl order, DIN on the left)" },
  { value: 1, label: "FC-16 module (4-in-1, DIN on the right)" },
];

const chipsOf = (p?: Part) => p?.params.modules ?? 4;
const segmentsOf = (p?: Part) => (p?.params.layout ?? 0) >= 0.5;
/** The FC-16 layout: dot matrices whose wiring is FC-16. */
const fc16Of = (p?: Part) => !segmentsOf(p) && (p?.params.wiring ?? 0) >= 0.5;

/** Size of one module. */
const moduleSize = (p?: Part) => (segmentsOf(p) ? [SEG_W, SEG_H] : [MATRIX_W, MATRIX_W]);

/**
 * Modules [x0, x1] and the x of the input and output headers, by screen
 * side (the owner's layout): on the left a slim strip for the pin names
 * between the board edge and the modules; on the right none, the modules
 * reach the board edge and the names sit outside, above the leads. The
 * headers stay on the grid: FC-16's input header (right) where it was
 * before revision 6, generic's (left) at x 0; the other header and the
 * strip take up the rounding. The places were set with 7-unit names
 * (`PLACED_STRIP`) and stay there: the names now fit the strip they get
 * (`leftNameSize`).
 */
function columns(p?: Part) {
  const span = chipsOf(p) * moduleSize(p)[0];
  const strip = PLACED_STRIP;
  if (fc16Of(p)) {
    const input = Math.ceil((X0 + span) / 20) * 20;
    const x0 = input - PIN.lead - span;
    return { modules: [x0, x0 + span], input, output: Math.floor((x0 - strip - PIN.lead) / 20) * 20 };
  }
  const output = Math.ceil((PIN.lead + strip + span + PIN.lead) / 20) * 20;
  return { modules: [output - PIN.lead - span, output - PIN.lead], input: 0, output };
}

/** DOUT's place before revision 6 (part coordinates): FC-16 at x 0, generic the grid step past the modules. */
export function legacyDout(part: Part): Pt {
  return fc16Of(part) ? [0, 0] : [Math.ceil((X0 + chipsOf(part) * moduleSize(part)[0]) / 20) * 20, 0];
}

/** Strip width the header places were set with (revision 6, pin names at 7 units). */
const PLACED_STRIP = nameDepth("left", LEFT_NAMES, 7) + PIN.gap;
/** Clearance kept between the strip's names and the modules (canvas units). */
const NAME_CLEAR = 1;

/**
 * Size of the left header's names: `PIN.name` where the strip holds it (with
 * `PIN.gap` before and `NAME_CLEAR` after), else the largest that fits (only
 * the generic and FC-16 six-digit-module 7-segment boards, 8.75).
 */
function leftNameSize(p?: Part): number {
  const { input, output, modules } = columns(p);
  const space = modules[0] - (Math.min(input, output) + PIN.lead);
  const longest = Math.max(...LEFT_NAMES.map((n) => n.length));
  return Math.min(PIN.name, (space - PIN.gap - NAME_CLEAR) / (longest * GLYPH.advance));
}

/** Modules' outline [x0, y0, x1, y1] of part `p`. */
export function max7219Board(p?: Part): [number, number, number, number] {
  const h = moduleSize(p)[1];
  const [x0, x1] = columns(p).modules;
  return [x0, -h / 2, x1, h / 2];
}

/** Board outline of part `p`: from the left header's lead to the modules' right end. */
export function max7219Bounds(p?: Part): [number, number, number, number] {
  const [, y0, x1, y1] = max7219Board(p);
  const { input, output } = columns(p);
  return [Math.min(input, output) + PIN.lead, y0, x1, y1];
}

/**
 * Pins (`MAX7219_PINS` order): the input header VCC GND DIN CS CLK, DOUT,
 * then the output header's VCC CS GND CLK; each header top to bottom VCC
 * first (generic) or CLK first (FC-16), as the boards have them.
 */
export function max7219Pins(p?: Part): Pt[] {
  const { input, output } = columns(p);
  const ys = fc16Of(p) ? [40, 20, 0, -20, -40] : [-40, -20, 0, 20, 40];
  const at = (x: number, k: number): Pt => [x, ys[k]];
  return [...[0, 1, 2, 3, 4].map((k) => at(input, k)), at(output, 2), ...THROUGH.map((k) => at(output, k))];
}

/**
 * The dots as drawn on dot-matrix part `p`: rows top to bottom, columns
 * left to right (part coordinates, before rotation), from the chips' digit
 * registers (`pixels[d * chips + k]`: digit d of chip k, chip 0 nearest DIN).
 */
export function matrixImage(p: Part | undefined, pixels: ArrayLike<number>): number[][] {
  const n = chipsOf(p);
  const fc16 = fc16Of(p);
  return Array.from({ length: 8 }, (_, r) =>
    Array.from({ length: 8 * n }, (_, x) => {
      const chip = fc16 ? n - 1 - (x >> 3) : x >> 3;
      return (pixels[r * n + chip] >> (7 - (x & 7))) & 1;
    }),
  );
}

export const max7219: PartDef = {
  kind: "max7219",
  label: "MAX7219 LED module",
  prefix: "DS",
  openPins: true,
  pins: max7219Pins,
  pinNames: MAX7219_PINS,
  params: [
    {
      key: "layout",
      name: "Display",
      unit: "",
      default: 0,
      choices: LAYOUTS,
    },
    {
      key: "modules",
      name: "Modules in the chain",
      unit: "",
      default: 4,
      choices: [1, 2, 3, 4, 5, 6, 7, 8].map((value) => ({ value, label: String(value) })),
    },
    { key: "vcc", name: "Supply when VCC is not wired", unit: "V", default: 5, positive: true },
    {
      key: "wiring",
      name: "Module wiring (dot matrix)",
      unit: "",
      default: 0,
      choices: WIRINGS,
      before: [
        { revision: 5, value: 0 },
        { revision: 9, value: 1 },
      ],
    },
  ],
  summary: (part) => `${chipsOf(part)} × ${segmentsOf(part) ? "8 digits" : "8×8"}`,
  toElements: (part, nets, { open }) => {
    const n = (k: number) => (open.includes(k) ? "" : nets[k]);
    // VCC, GND, CS and CLK sit on an internal node; each wired pin of the pair joins it by a 0 V tie.
    const ties: ReturnType<PartDef["toElements"]> = [];
    const node = (k: number) => {
      const ends = [k, 6 + THROUGH.indexOf(k)].filter((q) => n(q));
      for (const q of ends)
        ties.push({
          kind: "voltageSource",
          id: `${part.id}:T${q}`,
          pos: n(q),
          neg: `${part.id}:${k}`,
          volts: 0,
        });
      return ends.length ? `${part.id}:${k}` : "";
    };
    const [vcc, gnd, cs, clk] = THROUGH.map(node);
    const out: ReturnType<PartDef["toElements"]> = [
      {
        kind: "logic",
        id: part.id,
        chip: "max7219",
        pins: [n(2), cs, clk, n(5)],
        model: { MODULES: chipsOf(part), LAYOUT: part.params.layout, VCC: part.params.vcc },
        // VCC and GND both wired: the chip runs from them (off below 4.0 V); else at the setting.
        ...(vcc && gnd ? { power: { vdd: vcc, vss: gnd } } : {}),
      },
      ...ties,
    ];
    if (vcc && gnd)
      out.push({ kind: "resistor", id: `${part.id}:Rsupply`, a: vcc, b: gnd, ohms: part.params.vcc / 8e-3 });
    return out;
  },
  pinCurrents: (part, dev) =>
    MAX7219_PINS.map((_, k) =>
      k === 5 ? (dev[`${part.id}:DOUT`]?.[0] ?? 0) : (dev[`${part.id}:T${k}`]?.[0] ?? 0),
    ),
};

/** 7-segment shapes for one digit, bit 6 A … bit 0 G, in a 40 × 72 cell. */
const SEGMENTS: [number, string][] = [
  [6, "M6 2H34"],
  [5, "M36 4V34"],
  [4, "M36 38V68"],
  [3, "M6 70H34"],
  [2, "M4 38V68"],
  [1, "M4 4V34"],
  [0, "M6 36H34"],
];

/** The module drawing; dots and segments come from the running chip. */
export function Max7219Art({ part, screen }: { part?: Part; screen?: Screen }) {
  const [x0, y0, , y1] = max7219Board(part);
  const n = chipsOf(part);
  const level =
    (screen?.type === "dots" || screen?.type === "segments") && screen.on ? 0.35 + 0.65 * screen.level : 0;
  const lit = "#e5322d";
  // Running: unlit LEDs on a dark face, like the real module; stopped: a quiet outline.
  const live = screen !== undefined;
  const dark = live ? "#3a3a3a" : "currentColor";
  const face = live ? FACE : undefined;
  const pins = max7219Pins(part);
  const [bx0, , bx1] = max7219Bounds(part);
  const names = MAX7219_PINS.map(shortName);
  const left = pins.map((_, k) => k).filter((k) => pins[k][0] < bx0);
  const right = pins.map((_, k) => k).filter((k) => pins[k][0] > bx1);
  // Left: names in the strip inside the edge. Right: no strip, names above the leads outside,
  // `PIN.gap` clear of the edge as names inside a frame are.
  const header = (
    <g>
      <rect x={bx0} y={y0} width={bx1 - bx0} height={y1 - y0} rx={2} strokeWidth={1} fill="var(--surface)" />
      <PinRow
        pins={left.map((k) => pins[k])}
        names={left.map((k) => names[k])}
        side="left"
        size={leftNameSize(part)}
      />
      {right.map((k) => {
        const [x, y] = pins[k];
        return (
          <g key={k}>
            <PinLead at={[x, y]} to={[bx1, y]} />
            <PinName x={bx1 + PIN.gap} y={y - PIN.gap - PIN.name / 2} anchor="start">
              {names[k]}
            </PinName>
          </g>
        );
      })}
    </g>
  );
  if (segmentsOf(part)) {
    const digits = screen?.type === "segments" ? screen.digits : [];
    return (
      <g>
        {header}
        <Upright box={[x0, y0, x0 + n * SEG_W, y1]}>
          {Array.from({ length: n }, (_, k) => {
            const bx = x0 + k * SEG_W;
            return (
              <g key={k}>
                <rect x={bx} y={y0} width={SEG_W} height={SEG_H} rx={3} fill="var(--surface)" style={face} />
                {Array.from({ length: 8 }, (_, d) => {
                  const v = digits[k * 8 + d] ?? 0;
                  // Two 4-digit 0.36" displays, 7.62 mm digit pitch.
                  const dx = bx + 46 + d * 60 + (d >= 4 ? 30 : 0);
                  return (
                    <g
                      key={d}
                      transform={`translate(${dx} ${-36}) skewX(-8)`}
                      strokeWidth={6}
                      strokeLinecap="round"
                    >
                      {SEGMENTS.map(([bit, path]) => {
                        const on = level > 0 && (v >> bit) & 1;
                        return (
                          <path
                            key={bit}
                            d={path}
                            stroke={on ? lit : dark}
                            opacity={on ? level : 0.12}
                            data-lit={on ? "" : undefined}
                          />
                        );
                      })}
                      <circle
                        cx={44}
                        cy={70}
                        r={3.5}
                        stroke="none"
                        fill={level > 0 && v & 0x80 ? lit : dark}
                        opacity={level > 0 && v & 0x80 ? level : 0.12}
                      />
                    </g>
                  );
                })}
              </g>
            );
          })}
        </Upright>
      </g>
    );
  }
  const image = screen?.type === "dots" && level > 0 ? matrixImage(part, screen.pixels) : undefined;
  const pitch = MATRIX_W / 8;
  return (
    <g>
      {header}
      <Upright box={[x0, y0, x0 + n * MATRIX_W, y1]}>
        {Array.from({ length: n }, (_, k) => {
          const bx = x0 + k * MATRIX_W;
          return (
            <g key={k}>
              <rect
                x={bx}
                y={y0}
                width={MATRIX_W}
                height={y1 - y0}
                rx={2}
                fill="var(--surface)"
                style={face}
              />
              {Array.from({ length: 64 }, (_, j) => {
                const [r, c] = [Math.floor(j / 8), j % 8];
                const on = image?.[r][8 * k + c] ?? 0;
                return (
                  <circle
                    key={j}
                    cx={bx + pitch * (c + 0.5)}
                    cy={y0 + pitch * (r + 0.5)}
                    r={pitch * 0.38}
                    stroke="none"
                    fill={on ? lit : dark}
                    opacity={on ? level : 0.1}
                    data-lit={on ? "" : undefined}
                  />
                );
              })}
            </g>
          );
        })}
      </Upright>
    </g>
  );
}
