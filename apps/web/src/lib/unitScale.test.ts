import { describe, expect, it } from "vitest";
import { isBare, pickScale, readScaled, scaledText, scalesFor } from "./unitScale";

const ohms = scalesFor("Ω")!;
const farads = scalesFor("F")!;
const seconds = scalesFor("s")!;
const at = (list: typeof ohms, label: string) => list.find((s) => s.label === label)!;

describe("unit scales", () => {
  it("lists the scales of known units only", () => {
    expect(ohms.map((s) => s.label)).toEqual(["Ω", "kΩ", "MΩ"]);
    expect(seconds.map((s) => s.label)).toEqual(["ns", "µs", "ms", "s"]);
    expect(scalesFor("%")).toBeNull();
    expect(scalesFor("")).toBeNull();
  });

  it("picks the largest scale a value reaches", () => {
    expect(pickScale(4700, ohms).label).toBe("kΩ");
    expect(pickScale(999.9, ohms).label).toBe("kΩ"); // rounds to 1 kΩ, as formatSI does
    expect(pickScale(10, ohms).label).toBe("Ω");
    expect(pickScale(2.2e6, ohms).label).toBe("MΩ");
    expect(pickScale(4.7e-9, farads).label).toBe("nF");
    expect(pickScale(1e-15, farads).label).toBe("pF"); // below the list: the smallest
    expect(pickScale(-5e-3, seconds).label).toBe("ms");
    expect(pickScale(0, seconds).label).toBe("s");
    expect(pickScale(0, farads).label).toBe("pF"); // no base unit offered
  });

  it("shows the number in the scale", () => {
    expect(scaledText(4700, at(ohms, "kΩ"))).toBe("4.7");
    expect(scaledText(4.7e-9, at(farads, "nF"))).toBe("4.7");
    expect(scaledText(1 / 3, at(seconds, "ms"))).toBe("333.3");
    expect(scaledText(1e-15, at(farads, "pF"))).toBe("0.001");
  });

  it("reads a plain number in the selected scale, exactly", () => {
    expect(readScaled("4.7", at(ohms, "kΩ"))).toBe(4700);
    expect(readScaled(" 4.7 ", at(farads, "nF"))).toBe(4.7e-9);
    expect(readScaled("1e3", at(seconds, "µs"))).toBe(1e-3);
    expect(readScaled("-2", at(seconds, "ms"))).toBe(-2e-3);
  });

  it("reads text with its own prefix as written, whatever the scale", () => {
    expect(readScaled("4.7k", at(ohms, "MΩ"))).toBe(4700);
    expect(readScaled("10 mA", at(seconds, "s"))).toBe(0.01);
    expect(readScaled("2meg", at(ohms, "Ω"))).toBe(2e6);
    expect(readScaled("abc", at(ohms, "Ω"))).toBeNull();
    expect(readScaled("", at(ohms, "Ω"))).toBeNull();
  });

  it("tells plain numbers from prefixed text", () => {
    expect(isBare("4.7")).toBe(true);
    expect(isBare("1e-3")).toBe(true);
    expect(isBare("4.7k")).toBe(false);
    expect(isBare("")).toBe(false);
  });

  it("round-trips through the picked scale", () => {
    for (const v of [1, 47, 330, 4700, 1e5, 2.2e6]) {
      const s = pickScale(v, ohms);
      expect(readScaled(scaledText(v, s), s)).toBe(v);
    }
  });
});
