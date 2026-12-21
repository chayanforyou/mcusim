/**
 * Text, screens and waveforms in a flipped or half-turned part. A flip mirrors the whole drawing and
 * half a turn stands it on its head, so what must be read is set right in place: a text about its own
 * middle, a screen within its own box. Other parts draw exactly what they are given.
 */
import { createContext, useContext, type ReactNode, type SVGProps } from "react";
import type { Facing } from "@/editor/orient";
import type { Box } from "./outline";

const UNTURNED: Facing = { rot: 0 };
/** The way the part being drawn faces. */
const PartFacing = createContext(UNTURNED);

/** Draws `children` as the inside of a part that faces this way. */
export const PartFrame = ({ facing, children }: { facing: Facing; children: ReactNode }) => (
  <PartFacing value={facing}>{children}</PartFacing>
);

/** Whether the part being drawn is flipped. */
export const useFlipped = () => !!useContext(PartFacing).flip;

type Scale = readonly [1 | -1, 1 | -1];

/** The scale (−1 mirrors) that sets something drawn at `turn` degrees right again; null if it reads well. */
function correction({ rot, flip }: Facing, turn = 0): Scale | null {
  const seen = (((90 * rot + (flip ? -turn : turn)) % 360) + 360) % 360;
  // Good: level, or reading up the page.
  const reads = seen === 0 || seen === 270;
  if (flip) return reads ? [1, -1] : [-1, 1];
  return rot === 2 && !reads ? [-1, -1] : null;
}

/** `scale` about (x, y). */
const about = ([sx, sy]: Scale, x: number, y: number) =>
  `translate(${sx < 0 ? 2 * x : 0} ${sy < 0 ? 2 * y : 0}) scale(${sx} ${sy})`;

const SWAPPED = { start: "end", middle: "middle", end: "start" } as const;
/** Middle of a capital above its baseline, in em. */
const MID = 0.35;

interface TextProps extends Omit<SVGProps<SVGTextElement>, "x" | "y" | "dy" | "fontSize" | "textAnchor"> {
  x?: number;
  y?: number;
  /** Baseline offset in em. */
  dy?: number;
  /** Rotate by this many degrees about (x, y). */
  turn?: number;
  fontSize?: number;
  textAnchor?: keyof typeof SWAPPED;
}

/** A `<text>` in a part drawing that stays readable when the part is flipped or stands on its head. */
export function SymbolText({ x = 0, y = 0, dy, turn, textAnchor, ...rest }: TextProps) {
  const fix = correction(useContext(PartFacing), turn);
  const own = turn ? `rotate(${turn} ${x} ${y})` : "";
  let back = "";
  if (fix) {
    const lift = rest.dominantBaseline ? 0 : ((dy ?? 0) - MID) * (rest.fontSize ?? 9);
    back = about(fix, x, y + lift);
    if (fix[0] < 0) textAnchor = SWAPPED[textAnchor ?? "start"];
  }
  return (
    <text
      x={x}
      y={y}
      dy={dy === undefined ? undefined : `${dy}em`}
      textAnchor={textAnchor}
      transform={[own, back].filter(Boolean).join(" ") || undefined}
      {...rest}
    />
  );
}

/** A display's picture or a waveform, filling `box`: never shown mirrored or on its head. */
export function Upright({ box: [x0, y0, x1, y1], children }: { box: Box; children: ReactNode }) {
  const fix = correction(useContext(PartFacing));
  if (!fix) return children;
  return (
    <PartFacing value={UNTURNED}>
      <g transform={about(fix, (x0 + x1) / 2, (y0 + y1) / 2)}>{children}</g>
    </PartFacing>
  );
}
