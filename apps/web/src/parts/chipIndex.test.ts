import { describe, expect, it } from "vitest";
import { CHIP_FAMILIES, CHIP_INDEX, normalize, searchChips, typeAliases } from "./chipIndex";
import { CATALOG, PARTS } from "./registry";

const names = (q: string, f?: Parameters<typeof searchChips>[1]) => searchChips(q, f).map((e) => e.name);
const first = (q: string) => searchChips(q)[0]?.name;

describe("chip index", () => {
  it("is derived from the registry: every entry places a known part with a description", () => {
    expect(CHIP_INDEX.length).toBeGreaterThan(80);
    expect(new Set(CHIP_INDEX.map((e) => e.id)).size).toBe(CHIP_INDEX.length);
    for (const e of CHIP_INDEX) {
      expect(PARTS[e.placing.kind]).toBeDefined();
      expect(CHIP_FAMILIES).toContain(e.family);
      expect(e.description).not.toBe("");
      expect(e.pins.length).toBeGreaterThan(0);
    }
  });

  it("lists every logic chip and PIC device of the catalog", () => {
    const placed = (kind: string) =>
      CATALOG.flatMap((g) => g.items)
        .filter((i) => i.kind === kind)
        .map((i) => i.model);
    const ids = new Set(CHIP_INDEX.map((e) => `${e.placing.kind}:${e.placing.model}`));
    for (const kind of ["chip", "picmid"])
      for (const m of placed(kind)) expect(ids).toContain(`${kind}:${m}`);
  });

  it("gives logic chips their pins and function", () => {
    const hc595 = CHIP_INDEX.find((e) => e.name === "74HC595")!;
    expect(hc595).toMatchObject({ family: "Logic 74xx", description: "8-bit shift register" });
    expect(hc595.pins.map((p) => p.name)).toEqual(expect.arrayContaining(["SER", "SRCLK", "RCLK", "QH'"]));
    expect(CHIP_INDEX.find((e) => e.name === "CD4011")?.family).toBe("Logic 40xx");
  });

  it("gives PIC devices their package pins, memory and peripherals", () => {
    const pic = CHIP_INDEX.find((e) => e.name === "PIC16F877A")!;
    expect(pic.placing).toEqual({ kind: "picmid", model: "PIC16F877A" });
    expect(pic.pinSource).toBe("package");
    expect(pic.pins).toHaveLength(40);
    expect(pic.pins[0].number).toBe(1);
    expect(pic.facts).toContain("Program memory: 8K words (14-bit)");
    expect(pic.peripherals).toEqual(expect.arrayContaining(["Analog inputs (8)", "UART", "I2C", "SPI"]));
  });

  it("names the MCU and flash of boards and plain chips", () => {
    const pill = CHIP_INDEX.find((e) => e.placing.kind === "bluePill")!;
    expect(pill.facts).toEqual(["MCU: STM32F103C8", "Flash: 64 KB"]);
    expect(CHIP_INDEX.find((e) => e.placing.kind === "atmega328p")?.facts).toEqual(["Flash: 32 KB"]);
    const avr = CHIP_INDEX.find((e) => e.placing.kind === "atmega328p")!;
    expect(avr.pinSource).toBe("package");
    expect(avr.pins.slice(6, 8).map((p) => [p.number, p.name])).toEqual([
      [7, "VCC"],
      [8, "GND"],
    ]);
    const uno = CHIP_INDEX.find((e) => e.placing.kind === "arduinoUno")!;
    expect(uno.pins.find((p) => p.name === "SCL")?.functions).toEqual(["A5"]);
  });

  it("numbers pins only where they are a datasheet's package order", () => {
    const ne555 = CHIP_INDEX.find((e) => e.placing.kind === "timer555")!;
    expect(ne555).toMatchObject({ pinSource: "package", pinDoc: "TI SLFS022K, DIP-8" });
    expect(ne555.pins.map((p) => p.name)).toEqual([
      "gnd",
      "trig",
      "out",
      "reset",
      "ctrl",
      "thr",
      "dis",
      "vcc",
    ]);
    // Symbol order: the 78xx (IN GND OUT) and 79xx (GND IN OUT) packages differ, TL431 by package.
    for (const kind of ["regulator", "tl431"]) {
      const sources = CHIP_INDEX.filter((e) => e.placing.kind === kind).map((e) => e.pinSource);
      expect(sources.length, kind).toBeGreaterThan(0);
      expect(sources, kind).not.toContain("package");
    }
  });

  it("offers model presets and part types as separate entries", () => {
    expect(CHIP_INDEX.find((e) => e.name === "LM358")).toMatchObject({
      family: "Analog",
      placing: { kind: "opamp", model: "LM358" },
    });
    expect(CHIP_INDEX.find((e) => e.name === "EL817")?.placing).toEqual({ kind: "opto", model: "EL817" });
  });
});

describe("chip search", () => {
  it("normalises type numbers", () => {
    expect(normalize("74HC-595 N")).toBe("74hc595n");
    expect(typeAliases("74HC595")).toEqual(["74hc595", "74595", "hc595", "595"]);
    expect(typeAliases("CD4011")).toEqual(["cd4011", "4011"]);
  });

  it("finds a type number through prefixes, suffixes and separators", () => {
    for (const q of ["74HC595", "hc595", "74595", "74HC595N", "SN74HC595N", "74hc-595", "595"])
      expect(first(q), q).toBe("74HC595");
    expect(first("4011")).toBe("CD4011");
    expect(first("cd4011be")).toBe("CD4011");
    expect(first("atmega328")).toBe("ATmega328P");
    expect(first("PIC16F628")).toBe("PIC16F628");
    expect(first("pic16f628a")).toBe("PIC16F628A");
    // The bare chip's name holds the type number; its board follows.
    expect(names("f103").slice(0, 2)).toEqual(["STM32F103C8", "STM32 Blue Pill"]);
    expect(first("7805")).toBe("7805");
  });

  it("ranks the exact type number first", () => {
    expect(names("pic16f87")[0]).toMatch(/^PIC16F87/);
    expect(names("LM339")[0]).toBe("LM339");
    expect(names("328").slice(0, 1)).toEqual(["ATmega328P"]);
  });

  it("finds chips by what they do", () => {
    expect(first("shift register")).toBe("74HC595");
    expect(names("nand")).toEqual(expect.arrayContaining(["74HC00", "CD4011", "NAND gate"]));
    const amps = names("op amp");
    expect(amps).toEqual(expect.arrayContaining(["LM741", "LM358", "TL072"]));
    expect(names("opamp")).toEqual(amps);
    expect(names("half bridge")).toContain("IR2104 half-bridge driver");
  });

  it("filters by family and pin count", () => {
    expect(names("", { families: ["PIC"] }).every((n) => n.startsWith("PIC"))).toBe(true);
    expect(names("nand", { families: ["Logic 40xx"] })).toEqual(["CD4011"]);
    expect(names("", { families: ["PIC"], minPins: 28, maxPins: 28 })).toEqual(["PIC16F72", "PIC16F73"]);
    expect(names("", { families: ["PIC"], maxPins: 8 })).toEqual(["PIC12F629", "PIC12F675", "PIC12F683"]);
  });

  it("returns nothing for an unknown type", () => {
    expect(searchChips("xyz123")).toEqual([]);
  });
});
