/**
 * STM32 boards: pin order against the engine, firmware files (HEX at
 * 0x08000000, ELF and BIN as base64), header wiring and a program running
 * (`crates/stm32/tests/firmware/chip.c`: PWM on PA0 at 1 kHz, PC13 blinks).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { decodeReply } from "@/engine/protocol";
import { chipPins } from "@/engine/wasm/engine";
import { firmwareSize } from "@/lib/firmware";
import type { ChipPin } from "./chips";
import { BLACK_PILL, BLUE_PILL, CH32V003_EVT, NUCLEO_F446, stm32PinNames } from "./boards";
import { circuit, netlistOf, partCurrentsAt, R, tran } from "./fixtures";
import { defaultParams, PARTS, type Firmware } from "./registry";

const elf = (name: string) =>
  `base64:${readFileSync(new URL(`../../../../crates/stm32/tests/firmware/${name}.elf`, import.meta.url)).toString("base64")}`;

describe("STM32 boards", () => {
  it("engine pin order", () => {
    for (const chip of ["STM32F103C8", "STM32F401CC", "STM32F446RE"]) {
      const r = decodeReply<ChipPin[]>(chipPins(chip, "{}"));
      if (!("ok" in r)) throw new Error(r.error);
      expect(r.ok.map((q) => q.name)).toEqual(stm32PinNames(chip));
    }
    expect(stm32PinNames("STM32F401CC")).not.toContain("PB11");
  });

  it("every header signal is a port pin or a supply", () => {
    for (const b of [BLUE_PILL, BLACK_PILL]) {
      const engine = stm32PinNames(b.chip);
      expect(b.pins).toHaveLength(44);
      for (const q of b.pins) expect([...engine, "3V3", "5V", "GND", "VBAT", "RESET"]).toContain(q.signal);
      // Pins on the 0.1" grid.
      for (const q of b.pins) expect([q.at[0] % 20, q.at[1] % 20].map(Math.abs)).toEqual([0, 0]);
    }
  });

  it("sizes HEX, ELF and BIN programs from the flash base", () => {
    const fw = PARTS.bluePill.firmware as Firmware;
    // Two bytes at 0x08000010.
    const hex = ":020000040800F2\n:02001000AABB89\n:00000001FF";
    expect(firmwareSize(hex, fw)).toBe(0x12);
    const size = firmwareSize(elf("chip-f103"), fw);
    expect(size).toBeGreaterThan(1000);
    expect(size).toBeLessThan(8000);
    expect(firmwareSize("base64:AAECAw==", fw)).toBe(4);
    expect(() => firmwareSize("base64:AAECAw==", PARTS.arduinoUno.firmware as Firmware)).toThrow(/HEX only/);
  });

  it("wires headers, the 3.3 V rail and the PC13 LED", () => {
    const names = PARTS.bluePill.pinNames as string[];
    const nets = names.map((_, k) => `n${k}`);
    const part = { id: "BP1", kind: "bluePill" as const, at: [0, 0] as [number, number], rot: 0 as const };
    const els = PARTS.bluePill.toElements({ ...part, params: defaultParams("bluePill") }, nets, {
      model: {},
      lib: null,
      open: [],
    });
    const mcu = els.find((e) => e.kind === "logic");
    if (mcu?.kind !== "logic") throw new Error("no MCU");
    expect(mcu.chip).toBe("STM32F103C8");
    expect(mcu.model).toEqual({ VDD: 3.3, HSE: 8e6 });
    const at = (s: string) => mcu.pins[stm32PinNames("STM32F103C8").indexOf(s)];
    expect(at("PA9")).toBe(`n${BLUE_PILL.pins.findIndex((q) => q.signal === "PA9")}`);
    // SWD header pins reach PA13 / PA14.
    expect(at("PA13")).toBe(`n${names.indexOf("DIO")}`);
    const led = els.find((e) => e.id === "BP1:L");
    expect(led?.kind === "resistor" && led.b).toBe(at("PC13"));
    expect(els.some((e) => e.id === "BP1:3V3")).toBe(true);
    expect(els.some((e) => e.id === "BP1:5V")).toBe(true);
  });

  for (const [kind, fw] of [
    ["bluePill", "chip-f103"],
    ["blackPill", "chip-f401"],
  ] as const) {
    it(`runs an ELF program on the ${kind}: PWM on PA0, PC13 LED blinks`, () => {
      const names = PARTS[kind].pinNames as string[];
      const nets = names.map((n) => (n === "A0" ? "pwm" : n === "G" ? "0" : `${n}_net`));
      const s = circuit([{ kind, nets, text: elf(fw) }, R(10e3, "pwm", "0")]);
      const res = tran(netlistOf(s), 5e-3, 1e-6);
      const v = res.nodeVoltages.pwm;
      const rising: number[] = [];
      for (let k = 1; k < v.length; k++) if (v[k - 1] < 1.65 && v[k] >= 1.65) rising.push(res.time[k]);
      expect(rising.length).toBeGreaterThanOrEqual(4);
      expect((rising[rising.length - 1] - rising[rising.length - 2]) * 1e3).toBeCloseTo(1, 4);
      // PC13 low lights the LED (it goes to 3.3 V): the pin swings between the rails.
      const board = kind === "bluePill" ? BLUE_PILL : BLACK_PILL;
      const led = res.nodeVoltages[`${board.pins.find((q) => q.signal === "PC13")!.name}_net`];
      expect(Math.min(...led)).toBeLessThan(0.5);
      expect(Math.max(...led)).toBeGreaterThan(3.2);
    });
  }

  it("runs an ELF program on the Nucleo-F446RE: PWM on A0, USART1 on D8, the SPI clock on LD2", () => {
    const nets = NUCLEO_F446.pins.map((q, k) => (q.signal === "GND" ? "0" : `n${k}`));
    const net = (name: string) => nets[NUCLEO_F446.pins.findIndex((q) => q.name === name)];
    const s = circuit([{ kind: "nucleoF446", nets, text: elf("chip-f446") }, R(10e3, net("A0"), "0")]);
    const { id } = s.parts[0];
    const spice = netlistOf(s);
    const res = tran(spice, 5e-3, 1e-6);
    const rises = (name: string) => {
      const v = res.nodeVoltages[net(name)];
      return res.time.filter((_, k) => k > 0 && v[k - 1] < 1.65 && v[k] >= 1.65);
    };
    const pwm = rises("A0");
    expect((pwm[pwm.length - 1] - pwm[pwm.length - 2]) * 1e3).toBeCloseTo(1, 4);
    expect(rises("D8").length).toBeGreaterThan(20);
    expect(rises("D13").length).toBe(8);
    // Both 3.3 V pins and the 5 V pin carry the board's supplies.
    for (const [name, volts] of [
      ["IOREF", 3.3],
      ["3V3", 3.3],
      ["5V", 5],
    ] as const)
      expect(res.nodeVoltages[net(name)].at(-1)).toBeCloseTo(volts, 6);
    // LD2 hangs from D13 to ground; the open USER button leaves PC13 High.
    expect(spice.elements).toContainEqual(expect.objectContaining({ id: `${id}:L`, a: net("D13"), b: "0" }));
    expect(spice.elements).toContainEqual(expect.objectContaining({ id: `${id}:RPC13`, b: `${id}:PC13` }));
  });

  it("runs a program on the CH32V003 EVT board; an LED pin held Low lights its LED", () => {
    const at = (name: string) => CH32V003_EVT.pins.findIndex((q) => q.name === name);
    const nets = CH32V003_EVT.pins.map((q, k) => (q.signal === "GND" || q.name === "LED1" ? "0" : `n${k}`));
    const s = circuit([{ kind: "ch32v003evt", nets, text: elf("chip-ch32") }]);
    const res = tran(netlistOf(s), 6e-3, 1e-6);
    // The test program's 1 kHz PWM on PC4, on the board's 3.3 V.
    const pwm = res.nodeVoltages[nets[at("PC4")]];
    const up = res.time.filter((_, k) => k > 0 && pwm[k - 1] < 1.65 && pwm[k] >= 1.65);
    expect((up[up.length - 1] - up[up.length - 2]) * 1e3).toBeCloseTo(1, 4);
    expect(res.nodeVoltages[nets[at("VCC")]].at(-1)).toBeCloseTo(3.3, 6);
    // After the pins' currents: LED1, with 1.5 mA through its 1 kΩ, and LED2, whose pin is open.
    const i = partCurrentsAt(s, 1e-6, 1e-7)[s.parts[0].id];
    const [led1, led2] = i.slice(nets.length);
    expect(led1).toBeCloseTo((3.3 - 1.8) / 1e3, 5);
    expect(Math.abs(led2)).toBeLessThan(1e-6);
    expect(i[at("LED1")]).toBeCloseTo(-led1, 9);
  });
});
