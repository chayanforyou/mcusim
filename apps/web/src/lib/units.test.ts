import { describe, expect, it } from "vitest";
import { editedValue, formatSI, parseSI } from "./units";

describe("formatSI", () => {
  it.each([
    [4, "V", "4 V"],
    [0.0008, "A", "800 µA"],
    [10_000, "Ω", "10 kΩ"],
    [-0.0012, "A", "-1.2 mA"],
    [0, "V", "0 V"],
    [3.333333, "V", "3.333 V"],
    [6.734e-15, "A", "6.734 fA"],
    [1.21e-21, "A", "1.21e-21 A"],
  ])("%d %s -> %s", (v, unit, out) => expect(formatSI(v, unit)).toBe(out));
});

describe("parseSI", () => {
  it.each([
    ["4.7k", 4700],
    ["10 mA", 0.01],
    ["2meg", 2e6],
    ["1M", 1e6],
    ["1e3", 1000],
    ["12", 12],
    ["100nF", 1e-7],
    ["10 kΩ", 10_000],
    // What formatSI writes for percent, degree and per-second parameters.
    ["50 %", 50],
    ["90 °", 90],
    ["2 /s", 2],
  ])("%s -> %d", (text, v) => expect(parseSI(text)).toBeCloseTo(v, 12));

  it("rejects non-numbers", () => {
    expect(parseSI("abc")).toBeNull();
    expect(parseSI("")).toBeNull();
  });

  it("round-trips formatSI", () => {
    expect(parseSI(formatSI(4700, "Ω"))).toBe(4700);
    expect(parseSI(formatSI(6.734e-15, "A"))).toBeCloseTo(6.734e-15, 25);
    expect(parseSI(formatSI(1.21e-21, ""))).toBe(1.21e-21);
  });
});

describe("parseSI exactness", () => {
  it.each([
    ["100n", 100e-9],
    ["4.7n", 4.7e-9],
    ["22p", 22e-12],
    ["700m", 0.7],
    ["24.576M", 24.576e6],
    ["1.5e3k", 1.5e6],
    ["-2.2u", -2.2e-6],
  ])("%s is exactly %d", (text, v) => expect(parseSI(text)).toBe(v));
});

describe("editedValue", () => {
  const cases: [number, string][] = [
    [24.576e6, "Hz"],
    [32768, "Hz"],
    [100e-9, "F"],
    [4.7e-9, "F"],
    [22e-12, "F"],
    [0.7, "V"],
  ];

  it.each(cases)("leaving %d %s untouched commits nothing", (value, unit) => {
    const shown = formatSI(value, unit);
    expect(editedValue(shown, shown, value)).toBeNull();
    // Retyping the shown text (spacing aside) is no edit either.
    expect(editedValue(shown, ` ${shown.replace(" ", "")} `, value)).toBeNull();
  });

  it("parses a real edit exactly", () => {
    expect(editedValue("24.58 MHz", "24.577 MHz", 24.576e6)).toBe(24.577e6);
    expect(editedValue("32.77 kHz", "32768", 32768)).toBeNull(); // same value
    expect(editedValue("100 nF", "4.7n", 100e-9)).toBe(4.7e-9);
    expect(editedValue("100 nF", "abc", 100e-9)).toBeNull();
  });
});
