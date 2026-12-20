import type { Pt } from "@/editor/geometry";
import { MARKED } from "@/parts/symbols";

/**
 * A wire on the canvas. Selected or hovered (`marked`) it is drawn wider in `--selected`
 * (the `marked` class points `--wire` at it) and without its live voltage `tint`.
 */
export function WireLine({
  id,
  a,
  b,
  marked,
  tint,
}: {
  id: string;
  a: Pt;
  b: Pt;
  marked: boolean;
  tint?: string | null;
}) {
  return (
    <line
      data-wire={id}
      x1={a[0]}
      y1={a[1]}
      x2={b[0]}
      y2={b[1]}
      className={marked ? MARKED : undefined}
      stroke="var(--wire)"
      style={tint && !marked ? { stroke: tint } : undefined}
      strokeWidth={marked ? 2.5 : 1.5}
      strokeLinecap="round"
    />
  );
}
