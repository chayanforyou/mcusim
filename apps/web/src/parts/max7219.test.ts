/**
 * MAX7219 module driven by a pattern generator as the SPI master
 * (D0 = DIN, D1 = CS, D2 = CLK), in the real wasm engine.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Screen } from "@/engine/runner";
import { initSync, TransientSession } from "@/engine/wasm/engine";
import { circuit, dc, netlistOf, partCurrentsAt, R, V } from "./fixtures";
import type { Part, Schematic } from "@/editor/model";
import { defaultParams } from "./registry";
import { max7219, max7219Pins, matrixImage } from "./max7219";
import { formatPattern } from "./pattern";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

/** Pattern words that send `frames` (one 16-bit word per chip each), CS high between them. */
export function spiWords(frames: number[][]): number[] {
  const out = [0b010];
  for (const frame of frames) {
    out.push(0b000);
    for (const w of frame)
      for (let b = 15; b >= 0; b--) {
        const bit = (w >> b) & 1;
        out.push(bit, bit | 0b100);
      }
    out.push(0b000, 0b010);
  }
  return out;
}

function run(layout: number, modules: number, frames: number[][], supply: number | null = 5): Screen {
  const words = spiWords(frames);
  const s = circuit([
    {
      kind: "patternGen",
      nets: ["din", "cs", "clk", "", "", "", "", "", ""],
      params: { rate: 1e5, loop: 0 },
      text: formatPattern(words),
    },
    {
      kind: "max7219",
      nets: supply === null ? ["", "", "din", "cs", "clk", ""] : ["vcc", "0", "din", "cs", "clk", ""],
      params: { layout, modules },
    },
    V(supply ?? 5, "vcc"),
  ]);
  const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep: 2e-6 }));
  session.advance((words.length + 2) / 1e5, 1e9);
  const screens = JSON.parse(session.takeScreens()) as Record<string, Screen>;
  return screens[Object.keys(screens).find((k) => k.startsWith("DS"))!];
}

describe("MAX7219 module", () => {
  it("shows rows on the matrix of their chip", () => {
    const shown = run(0, 2, [
      [0x0c01, 0x0c01],
      [0x0b07, 0x0b07],
      [0x0a0f, 0x0a0f],
      [0x0181, 0x013c],
    ]);
    if (shown.type !== "dots") throw new Error("a dot screen");
    expect(shown.on).toBe(true);
    expect([shown.width, shown.height]).toEqual([16, 8]);
    expect(shown.pixels.slice(0, 2)).toEqual([0x3c, 0x81]);
    expect(shown.level).toBe(1);
  });

  it("runs from its VCC and GND pins when both are wired, else at the setting", () => {
    const frames = [[0x0c01], [0x0b07], [0x013c]];
    const row0 = (sh: Screen) => (sh.type === "dots" ? [sh.on, sh.pixels[0]] : null);
    expect(row0(run(0, 1, frames, 5))).toEqual([true, 0x3c]);
    // MAX7219 datasheet: 4.0 V to 5.5 V; below it the chip is off.
    expect(row0(run(0, 1, frames, 0))).toEqual([false, 0]);
    expect(row0(run(0, 1, frames, 3.5))).toEqual([false, 0]);
    expect(row0(run(0, 1, frames, null))).toEqual([true, 0x3c]);
    const el = (nets: string[]) =>
      max7219.toElements(
        { id: "DS1", kind: "max7219", at: [0, 0], rot: 0, params: defaultParams("max7219") },
        nets,
        { model: {}, lib: null, open: [] },
      )[0];
    expect(el(["vcc", "0", "d", "c", "k", ""])).toMatchObject({ power: { vdd: "DS1:0", vss: "DS1:1" } });
    expect(el(["vcc", "", "d", "c", "k", "", "", "g2"])).toMatchObject({
      power: { vdd: "DS1:0", vss: "DS1:1" },
    });
    expect(el(["vcc", "", "d", "c", "k", ""])).not.toHaveProperty("power");
  });

  it("decodes digits on the 7-segment board", () => {
    const shown = run(1, 1, [[0x0c01], [0x09ff], [0x0b07], [0x0105], [0x0283]]);
    if (shown.type !== "segments") throw new Error("segments");
    // Digit 0 is the rightmost: '5', then '3' with its point.
    expect(shown.digits.slice(6)).toEqual([0x79 | 0x80, 0x5b]);
  });
});

describe("MAX7219 module wiring (dot matrix)", () => {
  const part = (wiring: number): Part => ({
    id: "DS1",
    kind: "max7219",
    at: [0, 0],
    rot: 0,
    params: { ...defaultParams("max7219"), modules: 2, wiring },
  });
  // Two chips; chip 0 (nearest DIN) digit 0 = 0x80 (bit 7), chip 1 digit 2 = 0x01 (bit 0).
  const pixels = new Array(16).fill(0);
  pixels[0 * 2 + 0] = 0x80;
  pixels[2 * 2 + 1] = 0x01;
  /** Lit dots as [row, column], part coordinates, leftmost column 0. */
  const lit = (wiring: number) =>
    matrixImage(part(wiring), pixels).flatMap((row, r) => row.flatMap((on, x) => (on ? [[r, x]] : [])));

  it("new parts are generic modules (DIN on the left), listed first; FC-16 stays a choice", () => {
    const d = max7219.params.find((d) => d.key === "wiring")!;
    expect(d.default).toBe(0);
    expect(d.choices?.map((c) => c.value)).toEqual([0, 1]);
    const p = { id: "DS1", kind: "max7219" as const, at: [0, 0] as [number, number], rot: 0 as const };
    // Without the setting (a part built in code), the drawing is the default's.
    const rest = { ...defaultParams("max7219") };
    delete rest.wiring;
    expect(max7219Pins({ ...p, params: rest })).toEqual(
      max7219Pins({ ...p, params: defaultParams("max7219") }),
    );
    expect(max7219Pins({ ...p, params: defaultParams("max7219") })[2][0]).toBe(0);
  });

  it("generic (LedControl order): chip 0 leftmost, digit d row d, bit 7 the leftmost dot", () => {
    expect(lit(0)).toEqual([
      [0, 0],
      [2, 15],
    ]);
  });

  it("FC-16 (MD_MAX72XX FC-16 page, DIN on the right): chip 0 rightmost, digit d row d, bit 7 leftmost", () => {
    expect(lit(1)).toEqual([
      [0, 8],
      [2, 7],
    ]);
  });

  it("puts the input header on the DIN side and the output header, DOUT in its middle, on the other", () => {
    // VCC GND DIN CS CLK DOUT, then VCC GND CS CLK out; FC-16 headers read CLK at the top, as on the board.
    expect(max7219Pins(part(0))).toEqual([
      [0, -40],
      [0, -20],
      [0, 0],
      [0, 20],
      [0, 40],
      [580, 0],
      [580, -40],
      [580, -20],
      [580, 20],
      [580, 40],
    ]);
    expect(max7219Pins(part(1))).toEqual([
      [580, 40],
      [580, 20],
      [580, 0],
      [580, -20],
      [580, -40],
      [0, 0],
      [0, 40],
      [0, 20],
      [0, -20],
      [0, -40],
    ]);
  });

  it.each([1, 4, 8])(
    "%i modules: both headers keep one order, on the grid, the input header where it was",
    (modules) => {
      for (const wiring of [0, 1]) {
        const pins = max7219Pins({ ...part(wiring), params: { ...part(wiring).params, modules } });
        const header = (ks: number[]) => ks.map((k) => pins[k]);
        const input = header([0, 1, 2, 3, 4]);
        const output = header([6, 7, 5, 8, 9]);
        // Same y order on both sides: chained parts meet with straight wires.
        expect(output.map((q) => q[1])).toEqual(input.map((q) => q[1]));
        expect(new Set(input.map((q) => q[0])).size).toBe(1);
        expect(new Set(output.map((q) => q[0])).size).toBe(1);
        for (const [x, y] of pins) expect([x % 20, y % 20].map(Math.abs)).toEqual([0, 0]);
        // The input header as before revision 6: x 0 (generic) or the grid step past the modules (FC-16).
        expect(input[0][0]).toBe(wiring ? Math.ceil((60 + (modules * 32 * 20) / 2.54) / 20) * 20 : 0);
      }
    },
  );
});

describe("MAX7219 output header", () => {
  const frames = [
    [0x0c01, 0x0c01, 0x0c01, 0x0c01],
    [0x0b07, 0x0b07, 0x0b07, 0x0b07],
    [0x0a0f, 0x0a0f, 0x0a0f, 0x0a0f],
    [0x0181, 0x013c, 0x0118, 0x01ff],
    [0x0442, 0x0400, 0x0424, 0x0401],
  ];
  const screens = (specs: Parameters<typeof circuit>[0]) => {
    const words = spiWords(frames);
    const s = circuit([
      {
        kind: "patternGen",
        nets: ["din", "cs", "clk", "", "", "", "", "", ""],
        params: { rate: 1e5, loop: 0 },
        text: formatPattern(words),
      },
      ...specs,
      V(5, "vcc"),
    ]);
    const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep: 2e-6 }));
    session.advance((words.length + 2) / 1e5, 1e9);
    return { s, screens: JSON.parse(session.takeScreens()) as Record<string, Screen> };
  };
  const dots = (s: Schematic, id: string, screen: Screen) => {
    if (screen.type !== "dots") throw new Error("a dot screen");
    return matrixImage(
      s.parts.find((p) => p.id === id),
      screen.pixels,
    );
  };

  it.each([0, 1])(
    "wiring %i: two parts chained through the headers show what one part twice as long shows",
    (wiring) => {
      const one = screens([
        {
          kind: "max7219",
          id: "DS1",
          nets: ["vcc", "0", "din", "cs", "clk"],
          params: { modules: 4, wiring },
        },
      ]);
      const two = screens([
        {
          kind: "max7219",
          id: "DS1",
          nets: ["vcc", "0", "din", "cs", "clk", "d2", "vcc2", "g2", "cs2", "clk2"],
          params: { modules: 2, wiring },
        },
        {
          kind: "max7219",
          id: "DS2",
          nets: ["vcc2", "g2", "d2", "cs2", "clk2"],
          params: { modules: 2, wiring },
        },
      ]);
      const whole = dots(one.s, "DS1", one.screens.DS1);
      const [a, b] = [dots(two.s, "DS1", two.screens.DS1), dots(two.s, "DS2", two.screens.DS2)];
      expect(whole.flat().some((on) => on)).toBe(true);
      // Generic: DS1 (nearest DIN) on the left; FC-16: DS1 on the right, DS2 left of it.
      expect(a.map((row, r) => (wiring ? [...b[r], ...row] : [...row, ...b[r]]))).toEqual(whole);
    },
  );

  it("passes VCC, GND, CS and CLK through: the supply reaches the next part, its current shows on both headers", () => {
    const s = circuit([
      V(5, "vcc"),
      { kind: "max7219", id: "DS1", nets: ["vcc", "0", "", "cs", "", "", "vcc2", "g2", "cs2", ""] },
      { kind: "max7219", id: "DS2", nets: ["vcc2", "g2"] },
      R(1e3, "cs", "vcc"),
    ]);
    const v = dc(netlistOf(s)).nodeVoltages;
    expect(v.vcc2).toBeCloseTo(5, 9);
    expect(v.g2 ?? 0).toBeCloseTo(0, 9);
    expect(v.cs2).toBeCloseTo(v.cs, 9);
    const i = partCurrentsAt(s, 1e-4).DS1;
    // 8 mA per module board: DS1's own plus DS2's through its output header, nothing counted twice.
    expect(i[0]).toBeCloseTo(16e-3, 6);
    expect(i[6]).toBeCloseTo(-8e-3, 6);
    expect(i[1]).toBeCloseTo(-16e-3, 6);
    expect(i[7]).toBeCloseTo(8e-3, 6);
    // Powered from its pins, the CS input current returns through GND: the pins sum to zero.
    expect(i.reduce((x, y) => x + y, 0)).toBeCloseTo(0, 12);
  });
});
