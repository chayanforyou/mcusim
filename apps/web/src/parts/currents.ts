/**
 * Pin currents of parts built from several engine elements. The engine
 * reports each element's terminal currents (into the terminal, in the
 * element's terminal order); a part adds up those that sit on its pins.
 */
import type { Part } from "@/editor/model";

/**
 * `pinCurrents` from a list of `[element id suffix ("" = the part's own id),
 * pin of each terminal in the engine's terminal order...]`, with -1 for a
 * terminal on an internal node. Internal nodes obey KCL, so the pin currents
 * sum to zero unless an element terminal sits on circuit ground (then the
 * part documents that return). Missing elements (pins left open) count zero.
 */
export const elementPins =
  (pins: number, links: [string, ...number[]][]) =>
  (part: Part, dev: Record<string, number[]>): number[] => {
    const out = new Array<number>(pins).fill(0);
    for (const [suffix, ...ends] of links) {
      const i = dev[suffix ? `${part.id}:${suffix}` : part.id];
      if (!i) continue;
      ends.forEach((pin, k) => {
        if (pin >= 0) out[pin] += i[k] ?? 0;
      });
    }
    return out;
  };
