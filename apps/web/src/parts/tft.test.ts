/**
 * TFT modules driven by an Arduino Uno running test firmware
 * (crates/avr/tests/firmware/tft3.c, tft4.c), in the real wasm engine.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ColorFrame, Screen, ShownScreen } from "@/engine/runner";
import { initSync, TransientSession } from "@/engine/wasm/engine";
import { mergeScreens } from "@/lib/screens";
import { circuit, netlistOf } from "./fixtures";
import { UNO_PINS } from "./registry";
import { TFT_TYPES } from "./tft";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

const firmware = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../../crates/avr/tests/firmware/${name}.hex`, import.meta.url)),
    "utf8",
  );

const rgb = (f: ColorFrame, x: number, y: number) =>
  Array.from(f.rgba.slice(4 * (y * f.width + x), 4 * (y * f.width + x) + 3));

/** Uno pins → nets: D8 dc, D9 rst, D10 cs, D11 sda, D13 sck. */
const UNO_NETS = UNO_PINS.map(
  (n) => ({ D8: "dc", D9: "rst", D10: "cs", D11: "sda", D13: "sck", GND: "0", "5V": "vcc" })[n] ?? `${n}_net`,
);

/** Run the Uno program with the TFT `model` until the yellow square (drawn last) shows at `done`, at most `seconds`. */
function frameAfter(
  model: string,
  hex: string,
  iface: number,
  seconds: number,
  done: [number, number],
): ColorFrame {
  const pins = model.startsWith("st7735")
    ? ["vcc", "0", "cs", "rst", "dc", "sda", "sck", "vcc"]
    : ["vcc", "0", "cs", "rst", "dc", "sda", "sck", "vcc", "", "", "", "", "", ""];
  const s = circuit([
    { kind: "arduinoUno", nets: UNO_NETS, text: firmware(hex) },
    { kind: "tft", id: "TFT1", model, nets: pins, params: { iface } },
  ]);
  const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep: 1e-5 }));
  let shown: Record<string, ShownScreen> = {};
  for (let t = 0.01; t <= seconds + 1e-9; t += 0.01) {
    session.advance(t, 1e9);
    shown = mergeScreens(shown, JSON.parse(session.takeScreens()) as Record<string, Screen>);
    const f = shown.TFT1;
    if (f?.type === "frame" && rgb(f, ...done).join() === "255,255,0") break;
  }
  const f = shown.TFT1;
  if (f?.type !== "frame") throw new Error("no frame");
  return f;
}

describe("TFT modules", () => {
  it("an ST7789 on 3-wire 9-bit SPI shows the Uno's rectangles, rotation included", () => {
    const f = frameAfter("st7789-28", "tft3", 1, 0.5, [237, 3]);
    expect(f.on).toBe(true);
    expect([f.width, f.height]).toEqual([240, 320]);
    expect(rgb(f, 10, 10)).toEqual([255, 0, 0]);
    expect(rgb(f, 45, 12)).toEqual([0, 255, 0]);
    expect(rgb(f, 80, 17)).toEqual([0, 0, 255]);
    expect(rgb(f, 120, 20)).toEqual([0, 0, 0]);
    // MY|MV: logical (0..5, 0..5) is memory x 234..239, y 0..5.
    expect(rgb(f, 237, 3)).toEqual([255, 255, 0]);
    expect(rgb(f, 3, 3)).toEqual([0, 0, 0]);
  }, 120_000);

  it("an ST7735 on 4-wire hardware SPI does the same", () => {
    const f = frameAfter("st7735-18", "tft4", 0, 0.2, [125, 3]);
    expect([f.width, f.height]).toEqual([128, 160]);
    expect(rgb(f, 10, 10)).toEqual([255, 0, 0]);
    expect(rgb(f, 80, 17)).toEqual([0, 0, 255]);
    expect(rgb(f, 125, 3)).toEqual([255, 255, 0]);
  }, 120_000);

  it("the bare 14-pin panel needs both supplies, and its backlight LEDs their own", () => {
    const at = { GND: 1, CS: 2, SCK: 4, SDA: 5, RESET: 6, IOVCC: 8, VCI: 9, "LED+": 10 };
    const panel = (changes: Partial<Record<keyof typeof at, string>> = {}) => {
      const nets = ["", "0", "cs", "", "sck", "sda", "rst", "", "3v3", "3v3", "bl", "0", "0", "0"];
      for (const [pin, net] of Object.entries(changes)) nets[at[pin as keyof typeof at]] = net;
      const s = circuit([
        { kind: "battery", id: "V1", nets: ["3v3", "0"], params: { volts: 3.3 } },
        { kind: "tft", id: "TFT1", model: "st7789-fpc", nets, params: {} },
        { kind: "resistor", id: "R1", nets: ["3v3", "bl"], params: { ohms: 10 } },
      ]);
      const elements = netlistOf(s).elements;
      return {
        chip: elements.find((e) => e.kind === "logic"),
        lamps: elements.filter((e) => e.kind === "diode").length,
      };
    };
    const { chip, lamps } = panel();
    // 3-wire whatever the setting, DC unused.
    expect(chip).toMatchObject({
      chip: "st7789",
      pins: ["cs", "sck", "sda", "", "rst"],
      model: { IFACE: 1 },
    });
    expect(chip).toMatchObject({ power: { vdd: "3v3" } });
    expect(lamps).toBe(3);
    for (const open of ["IOVCC", "VCI", "GND"] as const)
      expect(panel({ [open]: "" }).chip).toMatchObject({ power: { vdd: "0", vss: "0" } });
    expect(panel({ "LED+": "" }).lamps).toBe(0);
  });

  it("every type builds", () => {
    expect(TFT_TYPES.map((t) => t.chip)).toContain("st7789");
  });
});
