/**
 * ESP8266 boards: pin order against the engine, firmware files (ELF and
 * .bin only), header, strapping and A0 divider wiring, and a program running
 * (`crates/esp8266/tests/firmware/chip.c`: FRC1 toggles GPIO4 every
 * 500 µs, GPIO2 pulses light the D4 LED).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { decodeReply } from "@/engine/protocol";
import { chipPins } from "@/engine/wasm/engine";
import { firmwareSize } from "@/lib/firmware";
import type { ChipPin } from "./chips";
import { D1_MINI, ESP01, ESP8266_PINS, NODEMCU } from "./boards";
import { circuit, netlistOf, R, tran } from "./fixtures";
import { defaultParams, PARTS, type Firmware } from "./registry";

const file = (name: string) =>
  `base64:${readFileSync(new URL(`../../../../crates/esp8266/tests/firmware/${name}`, import.meta.url)).toString("base64")}`;

describe("ESP8266 boards", () => {
  it("engine pin order", () => {
    const r = decodeReply<ChipPin[]>(chipPins("ESP8266", "{}"));
    if (!("ok" in r)) throw new Error(r.error);
    expect(r.ok.map((q) => q.name)).toEqual(ESP8266_PINS);
  });

  it("header signals are GPIOs, supplies or unmodelled pins, on the grid", () => {
    for (const [b, n] of [
      [NODEMCU, 30],
      [D1_MINI, 16],
      [ESP01, 6],
    ] as const) {
      expect(b.pins).toHaveLength(n);
      for (const q of b.pins)
        expect([...ESP8266_PINS, "3V3", "5V", "GND", "VIN", "RST", "EN", "NC"]).toContain(q.signal);
      for (const q of b.pins) expect([q.at[0] % 20, q.at[1] % 20].map(Math.abs)).toEqual([0, 0]);
    }
  });

  it("takes ELF and .bin files, not HEX", () => {
    const fw = PARTS.nodemcu.firmware as Firmware;
    const elf = firmwareSize(file("chip.elf"), fw);
    expect(elf).toBeGreaterThan(1000);
    expect(elf).toBeLessThan(4000);
    expect(firmwareSize(file("chip.bin"), fw)).toBeGreaterThan(4096);
    expect(() => firmwareSize(":00000001FF", fw)).toThrow(/ELF or .bin/);
  });

  it("wires the headers, strapping resistors and LEDs", () => {
    const names = PARTS.nodemcu.pinNames as string[];
    const nets = names.map((_, k) => `n${k}`);
    const part = { id: "NMCU1", kind: "nodemcu" as const, at: [0, 0] as [number, number], rot: 0 as const };
    const els = PARTS.nodemcu.toElements({ ...part, params: defaultParams("nodemcu") }, nets, {
      model: {},
      lib: null,
      open: [],
    });
    const mcu = els.find((e) => e.kind === "logic");
    if (mcu?.kind !== "logic") throw new Error("no MCU");
    expect(mcu.chip).toBe("ESP8266");
    const at = (s: string) => mcu.pins[ESP8266_PINS.indexOf(s)];
    expect(at("GPIO5")).toBe(`n${names.indexOf("D1")}`);
    expect(at("GPIO1")).toBe(`n${names.indexOf("TX")}`);
    expect(at("GPIO9")).toBe("");
    const pull = els.find((e) => e.id === "NMCU1:R15");
    expect(pull?.kind === "resistor" && [pull.a, pull.b]).toEqual([at("GPIO15"), "0"]);
    for (const k of [2, 16]) {
      const led = els.find((e) => e.id === `NMCU1:L${k}`);
      expect(led?.kind === "resistor" && led.b).toBe(at(`GPIO${k}`));
    }
  });

  it("wires A0 through the board's 220 kΩ / 100 kΩ divider", () => {
    for (const kind of ["nodemcu", "d1mini"] as const) {
      const names = PARTS[kind].pinNames as string[];
      const part = { id: "B1", kind, at: [0, 0] as [number, number], rot: 0 as const };
      const els = PARTS[kind].toElements(
        { ...part, params: defaultParams(kind) },
        names.map((_, k) => `n${k}`),
        { model: {}, lib: null, open: [] },
      );
      const mcu = els.find((e) => e.kind === "logic");
      if (mcu?.kind !== "logic") throw new Error("no MCU");
      const tout = mcu.pins[ESP8266_PINS.indexOf("A0")];
      const r = (id: string) => els.find((e) => e.id === id);
      expect(r("B1:RA0")).toMatchObject({ a: `n${names.indexOf("A0")}`, b: tout, ohms: 220e3 });
      expect(r("B1:RA1")).toMatchObject({ a: tout, b: "0", ohms: 100e3 });
    }
    const els = PARTS.esp01.toElements(
      { id: "E1", kind: "esp01", at: [0, 0], rot: 0, params: defaultParams("esp01") },
      (PARTS.esp01.pinNames as string[]).map((_, k) => `n${k}`),
      { model: {}, lib: null, open: [] },
    );
    const mcu = els.find((e) => e.kind === "logic");
    expect(mcu?.kind === "logic" && mcu.pins[ESP8266_PINS.indexOf("A0")]).toBe("");
  });

  it("wires the ESP-01: TX LED, GPIO15 low, no GPIO0 / GPIO2 pull-ups", () => {
    const names = PARTS.esp01.pinNames as string[];
    const nets = names.map((_, k) => `n${k}`);
    const part = { id: "ESP1", kind: "esp01" as const, at: [0, 0] as [number, number], rot: 0 as const };
    const els = PARTS.esp01.toElements({ ...part, params: defaultParams("esp01") }, nets, {
      model: {},
      lib: null,
      open: [],
    });
    const mcu = els.find((e) => e.kind === "logic");
    if (mcu?.kind !== "logic") throw new Error("no MCU");
    const at = (s: string) => mcu.pins[ESP8266_PINS.indexOf(s)];
    expect(at("GPIO0")).toBe(`n${names.indexOf("GPIO0")}`);
    // TX = GPIO1 and RX = GPIO3: the chip pin on an internal node, each terminal tied by 0 V.
    for (const [name, gpio] of [
      ["TX", "GPIO1"],
      ["GPIO1", "GPIO1"],
      ["RX", "GPIO3"],
      ["GPIO3", "GPIO3"],
    ]) {
      const k = names.indexOf(name);
      expect(els.find((e) => e.id === `ESP1:T${k}`)).toMatchObject({ pos: `n${k}`, neg: at(gpio), volts: 0 });
    }
    const led = els.find((e) => e.id === "ESP1:L1");
    expect(led?.kind === "resistor" && led.b).toBe(at("GPIO1"));
    expect(els.some((e) => e.id === "ESP1:R0" || e.id === "ESP1:R2")).toBe(false);
    expect(els.some((e) => e.id === "ESP1:R15")).toBe(true);
  });

  it("wires the ESP-01S: LED on GPIO2, pull-ups on GPIO0 and GPIO2", () => {
    const names = PARTS.esp01s.pinNames as string[];
    const part = { id: "ESPS1", kind: "esp01s" as const, at: [0, 0] as [number, number], rot: 0 as const };
    const els = PARTS.esp01s.toElements(
      { ...part, params: defaultParams("esp01s") },
      names.map((_, k) => `n${k}`),
      { model: {}, lib: null, open: [] },
    );
    const led = els.find((e) => e.id === "ESPS1:L2");
    expect(led?.kind === "resistor" && led.b).toBe(`n${names.indexOf("GPIO2")}`);
    expect(els.filter((e) => e.id === "ESPS1:R0" || e.id === "ESPS1:R2")).toHaveLength(2);
  });

  it("runs a program on the D1 mini: FRC1 on D2, the D4 LED lights", () => {
    const names = PARTS.d1mini.pinNames as string[];
    const nets = names.map((n) => (n === "D2" ? "frc" : n === "G" ? "0" : `${n}_net`));
    const s = circuit([{ kind: "d1mini", nets, text: file("chip.bin") }, R(10e3, "frc", "0")]);
    const res = tran(netlistOf(s), 55e-3, 2e-6);
    const v = res.nodeVoltages.frc;
    const edges: number[] = [];
    for (let k = 1; k < v.length; k++) if (v[k - 1] < 1.65 !== v[k] < 1.65) edges.push(res.time[k]);
    expect(edges).toHaveLength(4);
    for (let k = 1; k < 4; k++) expect((edges[k] - edges[k - 1]) * 1e6).toBeCloseTo(500, -1);
    // GPIO2 low lights the LED (it goes to 3.3 V).
    expect(Math.min(...res.nodeVoltages.D4_net)).toBeLessThan(0.5);
  });
});
