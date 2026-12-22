/** Pin references in a document: "U1.TX" (a pin's name) or "R1.2" (its number, from 1). */
import { pinNamesOf } from "@/parts/registry";
import type { Part } from "./model";

/** The part and the pin index (from 0) that `ref` names; null when it is no pin of `parts`. */
export function pinOf(parts: readonly Part[], ref: string): { part: Part; pin: number } | null {
  const dot = ref.indexOf(".");
  const part = dot > 0 ? parts.find((part) => part.id === ref.slice(0, dot)) : undefined;
  if (!part) return null;
  const name = ref.slice(dot + 1);
  const pin = /^\d+$/.test(name) ? Number(name) - 1 : (pinNamesOf(part)?.indexOf(name) ?? -1);
  return pin < 0 ? null : { part, pin };
}
