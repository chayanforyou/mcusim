/**
 * Every example's canvas opens with its title, and a short hint only where the
 * example asks for an action that is not obvious. Overlaps of these lines with
 * the circuit are checked in `layout.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { EXAMPLES } from "./index";
import { CAPTION_MAX, HINT_MAX, TITLE } from "./title";

describe("example titles", () => {
  it.each(EXAMPLES.map((e) => [e.id, e] as const))("%s shows its title", (_, e) => {
    const notes = e.build().notes ?? [];
    expect(notes[0]).toMatchObject({ id: "title", text: e.title, size: TITLE.size });
    if (e.hint) expect(notes[1]).toMatchObject({ id: "hint", text: e.hint });
    const caption = notes.filter((n) => n.id.startsWith("caption"));
    expect(caption.map((n) => n.kind === "text" && n.text)).toEqual(e.caption ?? []);
  });

  it("captions are one or two short lines", () => {
    for (const e of EXAMPLES.filter((x) => x.caption)) {
      expect(e.caption!.length, e.id).toBeGreaterThan(0);
      expect(e.caption!.length, e.id).toBeLessThanOrEqual(2);
      expect(
        e.caption!.filter((line) => line.length > CAPTION_MAX),
        e.id,
      ).toEqual([]);
    }
  });

  it("hints are short and only on a minority of examples", () => {
    const hinted = EXAMPLES.filter((e) => e.hint);
    expect(hinted.filter((e) => e.hint!.length > HINT_MAX).map((e) => e.id)).toEqual([]);
    expect(hinted.length).toBeLessThan(EXAMPLES.length / 4);
  });
});
