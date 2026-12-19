/**
 * Graphic LCDs driven by an Arduino Uno running test firmware
 * (crates/avr/tests/firmware/glcd_st.c, glcd_ks.c), in the real wasm engine.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { DotScreen, Screen } from "@/engine/runner";
import { initSync, TransientSession } from "@/engine/wasm/engine";
import { circuit, netlistOf } from "./fixtures";
import { UNO_PINS } from "./registry";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

const firmware = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../../crates/avr/tests/firmware/${name}.hex`, import.meta.url)),
    "utf8",
  );

/** The display after running `hex` with the Uno's D0–D13 on nets d0–d13. */
function screenAfter(model: string, hex: string, lcd: string[], seconds: number): DotScreen {
  const nets = UNO_PINS.map((n) =>
    /^D\d+$/.test(n) ? n.toLowerCase() : n === "GND" ? "0" : n === "5V" ? "vcc" : "",
  );
  const s = circuit([
    { kind: "arduinoUno", nets, text: firmware(hex) },
    { kind: "glcd", id: "G1", model, nets: lcd },
  ]);
  const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep: 1e-5 }));
  session.advance(seconds, 1e9);
  const shown = (JSON.parse(session.takeScreens()) as Record<string, Screen>).G1;
  if (shown?.type !== "dots") throw new Error("no screen");
  return shown;
}

const lit = (s: DotScreen, x: number, y: number) =>
  ((s.pixels[y * 16 + (x >> 3)] >> (7 - (x & 7))) & 1) === 1;

describe("graphic LCDs", () => {
  it("an ST7920 in serial mode shows the Uno's line and block", () => {
    const pins = [
      "0",
      "vcc",
      "",
      "d10",
      "d11",
      "d13",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "0",
      "",
      "d9",
      "",
      "",
      "",
    ];
    const s = screenAfter("st7920", "glcd_st", pins, 0.02);
    expect(s.on).toBe(true);
    expect([0, 64, 127].map((x) => lit(s, x, 10))).toEqual([true, true, true]);
    expect(lit(s, 5, 11)).toBe(false);
    expect([lit(s, 16, 40), lit(s, 31, 47), lit(s, 32, 44), lit(s, 20, 39)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  }, 60_000);

  it("a KS0108 shows page bytes on the half its chip select picks", () => {
    const db = ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7"];
    const pins = ["0", "vcc", "", "d8", "d9", "d10", ...db, "d11", "d12", "d13", "", "", ""];
    const s = screenAfter("ks0108", "glcd_ks", pins, 0.01);
    expect(s.on).toBe(true);
    expect([lit(s, 0, 0), lit(s, 7, 7), lit(s, 8, 0), lit(s, 0, 8)]).toEqual([true, true, false, false]);
    expect([lit(s, 127, 63), lit(s, 127, 62)]).toEqual([true, false]);
  }, 60_000);
});
