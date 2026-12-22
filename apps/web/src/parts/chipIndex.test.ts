import { describe, expect, it } from "vitest";
import { CHIP_FAMILIES, CHIP_INDEX, mcuPinTitle, normalize, searchChips, typeAliases } from "./chipIndex";
import type { Part } from "@/editor/model";
import { CATALOG, PARTS, pinNamesOf } from "./registry";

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

  it("gives the PY32F002A its package pins, memory and peripherals", () => {
    const py = CHIP_INDEX.find((c) => c.name === "PY32F002A")!;
    expect(py.family).toBe("PY32");
    expect(py.pins).toHaveLength(20);
    expect(py.pins[1]).toMatchObject({
      number: 2,
      name: "PA13",
      functions: expect.arrayContaining(["SWDIO"]),
    });
    expect(py.facts).toEqual(["Flash: 20 KB"]);
    expect(py.peripherals).toEqual(["Analog inputs (10)", "CCP / PWM", "UART", "I2C", "SPI"]);
  });

  it("gives the PY32F002AL15S its SOP-8 pins", () => {
    const py = CHIP_INDEX.find((c) => c.name === "PY32F002AL15S")!;
    expect(py.family).toBe("PY32");
    expect(py.pins.map((p) => p.name)).toEqual(["VCC", "PA4", "PA3", "PA14", "PA13", "PA2", "PA1", "GND"]);
    expect(py.facts).toEqual(["Flash: 20 KB"]);
  });

  it("gives the CH32V003s their package pins, memory and peripherals", () => {
    const [f4, a4, j4] = ["F4P6", "A4M6", "J4M6"].map((s) =>
      CHIP_INDEX.find((c) => c.name === `CH32V003${s}`)!,
    );
    expect([f4, a4, j4].map((c) => [c.family, c.pins.length])).toEqual([
      ["CH32", 20],
      ["CH32", 16],
      ["CH32", 8],
    ]);
    // Pin 8 of the SOP-8 is three port pins at once.
    expect(j4.pins[7]).toMatchObject({
      name: "PD4",
      functions: expect.arrayContaining(["PD5", "PD1", "USART1_TX", "SWIO"]),
    });
    expect(f4.facts).toEqual(["Flash: 16 KB"]);
    expect(f4.peripherals).toEqual(["Analog inputs (8)", "CCP / PWM", "UART", "I2C", "SPI"]);
  });

  it("gives the STM8S003 its package pins, memory and peripherals", () => {
    const stm8 = CHIP_INDEX.find((c) => c.name === "STM8S003F3P6")!;
    expect(stm8.family).toBe("STM8");
    expect(stm8.pins[8]).toMatchObject({ number: 9, name: "VDD" });
    expect(stm8.facts).toEqual(["Flash: 8 KB"]);
    expect(stm8.peripherals).toEqual(["Analog inputs (5)", "CCP / PWM", "UART", "I2C", "SPI"]);
  });

  it("gives the STC8 its package pins, memory and peripherals", () => {
    const stc = CHIP_INDEX.find((c) => c.name === "STC8G1K08A")!;
    expect(stc.family).toBe("STC");
    expect(stc.pins[6]).toMatchObject({ number: 7, name: "P3.2" });
    expect(stc.facts).toEqual(["Flash: 8 KB"]);
    expect(stc.peripherals).toEqual([
      "Analog inputs (6)",
      "CCP / PWM",
      "UART",
      "I2C",
      "SPI",
      "External interrupt",
    ]);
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

describe("mcuPinTitle", () => {
  it("names a board's pin by header and chip, a bare chip's by package number", () => {
    const at = (kind: Part["kind"], pin: string, extra: Partial<Part> = {}) => {
      const part = { id: "U1", kind, at: [0, 0], rot: 0, params: {}, ...extra } as Part;
      return mcuPinTitle(
        part,
        pinNamesOf(part)!.findIndex((n) => n.trim() === pin),
      );
    };
    expect(at("arduinoUno", "D1")).toBe("D1 (PD1)");
    expect(at("arduinoNano", "RX0")).toBe("RX0 (PD0)");
    expect(at("esp32devkit", "TX2")).toBe("TX2 (GPIO17)");
    // Datasheet: PD1 is pin 3 of the DIP-28.
    expect(at("atmega328p", "PD1")).toBe("PD1, pin 3");
    expect(at("atmega328p", "PD1", { pinout: "ports" })).toBe("PD1");
  });
});
