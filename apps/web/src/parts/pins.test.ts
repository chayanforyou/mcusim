/**
 * Connector pins look the same on every part (the owner's rule): every lead
 * and pin name a part draws uses the shared `PIN` values (boards draw in mils
 * under a scale, so sizes are compared after it), `PartView` rings every
 * loose pin with the shared ring, and modules, displays, chips and boards
 * draw a lead or a pad at each pin. Schematic symbols (resistors, sources,
 * gates…) draw their own terminals and have no leads or names to check.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Part } from "@/editor/model";
import { PIN, type Box } from "./outline";
import { defaultParams, PARTS, pinOffsets, type PartKind } from "./registry";
import { boundsOf, hits, inkOf, shrink } from "./ink";
import { BOARD_KINDS, LEADED, PartView, SymbolBody } from "./symbols";
import { PIC_DEVICES } from "./picDevices";

interface Found {
  leads: { len: number; stroke: number; end: [number, number]; to: [number, number] }[];
  names: number[];
}

/** Leads and pin names in `svg`, in part units (each `scale(k)` group applied). */
function pinsIn(svg: string): Found {
  const out: Found = { leads: [], names: [] };
  const scales: number[] = [];
  const shifts: [number, number][] = [];
  for (const tag of svg.match(/<\/?[a-zA-Z][^>]*>/g) ?? []) {
    if (tag.startsWith("</g")) {
      scales.pop();
      shifts.pop();
      continue;
    }
    const attr = (n: string) => tag.match(new RegExp(` ${n}="([^"]*)"`))?.[1];
    const k = scales.reduce((a, b) => a * b, 1);
    if (tag.startsWith("<g")) {
      const t = attr("transform") ?? "";
      const sc = Number(t.match(/scale\(([-\d.]+)\)/)?.[1] ?? 1);
      const tr = t.match(/translate\(([-\d.]+)[ ,]+([-\d.]+)\)/);
      scales.push(tag.endsWith("/>") ? 1 : sc);
      shifts.push(tr ? [Number(tr[1]) * k, Number(tr[2]) * k] : [0, 0]);
      if (tag.endsWith("/>")) {
        scales.pop();
        shifts.pop();
      }
      continue;
    }
    const [ox, oy] = shifts.reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
    if (tag.includes("data-pin-lead")) {
      const [x1, y1, x2, y2] = ["x1", "y1", "x2", "y2"].map((n) => Number(attr(n)) * k);
      out.leads.push({
        len: Math.hypot(x2 - x1, y2 - y1),
        stroke: Number(attr("stroke-width")) * k,
        end: [x1 + ox, y1 + oy],
        to: [x2 + ox, y2 + oy],
      });
    }
    if (tag.includes("data-pin-name")) out.names.push(Number(attr("font-size")) * k);
  }
  return out;
}

/** Parts drawn as a module, display, chip box or board: a lead or pad at every pin. */
const OUTLINED = new Set<PartKind>([
  "virtualTerminal",
  "lcd",
  "tft",
  "glcd",
  "oled",
  "hub75",
  "max7219",
  "rtc",
  "hcsr04",
  "dht",
  "pir",
  "gasSensor",
  "ir2104",
  "ir2110",
]);
/**
 * Boards: a lead from each pin to the board edge. The board outlines are not
 * all on the grid, so a lead reaches past `PIN.lead` to the next grid point
 * (less than one more step). The Pro Mini's A4–A7 stay pads inside the board.
 */
const BOARDS = new Set<PartKind>(BOARD_KINDS);
const INNER: Partial<Record<PartKind, number>> = { arduinoProMini: 4 };

const KINDS = Object.keys(PARTS) as PartKind[];
const partOf = (kind: PartKind): Part => ({
  id: "X1",
  kind,
  at: [0, 0],
  rot: 0,
  params: defaultParams(kind),
});

describe("connector pins", () => {
  it.each(KINDS)("%s: leads and pin names use the shared sizes", (kind) => {
    const { leads, names } = pinsIn(
      renderToStaticMarkup(createElement(SymbolBody, { kind, part: partOf(kind) })),
    );
    const board = BOARDS.has(kind) && kind !== "esp01" && kind !== "esp01s";
    for (const l of leads) {
      if (board) {
        expect(l.len).toBeGreaterThanOrEqual(PIN.lead);
        expect(l.len).toBeLessThan(PIN.lead + 20);
      } else expect(l.len).toBeCloseTo(PIN.lead, 6);
      expect(l.stroke).toBeCloseTo(PIN.stroke, 6);
    }
    // `PIN.name`, or smaller only where an upright row's names would touch (`acrossFit`) or a strip is too narrow.
    for (const size of names) expect(size).toBeLessThanOrEqual(PIN.name + 1e-9);
    const pins = pinOffsets(partOf(kind));
    if (OUTLINED.has(kind) || BOARDS.has(kind)) {
      const ends = new Set(leads.map((l) => l.end.map(Math.round).join(",")));
      expect(pins.filter((q) => !ends.has(q.join(","))).length).toBe(INNER[kind] ?? 0);
    }
    if (board) expect(names.length).toBe(pins.length);
  });

  // Every microcontroller package (each PIC model) and its old port-only box, at full name size;
  // the STM32 chip and ESP modules came after the port-only boxes, so only as packages.
  const MCUS: Part[] = [
    ...[
      ...["atmega328p", "dspic30f2010", "dspic30f4013"].map((kind) => partOf(kind as PartKind)),
      ...PIC_DEVICES.map((d) => ({ ...partOf("picmid"), model: d.name })),
    ].flatMap((p) => [p, { ...p, pinout: "ports" as const }]),
    ...(
      [
        "stm32f103c8",
        "esp12f",
        "esp32wroom",
        "stc8g1k08a",
        "stm8s003f3p6",
        "py32f002a",
        "py32f002al15s",
        "ch32v003f4p6",
        "ch32v003a4m6",
        "ch32v003j4m6",
      ] as const
    ).map(partOf),
  ];
  it.each(MCUS.map((p) => [`${p.model ?? p.kind}${p.pinout ? " (ports)" : ""}`, p] as const))(
    "%s: pin names at PIN.name, clear of each other",
    (_, part) => {
      const svg = renderToStaticMarkup(createElement(PartView, { part }));
      const sizes = [...svg.matchAll(/<text[^>]*data-pin-name[^>]*>/g)].map((m) =>
        Number(/font-size="([\d.]+)"/.exec(m[0])![1]),
      );
      expect(sizes.length).toBeGreaterThan(0);
      expect(sizes.every((v) => v === PIN.name)).toBe(true);
      const texts = inkOf(part).flatMap((sh) =>
        "area" in sh && sh.text ? [{ text: sh.text, box: boundsOf(sh.area) }] : [],
      );
      const clash = texts.flatMap((a, i) =>
        texts.slice(i + 1).flatMap((b) => (hits(shrink(a.box, 0.5), b.box) ? [`${a.text} / ${b.text}`] : [])),
      );
      expect(clash).toEqual([]);
    },
  );

  // Pin numbers (digit-only texts next to a lead) keep 1 unit (less rounding) from every lead's stroke and ring.
  it.each([
    ...KINDS.map((k) => [k, partOf(k)] as const),
    ...MCUS.map((p) => [`${p.model ?? p.kind}${p.pinout ? " (ports)" : ""}`, p] as const),
  ])("%s: pin numbers clear of the leads and rings", (_, part) => {
    const { leads } = pinsIn(renderToStaticMarkup(createElement(PartView, { part })));
    const ring = PIN.ring + PIN.ringStroke / 2;
    const ink: Box[] = leads.flatMap(({ end: [x1, y1], to: [x2, y2], stroke }) => [
      [
        Math.min(x1, x2) - stroke / 2,
        Math.min(y1, y2) - stroke / 2,
        Math.max(x1, x2) + stroke / 2,
        Math.max(y1, y2) + stroke / 2,
      ],
      [x1 - ring, y1 - ring, x1 + ring, y1 + ring],
    ]);
    const near = (b: Box) =>
      leads.some(
        ({ end: [x, y] }) => Math.abs((b[0] + b[2]) / 2 - x) < 25 && Math.abs((b[1] + b[3]) / 2 - y) < 25,
      );
    const numbers = inkOf(part).flatMap((sh) =>
      "area" in sh && sh.text && /^\d+$/.test(sh.text) ? [{ text: sh.text, box: boundsOf(sh.area) }] : [],
    );
    const clash = numbers
      .filter(({ box }) => near(box))
      .filter(({ box }) => ink.some((b) => hits(shrink(box, -(1 - 1e-9)), b)))
      .map(({ text }) => text);
    expect(clash).toEqual([]);
  });

  it.each(KINDS)("%s: texts inside the drawing stay clear of each other", (kind) => {
    const texts = inkOf(partOf(kind)).flatMap((sh) =>
      "area" in sh && sh.text ? [{ text: sh.text, box: boundsOf(sh.area) }] : [],
    );
    const clash = texts.flatMap((a, i) =>
      texts.slice(i + 1).flatMap((b) => (hits(shrink(a.box, 0.5), b.box) ? [`${a.text} / ${b.text}`] : [])),
    );
    expect(clash).toEqual([]);
  });

  it("parts drawing shared leads are the ones whose rings take the lead colour", () => {
    const drawn = KINDS.filter((kind) =>
      renderToStaticMarkup(createElement(SymbolBody, { kind, part: partOf(kind) })).includes("data-pin-lead"),
    );
    expect(drawn.sort()).toEqual([...LEADED].sort());
    const ring = (kind: PartKind) => renderToStaticMarkup(createElement(PartView, { part: partOf(kind) }));
    expect(ring("max7219")).toContain(`stroke="${PIN.color}"`);
    expect(ring("resistor")).toContain("stroke-[var(--pin)]");
    expect(ring("resistor")).not.toContain(PIN.color);
  });

  it.each([0, 1, 2, 3] as const)("every loose pin gets the shared ring (rot %i)", (rot) => {
    for (const kind of ["tft", "max7219", "arduinoNano", "resistor"] as PartKind[]) {
      const part = { ...partOf(kind), rot };
      const svg = renderToStaticMarkup(createElement(PartView, { part }));
      const rings = [...svg.matchAll(/<circle cx="[-\d.]+" cy="[-\d.]+" r="([\d.]+)"/g)].map((m) =>
        Number(m[1]),
      );
      expect(rings.filter((r) => r === PIN.ring)).toHaveLength(pinOffsets(part).length);
      expect(svg).toContain(`stroke-width="${PIN.ringStroke}"`);
    }
  });
});
