/**
 * Microcontroller parts: firmware checks, the ATmega328P and dsPIC pinouts
 * against the engine, the Uno's header-to-port mapping, and programs running.
 */
import { describe, expect, it } from "vitest";
import { connectivity } from "@/editor/netlist";
import { decodeReply } from "@/engine/protocol";
import { chipPins } from "@/engine/wasm/engine";
import { parseHex } from "@/lib/hex";
import { readFileSync } from "node:fs";
import {
  ATMEGA328P_PACKAGE,
  ATMEGA328P_PINS,
  DSPIC30F2010_PACKAGE,
  DSPIC30F2010_PINS,
  DSPIC30F4013_PINS,
  type ChipPin,
} from "./chips";
import { circuit, netlistOf, R, tran } from "./fixtures";
import type { Part } from "@/editor/model";
import { PIC_DEVICES } from "./picDevices";
import { defaultParams, firmwareInfo, PARTS, picPackage, picPins, UNO_PINS, type Firmware } from "./registry";

/**
 * Timer 1 in CTC mode (OCR1A 1999, clk/8) toggles PB5 (D13) from its
 * compare interrupt: every 1 ms at 16 MHz. Hand-assembled.
 */
const BLINK_1MS = [
  ":100000000C9434000000000000000000000000001C",
  ":1000100000000000000000000000000000000000E0",
  ":100020000000000000000000000000001D9A18956C",
  ":1000300000000000000000000000000000000000C0",
  ":1000400000000000000000000000000000000000B0",
  ":1000500000000000000000000000000000000000A0",
  ":10006000000000000000000000E204B907E0009377",
  ":1000700089000FEC009388000AE00093810002E001",
  ":0800800000936F007894FFCF9C",
  ":00000001FF",
].join("\n");

describe("Intel HEX", () => {
  it("measures the image and follows extended addresses", () => {
    expect(parseHex(BLINK_1MS).size).toBe(0x88);
    expect(parseHex(":020000040001F9\n:0100000055AA\n:00000001FF").size).toBe(0x10001);
  });

  it("says what is wrong", () => {
    expect(() => parseHex(":0100000055AB\n")).toThrow(/line 1: checksum/);
    expect(() => parseHex("hello")).toThrow(/not an Intel HEX record/);
    expect(() => parseHex("\n\n")).toThrow(/no records/);
  });
});

describe("ATmega328P parts", () => {
  it("pinout matches the engine", () => {
    const r = decodeReply<ChipPin[]>(chipPins("atmega328p", "{}"));
    if (!("ok" in r)) throw new Error(r.error);
    expect(ATMEGA328P_PINS.map(({ name, kind }) => ({ name, kind }))).toEqual(r.ok);
  });

  it("Uno headers map onto the ports; open pins stay unconnected", () => {
    const nets = UNO_PINS.map((n, k) => `n${k}`);
    const part = { id: "UNO1", kind: "arduinoUno" as const, at: [0, 0] as [number, number], rot: 0 as const };
    const open = UNO_PINS.map((_, k) => k).filter((k) => ![0, 1, 9, 14, 21, 22].includes(k));
    const els = PARTS.arduinoUno.toElements(
      { ...part, params: defaultParams("arduinoUno"), text: BLINK_1MS },
      nets,
      { model: {}, lib: null, open },
    );
    const mcu = els.find((e) => e.kind === "logic");
    if (mcu?.kind !== "logic") throw new Error("no MCU");
    expect(mcu.firmware).toBe(BLINK_1MS);
    const at = (pin: string) => mcu.pins[ATMEGA328P_PINS.findIndex((p) => p.name === pin)];
    expect([at("PD0"), at("PD1"), at("PB1"), at("PC0")]).toEqual(["n0", "n1", "n9", "n14"]);
    expect([at("PD2"), at("PB0"), at("PB6"), at("AREF")]).toEqual(["", "", "", ""]);
    // D13 is open but still drives the on-board LED.
    expect(at("PB5")).toBe("UNO1:D13");
    // The L LED behind its op-amp follower (`LB`), as a linear load.
    expect(els.map((e) => e.id)).toEqual(["UNO1", "UNO1:LB", "UNO1:L", "UNO1:5V", "UNO1:GND0"]);
  });

  it("Nano and Pro Mini use the TQFP chip; shared pins are joined", () => {
    for (const kind of ["arduinoNano", "arduinoProMini"] as const) {
      const names = PARTS[kind].pinNames as string[];
      const nets = names.map((_, k) => `n${k}`);
      const part = {
        id: "B1",
        kind,
        at: [0, 0] as [number, number],
        rot: 0 as const,
        params: defaultParams(kind),
      };
      const els = PARTS[kind].toElements(part, nets, { model: {}, lib: null, open: [] });
      const mcu = els.find((e) => e.kind === "logic");
      if (mcu?.kind !== "logic") throw new Error("no MCU");
      expect(mcu.chip).toBe("atmega328p-au");
      expect(mcu.pins).toHaveLength(25);
      // A7 reaches ADC7; both RESET/RST pins are left out; GND pins tied to ground.
      expect(mcu.pins[24]).toBe(`n${names.indexOf("A7")}`);
      expect(els.filter((e) => e.id.startsWith("B1:GND")).length).toBeGreaterThan(0);
    }
    const r = decodeReply<ChipPin[]>(chipPins("atmega328p-au", "{}"));
    if (!("ok" in r)) throw new Error(r.error);
    expect(r.ok.slice(23).map((q) => q.name)).toEqual(["ADC6", "ADC7"]);
  });

  it("Uno SCL/SDA are joined to A5/A4", () => {
    const nets = UNO_PINS.map((n, k) => `n${k}`);
    const part = {
      id: "U",
      kind: "arduinoUno" as const,
      at: [0, 0] as [number, number],
      rot: 0 as const,
      params: defaultParams("arduinoUno"),
    };
    const els = PARTS.arduinoUno.toElements(part, nets, { model: {}, lib: null, open: [] });
    const ties = els.flatMap((e) =>
      e.kind === "voltageSource" && e.id.startsWith("U:J") ? [[e.pos, e.neg]] : [],
    );
    const at = (n: string) => `n${UNO_PINS.lastIndexOf(n)}`;
    const first = (n: string) => `n${UNO_PINS.indexOf(n)}`;
    expect(ties).toEqual(
      expect.arrayContaining([
        [at("SCL"), first("A5")],
        [at("SDA"), first("A4")],
        [at("IOREF"), first("5V")],
      ]),
    );
    expect(els.some((e) => e.id === "U:3V3")).toBe(true);
  });

  it("a bad program leaves the part out with a warning", () => {
    const s = circuit([{ kind: "atmega328p", nets: ATMEGA328P_PACKAGE.map((_, k) => `p${k}`), text: ":00" }]);
    const { warnings, netlist } = connectivity(s);
    expect(netlist.elements.some((e) => e.kind === "logic")).toBe(false);
    expect(warnings.join()).toMatch(/firmware: line 1/);
  });

  it("runs a program on the Uno: D13 toggles every millisecond", () => {
    const nets = UNO_PINS.map((n) => (n === "D13" ? "led" : n === "GND" ? "0" : `${n}_net`));
    const s = circuit([{ kind: "arduinoUno", nets, text: BLINK_1MS }, R(10e3, "led", "0")]);
    const res = tran(netlistOf(s), 5.5e-3, 10e-6);
    const v = res.nodeVoltages.led;
    const edges: number[] = [];
    for (let k = 1; k < v.length; k++) {
      if ((v[k - 1] - 2.5) * (v[k] - 2.5) < 0) edges.push(res.time[k]);
    }
    expect(edges.length).toBe(5);
    edges.slice(1).forEach((t, k) => expect(t - edges[k]).toBeCloseTo(1e-3, 6));
    // The on-board LED carries current while D13 is high.
    expect(Math.max(...res.nodeVoltages["UNO1:L"])).toBeGreaterThan(1.5);
  });
});

/** dsPIC test program (crates/engine-core/tests/firmware/dspic/pwm.s): PWM1
 * complementary pair, period 100 Tcy, 45 Tcy high each after dead time. */
const DSPIC_PWM = readFileSync(
  new URL("../../../../crates/engine-core/tests/firmware/dspic/pwm.hex", import.meta.url),
  "utf8",
);

describe("dsPIC30F parts", () => {
  it("pinouts match the engine", () => {
    for (const [chip, pins] of [
      ["dsPIC30F2010", DSPIC30F2010_PINS],
      ["dsPIC30F4013", DSPIC30F4013_PINS],
    ] as const) {
      const r = decodeReply<ChipPin[]>(chipPins(chip, "{}"));
      if (!("ok" in r)) throw new Error(r.error);
      expect(pins.map(({ name, kind }) => ({ name, kind }))).toEqual(r.ok);
    }
  });

  it("counts program memory only, in device bytes", () => {
    // One program word at 0 and a configuration word at 0xF80000 (HEX 0x1F00000).
    const hex = ":02000000AABB99\n:0200000401F009\n:02000000FFFF00\n:00000001FF";
    expect(parseHex(hex, 4 * 4096).size).toBe(2);
    expect(parseHex(hex).size).toBe(0x1f00002);
    const fw = PARTS.dspic30f2010.firmware as Firmware;
    expect(fw && fw.flash * (fw.scale ?? 1)).toBe(12 * 1024);
  });

  it("runs the PWM program: RE1 switches at 245.76 kHz", () => {
    const nets = DSPIC30F2010_PACKAGE.map((p) =>
      p.nc ? "" : p.name === "RE1" ? "h" : p.name === "RE0" ? "l" : `${p.name}_n`,
    );
    const s = circuit([
      { kind: "dspic30f2010", nets, text: DSPIC_PWM },
      R(10e3, "h", "0"),
      R(10e3, "l", "0"),
    ]);
    const res = tran(netlistOf(s), 30e-6, 2e-9);
    const v = res.nodeVoltages.h;
    const rising: number[] = [];
    for (let k = 1; k < v.length; k++) if (v[k - 1] < 2.5 && v[k] >= 2.5) rising.push(res.time[k]);
    expect(rising.length).toBeGreaterThan(5);
    const tcy = 1 / 24.576e6;
    expect((rising[rising.length - 1] - rising[rising.length - 2]) / tcy).toBeCloseTo(100, 0);
  });
});

/** PIC test program (crates/engine-core/tests/firmware/pic/pwm877.asm): CCP1 PWM, 50 µs period. */
const PIC_PWM = readFileSync(
  new URL("../../../../crates/engine-core/tests/firmware/pic/pwm877.hex", import.meta.url),
  "utf8",
);

describe("PIC12F/16F part", () => {
  it("pinouts match the engine for every device", () => {
    for (const d of PIC_DEVICES) {
      const r = decodeReply<ChipPin[]>(chipPins(d.name, "{}"));
      if (!("ok" in r)) throw new Error(r.error);
      expect(picPins(d).map(({ name, kind }) => ({ name: name.split("/")[0], kind }))).toEqual(r.ok);
    }
  });

  it("sizes program memory by the chosen device", () => {
    const part: Part = { id: "U1", kind: "picmid", at: [0, 0], rot: 0, params: {}, model: "PIC12F675" };
    expect(firmwareInfo(PARTS.picmid, part)?.flash).toBe(2048);
    expect(firmwareInfo(PARTS.picmid, { ...part, model: "PIC16F877A" })?.flash).toBe(16384);
  });

  it("runs a PWM program: RC2 rises every 50 µs", () => {
    const pins = picPackage(PIC_DEVICES.find((d) => d.name === "PIC16F877A")!);
    const nets = pins.map((p) =>
      p.nc ? "" : p.name.startsWith("RC2") ? "pwm" : `${p.name.split("/")[0]}_n`,
    );
    const s = circuit([{ kind: "picmid", model: "PIC16F877A", nets, text: PIC_PWM }, R(10e3, "pwm", "0")]);
    const res = tran(netlistOf(s), 300e-6, 1e-7);
    const v = res.nodeVoltages.pwm;
    const rising: number[] = [];
    for (let k = 1; k < v.length; k++) if (v[k - 1] < 2.5 && v[k] >= 2.5) rising.push(res.time[k]);
    expect(rising.length).toBeGreaterThan(4);
    expect((rising[rising.length - 1] - rising[rising.length - 2]) * 1e6).toBeCloseTo(50, 0);
  });
});
