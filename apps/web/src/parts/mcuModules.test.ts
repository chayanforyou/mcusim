/**
 * The bare STM32F103C8 (LQFP-48) and the ESP-12F and ESP32-WROOM-32 modules:
 * package pins against the engine's and the boards' pins, the same engine
 * element as their boards, supply / reset / enable / oscillator pins, and the
 * boards' test programs running through each part (STM32: PWM on PA0 at
 * 1 kHz; ESP8266 and ESP32: a timer toggles GPIO4 every 500 µs).
 * The pinouts themselves are assumed, from memory (see `chips.ts`).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { ElementSpec } from "@/engine/protocol";
import type { Part } from "@/editor/model";
import {
  dipPins,
  dipX,
  ESP12F_PACKAGE,
  ESP32_WROOM_PACKAGE,
  STM32F103C8_PACKAGE,
  type ChipPin,
} from "./chips";
import { BLUE_PILL, ESP32_DEVKIT, ESP32_PINS, ESP8266_PINS, NODEMCU, stm32PinNames } from "./boards";
import { circuit, netlistOf, R, tran } from "./fixtures";
import { defaultParams, PARTS, pinOffsets, type PartKind } from "./registry";

const firmware = (crate: string, name: string) =>
  `base64:${readFileSync(new URL(`../../../../crates/${crate}/tests/firmware/${name}`, import.meta.url)).toString("base64")}`;

const STM32 = stm32PinNames("STM32F103C8");
const CASES: [PartKind, ChipPin[], number, string[], string[]][] = [
  [
    "stm32f103c8",
    STM32F103C8_PACKAGE,
    48,
    STM32,
    ["VBAT", "OSC_IN", "OSC_OUT", "NRST", "VSSA", "VDDA", "VSS", "VDD", "BOOT0"],
  ],
  [
    "esp12f",
    ESP12F_PACKAGE,
    22,
    // GPIO6–GPIO11 drive the module's flash: not pads of their own.
    ESP8266_PINS.filter((s) => !/^GPIO([6-9]|1[01])$/.test(s)),
    ["RST", "CH_PD", "VCC", "GND", "CMD", "SD0", "SD1", "SD2", "SD3", "CLK"],
  ],
  [
    "esp32wroom",
    ESP32_WROOM_PACKAGE,
    38,
    // No GPIO20, 24, 28–31 on the ESP32, GPIO37 / 38 not on the module; GPIO6–GPIO11 drive the flash.
    ESP32_PINS.filter((s) => !/^GPIO([6-9]|1[01]|20|24|2[89]|3[01]|3[78])$/.test(s)),
    ["GND", "3V3", "EN", "NC", "CMD", "SD0", "SD1", "SD2", "SD3", "CLK"],
  ],
];

const partOf = (kind: PartKind, text?: string): Part => ({
  id: "U1",
  kind,
  at: [0, 0],
  rot: 0,
  params: defaultParams(kind),
  ...(text ? { text } : {}),
});

/** The part's elements with pin `k` on net `n<k>`, and its engine element. */
function build(kind: PartKind, open: number[] = []) {
  const names = PARTS[kind].pinNames as (p: Part) => string[];
  const part = partOf(kind);
  const nets = names(part).map((_, k) => `n${k}`);
  const els = PARTS[kind].toElements(part, nets, { model: {}, lib: null, open });
  const mcu = els.find((e) => e.kind === "logic");
  if (mcu?.kind !== "logic") throw new Error("no MCU");
  return { names: names(part), els, mcu };
}

describe("STM32 chip and ESP modules: packages", () => {
  it.each(CASES)("%s: every port pad once, the rest not connected", (kind, pkg, n, ports, others) => {
    expect(pkg).toHaveLength(n);
    const port = pkg.filter((q) => !q.nc).map((q) => q.name);
    expect(new Set(port).size).toBe(port.length);
    expect([...port].sort()).toEqual([...ports].sort());
    expect([...new Set(pkg.filter((q) => q.nc).map((q) => q.name))].sort()).toEqual([...others].sort());
    // Drawn like the other packages: pin 1 at the top left, counter-clockwise.
    expect(pinOffsets(partOf(kind))).toEqual(dipPins(n, dipX(pkg)));
  });

  it("covers every port pin the boards bring out", () => {
    const has = (pkg: ChipPin[]) => new Set(pkg.filter((q) => !q.nc).map((q) => q.name));
    const signals = (pins: { signal: string }[]) =>
      pins.map((q) => q.signal).filter((s) => /^(P[ABC]\d|GPIO|A0$)/.test(s));
    for (const s of signals(BLUE_PILL.pins)) expect(has(STM32F103C8_PACKAGE)).toContain(s);
    for (const s of signals(NODEMCU.pins)) expect(has(ESP12F_PACKAGE)).toContain(s);
    for (const s of signals(ESP32_DEVKIT.pins)) expect(has(ESP32_WROOM_PACKAGE)).toContain(s);
  });

  it.each(CASES.map(([kind]) => kind))("%s: same program files and settings as its board", (kind) => {
    const board = { stm32f103c8: "bluePill", esp12f: "nodemcu", esp32wroom: "esp32devkit" }[kind as string]!;
    const [chip, b] = [PARTS[kind], PARTS[board as PartKind]];
    expect(chip.firmware).toEqual(b.firmware);
    expect(chip.params).toEqual(b.params);
    expect(chip.openPins).toBe(true);
  });
});

describe("STM32 chip and ESP modules: wiring", () => {
  it("STM32F103C8: ports, FT pins and the board's model; NRST, supply and crystal pins", () => {
    const { names, els, mcu } = build("stm32f103c8");
    expect(mcu.chip).toBe("STM32F103C8");
    expect(mcu.model).toEqual({ VDD: 3.3, HSE: 8e6 });
    expect(mcu.pins).toHaveLength(STM32.length);
    STM32.forEach((s, k) => expect(mcu.pins[k]).toBe(`n${names.indexOf(s)}`));
    const board = BLUE_PILL.pins.map((q) => q.signal);
    const onBoard = PARTS.bluePill
      .toElements(
        { ...partOf("bluePill") },
        board.map((_, k) => `b${k}`),
        { model: {}, lib: null, open: [] },
      )
      .find((e): e is Extract<ElementSpec, { kind: "logic" }> => e.kind === "logic")!;
    expect(mcu.tolerant).toEqual(onBoard.tolerant);
    const pin = (s: string) => `n${names.indexOf(s)}`;
    expect(mcu.power).toEqual({
      reset: pin("NRST"),
      vdd: pin("VDD"),
      vss: pin("VSS"),
      osc: [pin("OSC_IN"), pin("OSC_OUT")],
    });
    // NRST's internal pull-up to VDD; the three VDD and VSS pins joined.
    const rst = els.find((e) => e.id === "U1:RSTV");
    expect(rst?.kind === "resistor" && [rst.a, rst.b, rst.ohms]).toEqual([pin("NRST"), pin("VDD"), 40e3]);
    expect(els.filter((e) => e.id.startsWith("U1:J"))).toHaveLength(4);
    // Left open, the extra pins add nothing.
    const open = build(
      "stm32f103c8",
      STM32F103C8_PACKAGE.flatMap((q, k) => (q.nc ? [k] : [])),
    );
    expect(open.mcu.power).toBeUndefined();
    expect(open.els).toHaveLength(1);
  });

  it("ESP-12F: ADC pad straight to A0, flash pads open; RST, CH_PD (EN), VCC and GND", () => {
    const { names, els, mcu } = build("esp12f");
    expect(mcu.chip).toBe("ESP8266");
    expect(mcu.model).toEqual({ VDD: 3.3 });
    const at = (s: string) => mcu.pins[ESP8266_PINS.indexOf(s)];
    expect(at("A0")).toBe(`n${names.indexOf("A0")}`);
    expect(at("GPIO1")).toBe("n21");
    for (const k of [6, 7, 8, 9, 10, 11]) expect(at(`GPIO${k}`)).toBe("");
    const pin = (s: string) => `n${names.indexOf(s)}`;
    expect(mcu.power).toEqual({ reset: pin("RST"), enable: pin("CH_PD"), vdd: pin("VCC"), vss: pin("GND") });
    // No pull-ups on RST or CH_PD, no strapping resistors or LED.
    expect(els.some((e) => /^U1:(RST|RSTV|R\d+|L\d+)$/.test(e.id))).toBe(false);
  });

  it("ESP32-WROOM-32: EN resets, 3V3 and the three GND pads supply", () => {
    const { names, els, mcu } = build("esp32wroom");
    expect(mcu.chip).toBe("ESP32");
    const at = (s: string) => mcu.pins[ESP32_PINS.indexOf(s)];
    expect(at("GPIO36")).toBe(`n${names.indexOf("GPIO36")}`);
    expect(at("GPIO3")).toBe("n33");
    expect(at("GPIO6")).toBe("");
    expect(mcu.power).toEqual({ reset: "n2", vdd: "n1", vss: "n0" });
    expect(els.filter((e) => e.id.startsWith("U1:J"))).toHaveLength(2);
  });
});

describe("STM32 chip and ESP modules: a program runs", () => {
  /** Times the net `v` crosses 1.65 V (rising only, if `rising`). */
  const edges = (v: number[], time: number[], rising = false) =>
    v.flatMap((x, k) =>
      k > 0 && (rising ? v[k - 1] < 1.65 && x >= 1.65 : v[k - 1] < 1.65 !== x < 1.65) ? [time[k]] : [],
    );

  it("STM32F103C8: PWM on PA0 at 1 kHz", () => {
    const names = PARTS.stm32f103c8.pinNames as (p: Part) => string[];
    const nets = names(partOf("stm32f103c8")).map((n) => (n === "PA0" ? "pwm" : n === "VSS" ? "0" : ""));
    const s = circuit([
      { kind: "stm32f103c8", nets, text: firmware("stm32", "chip-f103.elf") },
      R(10e3, "pwm", "0"),
    ]);
    const res = tran(netlistOf(s), 5e-3, 1e-6);
    const up = edges(res.nodeVoltages.pwm, res.time, true);
    expect(up.length).toBeGreaterThanOrEqual(4);
    expect((up[up.length - 1] - up[up.length - 2]) * 1e3).toBeCloseTo(1, 4);
  });

  for (const [kind, crate, until] of [
    ["esp12f", "esp8266", 55e-3],
    ["esp32wroom", "esp32", 12e-3],
  ] as const) {
    it(`${kind}: the timer toggles GPIO4 every 500 µs`, () => {
      const names = PARTS[kind].pinNames as (p: Part) => string[];
      const nets = names(partOf(kind)).map((n) => (n === "GPIO4" ? "tim" : n === "GND" ? "0" : ""));
      const s = circuit([{ kind, nets, text: firmware(crate, "chip.bin") }, R(10e3, "tim", "0")]);
      const res = tran(netlistOf(s), until, 2e-6);
      const e = edges(res.nodeVoltages.tim, res.time);
      expect(e).toHaveLength(4);
      for (let k = 1; k < 4; k++) expect((e[k] - e[k - 1]) * 1e6).toBeCloseTo(500, -1);
    });
  }
});
