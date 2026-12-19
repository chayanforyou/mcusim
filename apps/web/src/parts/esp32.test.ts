/**
 * ESP32 DevKit: pin order against the engine, header wiring, and a program
 * running (`crates/esp32/tests/firmware/chip.c`: the timer-group alarm
 * toggles GPIO4 every 500 µs, GPIO2 pulses light the D2 LED).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { decodeReply } from "@/engine/protocol";
import { chipPins } from "@/engine/wasm/engine";
import { firmwareSize } from "@/lib/firmware";
import type { ChipPin } from "./chips";
import { ESP32_DEVKIT, ESP32_PINS } from "./boards";
import { circuit, netlistOf, R, tran } from "./fixtures";
import { defaultParams, PARTS, type Firmware } from "./registry";

const file = (name: string) =>
  `base64:${readFileSync(new URL(`../../../../crates/esp32/tests/firmware/${name}`, import.meta.url)).toString("base64")}`;

describe("ESP32 DevKit", () => {
  it("engine pin order", () => {
    const r = decodeReply<ChipPin[]>(chipPins("ESP32", "{}"));
    if (!("ok" in r)) throw new Error(r.error);
    expect(r.ok.map((q) => q.name)).toEqual(ESP32_PINS);
  });

  it("header signals are GPIOs, supplies or unmodelled pins, on the grid", () => {
    expect(ESP32_DEVKIT.pins).toHaveLength(30);
    for (const q of ESP32_DEVKIT.pins) {
      expect([...ESP32_PINS, "3V3", "GND", "VIN", "EN"]).toContain(q.signal);
      expect([q.at[0] % 20, q.at[1] % 20].map(Math.abs)).toEqual([0, 0]);
    }
  });

  it("takes the app image and the ELF file", () => {
    const fw = PARTS.esp32devkit.firmware as Firmware;
    expect(firmwareSize(file("chip.bin"), fw)).toBeGreaterThan(4096);
    expect(firmwareSize(file("chip.elf"), fw)).toBeGreaterThan(1000);
  });

  it("wires the headers, the BOOT and RX pull-ups and the LED to ground", () => {
    const names = PARTS.esp32devkit.pinNames as string[];
    const nets = names.map((_, k) => `n${k}`);
    const part = {
      id: "DEVK1",
      kind: "esp32devkit" as const,
      at: [0, 0] as [number, number],
      rot: 0 as const,
    };
    const els = PARTS.esp32devkit.toElements({ ...part, params: defaultParams("esp32devkit") }, nets, {
      model: {},
      lib: null,
      open: [],
    });
    const mcu = els.find((e) => e.kind === "logic");
    if (mcu?.kind !== "logic") throw new Error("no MCU");
    expect(mcu.chip).toBe("ESP32");
    const at = (s: string) => mcu.pins[ESP32_PINS.indexOf(s)];
    expect(at("GPIO17")).toBe(`n${names.indexOf("TX2")}`);
    expect(at("GPIO36")).toBe(`n${names.indexOf("VP")}`);
    expect(at("GPIO6")).toBe("");
    const pull = els.find((e) => e.id === "DEVK1:R0");
    expect(pull?.kind === "resistor" && pull.b).toBe(at("GPIO0"));
    // The USB-UART bridge holds U0RXD (header RX0) high.
    const rx = els.find((e) => e.id === "DEVK1:R3");
    expect(rx?.kind === "resistor" && rx.b).toBe(at("GPIO3"));
    expect(at("GPIO3")).toBe(`n${names.indexOf("RX0")}`);
    expect(els.some((e) => e.id === "DEVK1:R15")).toBe(false);
    // The LED and its resistor as one linear load (see `boardLed`).
    const led = els.find((e) => e.id === "DEVK1:L2");
    expect(led?.kind === "resistor" && [led.a, led.b]).toEqual([at("GPIO2"), "0"]);
  });

  it("runs a program: the timer on D4, the D2 LED lights", () => {
    const names = PARTS.esp32devkit.pinNames as string[];
    const nets = names.map((n) => (n === "D4" ? "tim" : n === "GND" ? "0" : `${n}_net`));
    const s = circuit([{ kind: "esp32devkit", nets, text: file("chip.bin") }, R(10e3, "tim", "0")]);
    const res = tran(netlistOf(s), 12e-3, 2e-6);
    const v = res.nodeVoltages.tim;
    const edges: number[] = [];
    for (let k = 1; k < v.length; k++) if (v[k - 1] < 1.65 !== v[k] < 1.65) edges.push(res.time[k]);
    expect(edges).toHaveLength(4);
    for (let k = 1; k < 4; k++) expect((edges[k] - edges[k - 1]) * 1e6).toBeCloseTo(500, -1);
    expect(Math.max(...res.nodeVoltages.D2_net)).toBeGreaterThan(1.5);
  });
});
