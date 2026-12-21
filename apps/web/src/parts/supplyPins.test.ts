/**
 * Displays and the servo run from their own supply pins: with VCC and GND
 * wired and high enough they work, else they stay off. Firmware:
 * crates/avr/tests/firmware (Uno) and engine-core's pic/lcd628 (PIC).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bench } from "@/examples/tests/sim";
import { circuit, V, type Spec } from "./fixtures";
import { LCD_PINS } from "./lcdArt";
import { PIC_DEVICES } from "./picDevices";
import { picPackage, UNO_PINS } from "./registry";

const hex = (path: string) =>
  readFileSync(new URL(`../../../../crates/${path}.hex`, import.meta.url), "utf8");

/** An Uno-type board at `vcc` with its D pins on nets d0–d13. */
const uno = (vcc: number, program: string): Spec => ({
  kind: "arduinoUno",
  id: "MCU",
  nets: UNO_PINS.map((n) => (/^D\d+$/.test(n) ? n.toLowerCase() : n === "GND" ? "0" : "")),
  params: { vcc },
  text: hex(`avr/tests/firmware/${program}`),
});

const PIC_BUS: Record<string, string> = { RB0: "rs", RB1: "e", RB4: "d4", RB5: "d5", RB6: "d6", RB7: "d7" };
const pic = (vcc: number): Spec => ({
  kind: "picmid",
  id: "MCU",
  model: "PIC16F628A",
  nets: picPackage(PIC_DEVICES.find((d) => d.name === "PIC16F628A")!).map((p) =>
    /^Vss/.test(p.name) ? "0" : (PIC_BUS[p.name.split("/")[0]] ?? ""),
  ),
  params: { vcc },
  text: hex("engine-core/tests/firmware/pic/lcd628"),
});

const bus = (from: number, n: number) => Array.from({ length: n }, (_, k) => `d${from + k}`);
const open = (n: number) => Array<string>(n).fill("");

/** Each display on nets `vcc` and `gnd`, driven at `level` V, and how long its program takes to draw. */
const DISPLAYS: Record<
  string,
  (level: number, vcc: string, gnd: string) => { parts: Spec[]; until: number }
> = {
  ks0108: (level, vcc, gnd) => ({
    parts: [
      uno(level, "glcd_ks"),
      {
        kind: "glcd",
        id: "D",
        model: "ks0108",
        nets: [gnd, vcc, "", ...bus(8, 3), ...bus(0, 8), ...bus(11, 3), ...open(3)],
      },
    ],
    until: 0.01,
  }),
  st7920: (level, vcc, gnd) => ({
    parts: [
      uno(level, "glcd_st"),
      {
        kind: "glcd",
        id: "D",
        model: "st7920",
        nets: [gnd, vcc, "", "d10", "d11", "d13", ...open(8), "0", "", "d9", ...open(3)],
      },
    ],
    until: 0.02,
  }),
  st7735: (level, vcc, gnd) => ({
    parts: [
      uno(level, "tft4"),
      {
        kind: "tft",
        id: "D",
        model: "st7735-18",
        nets: [vcc, gnd, "d10", "d9", "d8", "d11", "d13", vcc],
        params: { iface: 0 },
      },
    ],
    until: 0.2,
  }),
  hd44780: (level, vcc, gnd) => ({
    parts: [
      pic(level),
      {
        kind: "lcd",
        id: "D",
        model: "1602",
        nets: LCD_PINS.map(
          (n) =>
            ({ VSS: gnd, VDD: vcc, V0: "0", RW: "0", A: "", K: "", D0: "", D1: "", D2: "", D3: "" })[n] ??
            n.toLowerCase(),
        ),
      },
    ],
    until: 0.06,
  }),
};

/** Whether display `name` is on after its program ran. */
function isOn(name: string, level: number, supply: number | "vcc open" | "gnd open"): boolean {
  const volts = typeof supply === "number" ? supply : 5;
  const { parts, until } = DISPLAYS[name](
    level,
    supply === "vcc open" ? "" : "rail",
    supply === "gnd open" ? "" : "0",
  );
  const bench = new Bench(circuit([...parts, V(volts, "rail")]), 1e-5, {});
  bench.until(until);
  const screen = bench.screen("D");
  return screen !== undefined && "on" in screen && Boolean(screen.on);
}

describe("supply pins of displays and the servo", () => {
  it.each(Object.keys(DISPLAYS))(
    "%s is on with its supply and off without",
    (name) => {
      // The TFT's inputs are 3.3 V ones.
      const level = name === "st7735" ? 3.3 : 5;
      expect(isOn(name, level, 5)).toBe(true);
      expect(["vcc open", "gnd open", 0].map((s) => isOn(name, level, s as 0))).toEqual([
        false,
        false,
        false,
      ]);
    },
    60_000,
  );

  it("a 3.3 V board drives the displays with TTL inputs at 5 V, and those that run from 3.3 V", () => {
    expect(["ks0108", "hd44780", "st7735"].map((n) => isOn(n, 3.3, 5))).toEqual([true, true, true]);
    expect(["st7920", "hd44780", "st7735"].map((n) => isOn(n, 3.3, 3.3))).toEqual([true, true, true]);
    // Below the KS0108B's 4.5 V minimum; 3.3 V under the ST7920's 0.7·VDD.
    expect([isOn("ks0108", 3.3, 3.3), isOn("st7920", 3.3, 5)]).toEqual([false, false]);
  }, 60_000);

  it("a servo without its supply stays where it is, and one that loses it stops", () => {
    const angle = (vcc: Spec[], net: string, level = 5) => {
      const pulses: Spec = {
        kind: "pulseVoltage",
        nets: ["sig", "0"],
        params: { v1: 0, v2: level, period: 20e-3, width: 2.4e-3, rise: 1e-6, fall: 1e-6, delay: 1e-3 },
      };
      const servo: Spec = { kind: "servo", id: "SV", nets: ["0", net, "sig"] };
      const bench = new Bench(circuit([pulses, ...vcc, servo]), 1e-4, {});
      bench.until(0.3);
      return bench.v("SV:angle") / 0.01;
    };
    expect(angle([V(5, "vcc")], "vcc")).toBeCloseTo(180, 3);
    expect(angle([V(6, "vcc")], "vcc", 3.3)).toBeCloseTo(180, 3);
    expect(angle([V(5, "vcc")], "")).toBeCloseTo(90, 3);
    expect(angle([V(2, "vcc")], "vcc")).toBeCloseTo(90, 3);
    // Off at 50 ms, about 47 ms into its turn at 600°/s.
    const cut: Spec = {
      kind: "pulseVoltage",
      nets: ["vcc", "0"],
      params: { v1: 5, v2: 0, period: 1, width: 0.9, rise: 1e-6, fall: 1e-6, delay: 50e-3 },
    };
    const stopped = angle([cut], "vcc");
    expect(stopped).toBeGreaterThan(110);
    expect(stopped).toBeLessThan(125);
  });
});
