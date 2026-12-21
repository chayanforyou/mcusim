import { describe, expect, it } from "vitest";
import {
  COMMON,
  commonGroup,
  isOpen,
  paletteGroups,
  parseOpenState,
  placeableCount,
  placeableIn,
} from "./palette";
import { CATALOG, COMMON_KINDS } from "./registry";

describe("palette groups", () => {
  it("lists every common kind once, as the catalog's own entry", () => {
    const { items } = commonGroup();
    expect(items.map((i) => i.kind)).toEqual(COMMON_KINDS);
    const all = CATALOG.flatMap((g) => g.items);
    for (const i of items) expect(all).toContain(i);
  });

  it("leads with the common group only when not searching", () => {
    expect(paletteGroups("")[0].category).toBe(COMMON);
    const found = paletteGroups("capacitor");
    expect(found.some((g) => g.category === COMMON)).toBe(false);
    const names = found.flatMap((g) => g.items.map((i) => i.name));
    expect(names.filter((n) => n === "Capacitor")).toHaveLength(1);
  });

  it("searches category keywords too", () => {
    expect(paletteGroups("transistor").map((g) => g.category)).toContain("Semiconductors");
    expect(paletteGroups("zzzz")).toEqual([]);
  });

  it("lists one voltage source, and brings up a waveform when it is searched for", () => {
    const names = (q: string) => paletteGroups(q).flatMap((g) => g.items.map((i) => i.name));
    const sources = (q: string) => names(q).filter((n) => n.toLowerCase().includes("voltage source"));
    expect(sources("")).toEqual(["Voltage source", "Voltage source"]); // common and Sources
    expect(sources("voltage source")).toEqual(["Voltage source"]);
    expect(names("sine")).toContain("Sine voltage source");
    expect(names("square")).toContain("Pulse voltage source");
    expect(names("pwl")).toEqual(["PWL voltage source"]);
  });

  it("counts placeable parts", () => {
    expect(placeableCount()).toBeGreaterThan(COMMON_KINDS.length);
  });

  it("counts each category's placeable parts for its header", () => {
    expect(placeableIn(commonGroup().items)).toBe(COMMON_KINDS.length);
    expect(placeableIn([{ name: "Planned", phase: 9 } as never])).toBe(0);
    const total = paletteGroups("")
      .slice(1)
      .reduce((n, g) => n + placeableIn(g.items), 0);
    expect(total).toBe(placeableCount());
  });
});

describe("open state", () => {
  it("opens only the common group by default", () => {
    expect(isOpen({}, COMMON)).toBe(true);
    expect(isOpen({}, "Passive")).toBe(false);
    expect(isOpen({ Passive: true, [COMMON]: false }, "Passive")).toBe(true);
    expect(isOpen({ Passive: true, [COMMON]: false }, COMMON)).toBe(false);
  });

  it("keeps only well-formed saved entries", () => {
    expect(parseOpenState('{"Passive":true,"Logic":"yes","Common":false}')).toEqual({
      Passive: true,
      Common: false,
    });
    for (const bad of [null, "", "not json", "[true]", "42", "null"]) expect(parseOpenState(bad)).toEqual({});
  });
});
