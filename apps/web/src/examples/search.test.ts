/**
 * Search and filters, on a small fixed library (so adding examples never
 * changes these results), plus metadata rules every real example follows.
 */
import { describe, expect, it } from "vitest";
import type { Example } from "./index";
import { CATEGORIES, EXAMPLES, LEVELS } from "./index";
import { Sketch } from "./build";
import {
  categoryCounts,
  filterExamples,
  partCount,
  prepareSearch,
  schematicOf,
  searchExamples,
} from "./search";

const divider = () =>
  new Sketch("divider")
    .add("V1", "dcVoltage", [100, 200])
    .add("R1", "resistor", [220, 120])
    .add("R2", "resistor", [300, 200], { rot: 1 })
    .wire("V1.1", [100, 120], "R1.1")
    .wire("R1.2", [300, 120], "R2.1")
    .wire("V1.2", [100, 280], "R2.2")
    .ground([200, 280])
    .done();
const timer = () => new Sketch("timer").add("U1", "timer555", [400, 260], { model: "NE555" }).done();
const shift = () =>
  new Sketch("shift").add("U1", "chip", [300, 240], { model: "74HC595" }).add("D1", "led", [500, 240]).done();

const fixture = (
  id: string,
  category: Example["category"],
  level: Example["level"],
  text: string,
  build: () => ReturnType<Example["build"]>,
): Example => ({ id, title: id, description: text, category, keywords: "", level, tags: ["x"], build });

const LIB: Example[] = [
  fixture("zener", "Diodes", "basic", "A zener holds 5 V.", divider),
  fixture("blink", "Timers", "basic", "An LED flashes.", timer),
  fixture("chaser", "Sequential", "intermediate", "LEDs fill up one by one.", shift),
  fixture("bridge", "Power", "advanced", "A MOSFET half bridge.", divider),
  fixture("ips", "Microcontrollers", "advanced", "An inverter board with an LCD.", divider),
];
const ids = (q: string) => searchExamples(LIB, q).map((e) => e.id);

describe("searchExamples", () => {
  it("returns everything, in library order, for an empty query, without building anything", () => {
    let builds = 0;
    const lib = LIB.map((e) => ({ ...e, build: () => (builds++, e.build()) }));
    expect(searchExamples(lib, "  ")).toEqual(lib);
    expect(builds).toBe(0);
  });

  it("matches title, description, category and level, ignoring case", () => {
    expect(ids("ZENER")).toEqual(["zener"]);
    expect(ids("one by one")).toEqual(["chaser"]);
    expect(ids("MICROCONTROLLERS")).toEqual(["ips"]);
    expect(ids("advanced")).toEqual(["bridge", "ips"]);
  });

  it("matches the parts an example uses: kind, label and model", () => {
    expect(ids("74HC595")).toEqual(["chaser"]);
    expect(ids("timer555")).toEqual(["blink"]);
    expect(ids("resistor")).toEqual(["zener", "bridge", "ips"]);
  });

  it("needs every word to match", () => {
    expect(ids("led 74hc595")).toEqual(["chaser"]);
    expect(ids("led zzz")).toEqual([]);
  });

  it("builds each schematic once, also when prepared ahead", () => {
    let builds = 0;
    const e: Example = { ...LIB[0], id: "counted", build: () => (builds++, divider()) };
    prepareSearch(e);
    searchExamples([e], "a");
    searchExamples([e], "b");
    expect(builds).toBe(1);
  });
});

describe("example metadata", () => {
  it("every example has a level and one to three short lower-case tags", () => {
    for (const e of EXAMPLES) {
      expect(LEVELS, e.id).toContain(e.level);
      expect(e.tags.length, e.id).toBeGreaterThan(0);
      expect(e.tags.length, e.id).toBeLessThanOrEqual(3);
      for (const t of e.tags) expect(t, e.id).toMatch(/^[a-z0-9-]{1,12}$/);
    }
  });

  it("fills every category, and the dialog's category counts add up at every level", () => {
    for (const level of ["all", ...LEVELS] as const) {
      const counts = categoryCounts(EXAMPLES, { level, category: "all", query: "" }, CATEGORIES);
      expect(
        CATEGORIES.reduce((n, c) => n + counts[c], 0),
        level,
      ).toBe(counts.all);
      if (level === "all") {
        expect(counts.all).toBe(EXAMPLES.length);
        for (const c of CATEGORIES) expect(counts[c], c).toBeGreaterThan(0);
      }
    }
  });

  it("counts parts without grounds and net labels", () => {
    expect(partCount(LIB[0])).toBe(3); // V1, R1, R2
    expect(schematicOf(LIB[0])).toBe(schematicOf(LIB[0]));
  });
});

describe("filterExamples", () => {
  const all = { level: "all", category: "all", query: "" } as const;
  const pick = (f: Partial<Parameters<typeof filterExamples>[1]>) =>
    filterExamples(LIB, { ...all, ...f }).map((e) => e.id);

  it("passes everything with every filter off", () => {
    expect(filterExamples(LIB, all)).toEqual(LIB);
  });

  it("combines level, category and search", () => {
    expect(pick({ level: "advanced", category: "Power" })).toEqual(["bridge"]);
    expect(pick({ level: "basic", query: "led" })).toEqual(["blink"]);
    expect(pick({ category: "Microcontrollers", query: "lcd" })).toEqual(["ips"]);
    expect(pick({ level: "advanced", category: "Basics" })).toEqual([]);
  });
});

describe("categoryCounts", () => {
  it("counts every category, and all", () => {
    const counts = categoryCounts(LIB, { level: "all", category: "all", query: "" }, CATEGORIES);
    expect(counts.all).toBe(LIB.length);
    expect(CATEGORIES.reduce((n, c) => n + counts[c], 0)).toBe(LIB.length);
    expect(counts.Basics).toBe(0);
    expect(counts.Timers).toBe(1);
  });

  it("follows level and search but not the chosen category", () => {
    const counts = categoryCounts(LIB, { level: "advanced", category: "Basics", query: "" }, CATEGORIES);
    expect(counts.all).toBe(2);
    expect([counts.Basics, counts.Power, counts.Microcontrollers, counts.Diodes]).toEqual([0, 1, 1, 0]);
  });
});
