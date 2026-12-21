/** The part waiting to be placed: keeping the way it faces for the next pick of the same part. */
import type { Placing } from "@/parts/registry";

export const samePick = (a: Placing, b: Placing): boolean => a.kind === b.kind && a.model === b.model;

/** A fresh pick from the palette faces the way the last placed part does if it is the same part. */
export const withLastTurn = (item: Placing, last: Placing | null): Placing =>
  last && samePick(item, last)
    ? { ...item, ...(last.rot ? { rot: last.rot } : {}), ...(last.flip ? { flip: true } : {}) }
    : item;
