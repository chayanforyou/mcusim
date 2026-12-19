/**
 * Shared pieces of the flat outline style used for modules, boards and
 * displays: a thin frame, short leads from the pins to its edge, and small
 * monospace pin names just inside it. The part's pin rings are drawn by
 * `PartView`, so nothing here draws pins. Canvas units (one grid step = 20).
 */
import type { ReactNode } from "react";
import type { Pt } from "@/editor/geometry";

/** A rectangle as [x0, y0, x1, y1]. */
export type Box = [number, number, number, number];

/**
 * Text sizes in part drawings (canvas units, one pin pitch = 20). Raised for
 * legibility at the owner's request (2026-12-19): designator 12, value 10,
 * pin names and pin numbers 9 (numbers follow the names); the chip type
 * stays 8. Every part reads its sizes from here.
 */
export const TEXT = { id: 12, value: 10, title: 8, pin: 11, number: 11 } as const;

/** Font size of pin names. */
export const PIN_TEXT = TEXT.pin;

/**
 * A connector pin, the same on every part (the owner's rule): the lead from
 * the pin to the body's edge, its stroke, the ring `PartView` draws on a
 * loose pin end, and the pin name's size and its clear gap from the edge it
 * sits inside (or from the lead it sits beside).
 */
export const PIN = {
  lead: 20,
  stroke: 2,
  ring: 3,
  ringStroke: 1.1,
  name: PIN_TEXT,
  gap: 4,
  /** Lead and loose-pin ring colour of chips, modules, displays and boards (dark copper). */
  color: "var(--pin-lead)",
} as const;

/**
 * Monospace glyph metrics, in em, used to estimate where text lands (layout
 * checks, label placement): the advance of the common monospace faces (Menlo,
 * DejaVu Sans Mono, Consolas and Courier are 0.55–0.60 em; bold keeps the
 * advance), ascent to the cap top and descent below the baseline. Estimates,
 * rounded up, not measured from a rendered page.
 */
export const GLYPH = { advance: 0.6, ascent: 0.75, descent: 0.25 } as const;

/**
 * Estimated box [x0, y0, x1, y1] of a text run anchored at (x, y) with its
 * baseline `dy` below y, turned by `turn` degrees (a multiple of 90) about
 * (x, y). `Text` draws with dy = 0.35 em (`OUTLINE_DY`); plain SVG text has 0.
 */
export function textBox(
  x: number,
  y: number,
  text: string,
  size: number,
  {
    anchor = "start",
    turn = 0,
    dy = 0,
  }: { anchor?: "start" | "middle" | "end"; turn?: number; dy?: number } = {},
): Box {
  const w = [...text].length * GLYPH.advance * size;
  const left = anchor === "start" ? 0 : anchor === "middle" ? -w / 2 : -w;
  const corners: Pt[] = [
    [left, dy - GLYPH.ascent * size],
    [left + w, dy + GLYPH.descent * size],
  ];
  const q = (((turn / 90) % 4) + 4) % 4;
  const turned = corners.map(([dx, dy]): Pt => [[dx, -dy, -dx, dy][q], [dy, dx, -dy, -dx][q]]);
  const xs = turned.map((c) => x + c[0]);
  const ys = turned.map((c) => y + c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Baseline offset of `Text`, in em: it centres the glyphs on its y. */
export const OUTLINE_DY = 0.35;

/** The pin name shown on a frame: the first word ("SDI (MOSI)" → "SDI"). */
export const shortName = (name: string) => name.trim().split(" ")[0];

/** Module or board outline. */
export function Frame({ box, r = 1 }: { box: Box; r?: number }) {
  const [x0, y0, x1, y1] = box;
  return (
    <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={r} strokeWidth={2.4} className="fill-panel" />
  );
}

/** A display window inside a frame. */
export function Window({ box, children }: { box: Box; children?: ReactNode }) {
  const [x0, y0, x1, y1] = box;
  return (
    <>
      <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={1} strokeWidth={1} stroke="var(--faint)" />
      {children}
    </>
  );
}

/** Small monospace text in a part drawing (rotates with the part). */
export function Text({
  x,
  y,
  children,
  size = PIN_TEXT,
  anchor = "middle",
  turn,
  tone = "ink",
  bold,
  testId,
  pinName,
}: {
  x: number;
  y: number;
  children: ReactNode;
  size?: number;
  anchor?: "start" | "middle" | "end";
  /** Rotate by this many degrees about (x, y). */
  turn?: number;
  /** Ink for labels, muted for secondary text, part ink for pin names and numbers. */
  tone?: "ink" | "muted" | "part";
  bold?: boolean;
  testId?: string;
  /** Marks a pin name (`PinName`), for the shared-pin checks. */
  pinName?: boolean;
}) {
  const fill = { ink: "fill-current", muted: "fill-muted", part: "fill-[var(--part)]" }[tone];
  return (
    <text
      x={x}
      y={y}
      dy={`${OUTLINE_DY}em`}
      fontSize={size}
      textAnchor={anchor}
      stroke="none"
      transform={turn ? `rotate(${turn} ${x} ${y})` : undefined}
      className={`${fill} font-mono select-none ${bold ? "font-bold" : ""}`}
      data-testid={testId}
      data-pin-name={pinName ? "" : undefined}
    >
      {children}
    </text>
  );
}

/** Which side of the frame a row of pins is on. */
export type Side = "top" | "bottom" | "left" | "right";

/** Clear space kept between neighbouring pin names (canvas units). */
const NAME_SPACE = 2;

/**
 * Largest name size (at most `PIN.name`) at which upright names across a top
 * or bottom row stay `NAME_SPACE` clear of their neighbours.
 */
export function acrossFit(pins: Pt[], names: string[]): number {
  const xs = pins.map((p) => p[0]).sort((a, b) => a - b);
  const step = Math.min(Infinity, ...xs.slice(1).map((x, k) => x - xs[k]));
  const longest = Math.max(...names.map((n) => n.length));
  return Math.min(PIN.name, (step - NAME_SPACE) / (longest * GLYPH.advance));
}

/** Names this long or shorter fit across one grid step on a top or bottom edge. */
const FITS = 4;
/** Names along a top or bottom edge turn to run into the frame when any is longer than `FITS`. */
const turned = (side: Side, names: string[]) =>
  (side === "top" || side === "bottom") && names.some((n) => n.length > FITS);

/** A pin's lead: `PIN.lead` long from the pin at `at` toward `to`. */
export function PinLead({ at: [x, y], to: [tx, ty] }: { at: Pt; to: Pt }) {
  const d = Math.hypot(tx - x, ty - y) || 1;
  const [ex, ey] = [x + ((tx - x) / d) * PIN.lead, y + ((ty - y) / d) * PIN.lead];
  return <line x1={x} y1={y} x2={ex} y2={ey} strokeWidth={PIN.stroke} stroke={PIN.color} data-pin-lead="" />;
}

/** A pin name in the shared style (`PIN.name`, part ink); `size` only where `PIN.name` does not fit. */
export function PinName({
  size = PIN.name,
  ...props
}: {
  x: number;
  y: number;
  children: string;
  anchor?: "start" | "middle" | "end";
  turn?: number;
  size?: number;
}) {
  return <Text {...props} size={size} tone="part" pinName />;
}

/** Edge of the body behind a row of pins on `side` at coordinate `pin` (one lead away). */
export const edgeOf = (side: Side, pin: number) =>
  side === "top" || side === "left" ? pin + PIN.lead : pin - PIN.lead;

/** How far a row's names (at `size`) reach into the frame from its edge, gap included. */
export function nameDepth(side: Side, names: string[], size: number = PIN.name): number {
  const across = side === "top" || side === "bottom";
  if (across && !turned(side, names)) return PIN.gap + size;
  return PIN.gap + Math.max(...names.map((n) => n.length)) * GLYPH.advance * size;
}

/**
 * A row of pins outside one edge of a frame (`side`: the frame's side they
 * are on): a `PIN.lead` lead from each pin to the edge and the pin's name
 * `PIN.gap` inside it. On a top or bottom edge, names longer than four
 * characters turn to run into the frame.
 */
export function PinRow({
  pins,
  names,
  side,
  size = PIN.name,
}: {
  pins: Pt[];
  names: string[];
  side: Side;
  /** Name size, only where `PIN.name` does not fit. */
  size?: number;
}) {
  const across = side === "top" || side === "bottom";
  const turn = turned(side, names);
  if (across && !turn) size = Math.min(size, acrossFit(pins, names));
  // Pins sit on the far side of the edge; names run inward from it.
  const inward = side === "bottom" || side === "right" ? -1 : 1;
  return (
    <>
      {pins.map(([x, y], k) => {
        const edge = across ? y + inward * PIN.lead : x + inward * PIN.lead;
        const at = edge + inward * (PIN.gap + (across && !turn ? size / 2 : 0));
        return (
          <g key={k}>
            <PinLead at={[x, y]} to={across ? [x, edge] : [edge, y]} />
            {across ? (
              <PinName
                x={x}
                y={at}
                anchor={turn ? "start" : "middle"}
                turn={turn ? 90 * inward : undefined}
                size={size}
              >
                {names[k]}
              </PinName>
            ) : (
              <PinName x={at} y={y} anchor={inward > 0 ? "start" : "end"} size={size}>
                {names[k]}
              </PinName>
            )}
          </g>
        );
      })}
    </>
  );
}
