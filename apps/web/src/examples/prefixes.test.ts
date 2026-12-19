/**
 * Every example part's id starts with its kind's designator prefix from the registry (`R1`,
 * `RL` and `RV1` for resistors alike), so an id never names the wrong kind of part (like `X1` on
 * a capacitor). Accepted besides the prefix: the usual reference letters for the same part (D for
 * an LED, S for a switch, Q for a MOSFET, U for a board) and the kind's own name (`DAC1`).
 */
import { describe, expect, it } from "vitest";
import { PARTS, type PartKind } from "@/parts/registry";
import { BOARD_KINDS } from "@/parts/symbols";
import { EXAMPLES } from "./index";

/** Common alternative letters, by registry prefix. */
const ALIASES: Record<string, string[]> = { LED: ["D"], SW: ["S"], M: ["Q"] };

function fits(id: string, kind: PartKind): boolean {
  const letters = /^[A-Za-z]+/.exec(id)?.[0] ?? "";
  const prefix = PARTS[kind].prefix;
  const also = [...(ALIASES[prefix] ?? []), ...(BOARD_KINDS.includes(kind) ? ["U"] : []), kind.toUpperCase()];
  return letters.startsWith(prefix) || also.includes(letters);
}

describe("example designators", () => {
  it.each(EXAMPLES.map((e) => [e.id, e] as const))("%s ids match their kinds", (_, e) => {
    const wrong = e
      .build()
      .parts.filter((p) => !PARTS[p.kind].netLabel && !PARTS[p.kind].ground)
      .filter((p) => !fits(p.id, p.kind))
      .map((p) => `${p.id} (${p.kind}, prefix ${PARTS[p.kind].prefix})`);
    expect(wrong).toEqual([]);
  });
});
