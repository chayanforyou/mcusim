/** The part waiting to be placed: turning it, and keeping its turn for the next pick of the same part. */
import type { Placing } from "@/parts/registry";
import type { Rot } from "./geometry";

export const samePick = (a: Placing, b: Placing): boolean => a.kind === b.kind && a.model === b.model;

/** A quarter turn, the same step and direction as rotating a placed part. */
export const turned = (p: Placing): Placing => ({ ...p, rot: (((p.rot ?? 0) + 1) % 4) as Rot });

/** A fresh pick from the palette keeps the turn of the last placed part if it is the same part. */
export const withLastTurn = (item: Placing, last: Placing | null): Placing =>
  last && samePick(item, last) && last.rot ? { ...item, rot: last.rot } : item;
