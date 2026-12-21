/**
 * How a part faces: turned by `rot` quarter turns, after being mirrored top to bottom if `flip`.
 * The two together give all eight ways a part can face.
 */
import type { PartKind } from "@/parts/registry";
import { rotate, type Pt, type Rot } from "./geometry";
import type { NameSide } from "./model";

export interface Facing {
  rot: Rot;
  flip?: boolean;
}

/** Where a point of a part's own drawing lands around its origin, for the way the part faces. */
export const orient = ({ rot, flip }: Facing, [x, y]: Pt): Pt => rotate(flip ? [x, -y] : [x, y], rot);

/** The SVG transform that does the same as `orient`. */
export const orientTransform = ({ rot, flip }: Facing) => `rotate(${rot * 90})${flip ? " scale(1 -1)" : ""}`;

/** Left to right, or top to bottom, as seen on the canvas. */
export type FlipAxis = "horizontal" | "vertical";

/** The mirror image of offset `d`. */
export const mirrored = (axis: FlipAxis, [x, y]: Pt): Pt => (axis === "horizontal" ? [-x, y] : [x, -y]);

/** A part (placed, or waiting to be) and the way it faces. */
interface Item {
  kind: PartKind;
  rot?: Rot;
  flip?: boolean;
  nameSide?: NameSide;
}

export type Quarters = 1 | -1;

/** `p` a quarter turn clockwise (1) or counter-clockwise (−1). */
export const turned = <T extends Item>(p: T, by: Quarters = 1): T & { rot: Rot } => ({
  ...p,
  rot: (((p.rot ?? 0) + by + 4) % 4) as Rot,
});

const OPPOSITE: Record<FlipAxis, Partial<Record<NameSide, NameSide>>> = {
  horizontal: { left: "right", right: "left" },
  vertical: { above: "below", below: "above" },
};

/** `p` mirrored, its name moving to the other side with it. A net label's flag only turns: it has no other face. */
export function flipped<T extends Item>(p: T, axis: FlipAxis): T & { rot: Rot } {
  const { flip, ...rest } = p;
  const side = p.nameSide && OPPOSITE[axis][p.nameSide];
  return {
    ...(rest as T),
    rot: (((axis === "horizontal" ? 6 : 4) - (p.rot ?? 0)) % 4) as Rot,
    ...(flip || p.kind === "label" ? {} : { flip: true }),
    ...(side ? { nameSide: side } : {}),
  };
}
