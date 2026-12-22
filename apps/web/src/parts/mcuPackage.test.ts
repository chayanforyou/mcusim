/**
 * Supply, reset and oscillator pins of microcontroller packages
 * (`mcuPackage.ts`): reset and supply behaviour in the engine, passive
 * circuitry around it. Unwired, they add nothing.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Part } from "@/editor/model";
import type { ElementSpec, Netlist, TranResult } from "@/engine/protocol";
import { circuit, netlistOf, partCurrentsAt, R, tran, V, type Spec } from "./fixtures";
import { stm32PinNames } from "./boards";
import { clockInUse, crystalClock, PACKAGE_MODELS } from "./mcuPackage";
import { defaultParams, pinNamesOf, stm32Tolerant, type PartKind } from "./registry";

/** Nets for an MCU part's package pins by name ("" = unwired; repeated names all get the net). */
function mcu(kind: PartKind, by: Record<string, string>, model?: string, text?: string): Spec {
  const part: Part = {
    id: "U1",
    kind,
    at: [0, 0],
    rot: 0,
    params: defaultParams(kind),
    ...(model ? { model } : {}),
  };
  return { kind, id: "U1", model, text, nets: pinNamesOf(part)!.map((n) => by[n] ?? "") };
}

/**
 * ATmega328P program: PB5 (D13) high, about 48 µs of delay loop at 16 MHz,
 * PB5 low, stop. Hand-encoded: sbi DDRB,5; sbi PORTB,5; ldi r16,255;
 * dec r16; brne .-4; cbi PORTB,5; rjmp .
 */
const PULSE = (() => {
  const words = [0x9a25, 0x9a2d, 0xef0f, 0x950a, 0xf7f1, 0x982d, 0xcfff];
  const rec = [2 * words.length, 0, 0, 0, ...words.flatMap((w) => [w & 0xff, w >> 8])];
  const sum = -rec.reduce((a, b) => a + b, 0) & 0xff;
  const hex = [...rec, sum].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join("");
  return `:${hex}\n:00000001FF\n`;
})();

/** A source on `net` at `high` V, pulled to 0 V from `from` for `width` s (100 ns edges). */
const lowPulse = (net: string, high: number, from: number, width: number): ElementSpec => ({
  kind: "voltageSource",
  id: "VRESET",
  pos: net,
  neg: "0",
  volts: { shape: "pulse", v1: high, v2: 0, delay: from, rise: 1e-7, fall: 1e-7, width, period: 1 },
});

/** Voltage of `node` at the last point at or before `t`. */
function at(r: TranResult, node: string, t: number): number {
  const k = r.time.findLastIndex((x) => x <= t);
  return r.nodeVoltages[node][k];
}

/** Rising and falling crossings of `level` on `node`. */
function edges(r: TranResult, node: string, level: number): { t: number; up: boolean }[] {
  const v = r.nodeVoltages[node];
  return r.time.flatMap((t, k) =>
    k > 0 && v[k - 1] < level !== v[k] < level ? [{ t, up: v[k] >= level }] : [],
  );
}

/** Runs `net` plus a reset pulse; `led` sits on 10 kΩ to 2.5 V, so a floating pin reads 2.5 V. */
function pulsed(net: Netlist, reset: string, tstop: number): TranResult {
  net.elements.push(lowPulse(reset, 5, 100e-6, 50e-6));
  return tran(net, tstop, 1e-7);
}

/** High pulses on `led` (rise time, width) and its level while held, for a reset from 100 to 150 µs. */
function checkReset(r: TranResult) {
  const up = edges(r, "led", 4).filter((e) => e.up);
  const down = edges(r, "led", 4).filter((e) => !e.up);
  expect(up).toHaveLength(2);
  expect(up[0].t).toBeLessThan(1e-6);
  // Released at 150.1–150.2 µs: the program starts again from the top.
  expect(up[1].t - 150.2e-6).toBeLessThan(1e-6);
  expect(up[1].t).toBeGreaterThan(150.1e-6);
  const widths = up.map((u) => down.find((d) => d.t > u.t)!.t - u.t);
  expect(widths[0]).toBeCloseTo(48e-6, 5);
  expect(Math.abs(widths[1] - widths[0])).toBeLessThan(1e-7);
  expect(at(r, "led", 99e-6)).toBeLessThan(0.1);
  expect(at(r, "led", 120e-6)).toBeCloseTo(2.5, 2);
  expect(at(r, "led", 290e-6)).toBeLessThan(0.1);
}

describe("MCU package pins", () => {
  it("add nothing while unwired", () => {
    for (const [kind, model] of [
      ["atmega328p", undefined],
      ["dspic30f2010", undefined],
      ["dspic30f4013", undefined],
      ["picmid", "PIC16F877A"],
    ] as const) {
      const s = circuit([V(5, "a"), R(1e3, "a", "0"), mcu(kind, {}, model)]);
      expect(
        netlistOf(s)
          .elements.filter((e) => e.id.startsWith("U1"))
          .map((e) => e.id),
      ).toEqual(["U1"]);
      // Nor reset or supply nets on the engine element.
      expect(netlistOf(s).elements.find((e) => e.id === "U1")).not.toHaveProperty("power");
    }
  });

  it("a crystal and two capacitors on dedicated oscillator pins solve (they used to leave floating nodes)", () => {
    const s = circuit([
      mcu("picmid", { OSC1: "x1", OSC2: "x2" }, "PIC16F877A"),
      { kind: "crystal", nets: ["x1", "x2"] },
      { kind: "capacitor", nets: ["x1", "0"], params: { farads: 22e-12 } },
      { kind: "capacitor", nets: ["x2", "0"], params: { farads: 22e-12 } },
    ]);
    const r = tran(netlistOf(s), 2e-6, 1e-8);
    expect(Math.max(...r.nodeVoltages.x1.map(Math.abs))).toBeLessThan(1e-3);
  });

  it("ATmega328P RESET has its internal pull-up (40 kΩ, to VCC or to the configured supply)", () => {
    // RESET to ground through 10 kΩ: 5 V · 10k / 50k (the 10 MΩ leak is negligible).
    const alone = circuit([mcu("atmega328p", { RESET: "rst" }), R(10e3, "rst", "0")]);
    expect(tran(netlistOf(alone), 1e-6, 1e-7).nodeVoltages.rst.at(-1)).toBeCloseTo(1, 2);
    // With VCC wired the pull-up goes to that pin's net.
    const powered = circuit([
      mcu("atmega328p", { RESET: "rst", VCC: "v", GND: "0" }),
      V(3.3, "v"),
      R(10e3, "rst", "0"),
    ]);
    expect(tran(netlistOf(powered), 1e-6, 1e-7).nodeVoltages.rst.at(-1)).toBeCloseTo(0.66, 2);
  });

  it("PIC MCLR has no internal pull-up", () => {
    const s = circuit([mcu("picmid", { MCLR: "mclr" }, "PIC16F877A"), R(10e3, "mclr", "0")]);
    expect(netlistOf(s).elements.map((e) => e.id)).not.toContain("U1:RST");
  });

  it("VDD and VSS wired: both VDD pins joined, the run current drawn from them", () => {
    // PIC16F877A: VDD on pins 11 and 32, VSS on 12 and 31.
    const s = circuit([V(5, "v"), mcu("picmid", { VDD: "v", VSS: "0" }, "PIC16F877A")]);
    const i = partCurrentsAt(s, 1e-6, 1e-7).U1;
    const names = pinNamesOf(s.parts.find((p) => p.id === "U1")!)!;
    const at = (n: string) => names.flatMap((m, k) => (m === n ? [i[k]] : []));
    // 1.6 mA at 5 V (PIC16F877A IDD typ, DS39582C).
    expect(at("VDD").reduce((a, b) => a + b, 0)).toBeCloseTo(1.6e-3, 7);
    expect(at("VSS").reduce((a, b) => a + b, 0)).toBeCloseTo(-1.6e-3, 7);
    // Only pin 11 on the supply: pin 32 follows it through the 0.1 Ω join.
    const one = mcu("picmid", { VSS: "0" }, "PIC16F877A");
    one.nets[10] = "v";
    one.nets[31] = "v2";
    const r = tran(netlistOf(circuit([V(5, "v"), R(100, "v2", "0"), one])), 1e-6, 1e-7);
    expect(r.nodeVoltages.v2.at(-1)).toBeCloseTo(5 * (100 / 100.1), 4);
  });

  it("STC8G1K08A draws the manual's run current for its clock and supply", () => {
    const idd = (clock: number, vcc: number) => {
      const u = { ...mcu("stc8g1k08a", { VCC: "v", GND: "0" }), params: { clock, vcc } };
      const r = netlistOf(circuit([V(vcc, "v"), u])).elements.find((e) => e.id === "U1:IDD");
      return vcc / (r as { ohms: number }).ohms;
    };
    // Manual of 2025-03-04, Appendix E: 3.16 mA at 24 MHz and 3.3 V, 3.27 at 5 V.
    expect(idd(24e6, 3.3)).toBeCloseTo(3.16e-3, 7);
    expect(idd(24e6, 5)).toBeCloseTo(3.27e-3, 7);
    expect(idd(12e6, 3.3)).toBeCloseTo(2.09e-3, 7);
    // Between the table's rows and supplies: on a line.
    expect(idd(9e6, 3.3)).toBeCloseTo((1.49e-3 + 2.09e-3) / 2, 7);
    expect(idd(6e6, 4.15)).toBeCloseTo((1.49e-3 + 1.59e-3) / 2, 7);
  });

  it("RESET held low stops the program and floats its pins; released, it starts again", () => {
    const s = circuit([
      mcu("atmega328p", { RESET: "rst", PB5: "led" }, undefined, PULSE),
      V(2.5, "half"),
      R(10e3, "led", "half"),
    ]);
    const net = netlistOf(s);
    expect(net.elements.find((e) => e.id === "U1")).toMatchObject({ power: { reset: "rst" } });
    checkReset(pulsed(net, "rst", 300e-6));
  });

  it("VDD wired to 3.3 V: outputs drive 3.3 V highs", () => {
    const s = circuit([
      mcu("atmega328p", { VCC: "v", GND: "0", PB5: "led" }, undefined, PULSE),
      V(3.3, "v"),
      R(10e3, "led", "0"),
    ]);
    const net = netlistOf(s);
    expect(net.elements.find((e) => e.id === "U1")).toMatchObject({ power: { vdd: "v", vss: "gnd" } });
    const r = tran(net, 60e-6, 1e-7);
    // 30 Ω output resistance into 10 kΩ.
    expect(at(r, "led", 20e-6)).toBeCloseTo((3.3 * 10e3) / 10030, 3);
    expect(at(r, "led", 55e-6)).toBeLessThan(0.01);
  });

  it("VDD at 0 V: the chip does not run and its pins float", () => {
    const s = circuit([
      mcu("atmega328p", { VCC: "v", GND: "0", PB5: "led" }, undefined, PULSE),
      V(0, "v"),
      V(2.5, "half"),
      R(10e3, "led", "half"),
    ]);
    const r = tran(netlistOf(s), 100e-6, 1e-7);
    expect(Math.max(...r.nodeVoltages.led.map((v) => Math.abs(v - 2.5)))).toBeLessThan(0.01);
  });

  it("Black Pill NRST: no board pull-up fitted, the F401's own 40 kΩ (DS9716 Table 57)", () => {
    const net = netlistOf(circuit([mcu("blackPill", { R: "rst" })]));
    expect(net.elements.find((e) => e.id === "U1:RRST")).toMatchObject({ b: "rst", ohms: 40e3 });
  });

  it("a board's RESET header resets its MCU (10 kΩ pull-up on the board)", () => {
    const s = circuit([
      mcu("arduinoUno", { RESET: "rst", D13: "led" }, undefined, PULSE),
      V(2.5, "half"),
      R(10e3, "led", "half"),
    ]);
    const net = netlistOf(s);
    expect(net.elements.find((e) => e.id === "U1")).toMatchObject({ power: { reset: "rst" } });
    expect(net.elements.find((e) => e.id === "U1:RRST")).toMatchObject({ b: "rst", ohms: 10e3 });
    checkReset(pulsed(net, "rst", 300e-6));
    // Left to its pull-up, it runs.
    const free = tran(netlistOf(s), 30e-6, 1e-7);
    expect(at(free, "led", 20e-6)).toBeGreaterThan(4.9);
  });

  it("VDD and VSS wired: a port pin's current flows through them, and the pin currents sum to zero", () => {
    // PB5 sources 2.5 V / 1030 Ω while high (to 48 µs), then sinks it.
    const s = circuit([
      mcu("atmega328p", { VCC: "v", GND: "0", PB5: "pin" }, undefined, PULSE),
      V(5, "v"),
      V(2.5, "mid"),
      R(1e3, "pin", "mid"),
    ]);
    const names = pinNamesOf(s.parts.find((p) => p.id === "U1")!)!;
    const load = 2.5 / 1030;
    const idd = PACKAGE_MODELS.avr.run; // the run current at 5 V
    for (const [t, sign] of [
      [20e-6, 1],
      [60e-6, -1],
    ]) {
      const i = partCurrentsAt(s, t, 1e-7).U1;
      const sum = (n: string) => names.reduce((a, m, k) => a + (m === n ? i[k] : 0), 0);
      expect(sum("PB5")).toBeCloseTo(-sign * load, 7);
      // Sourcing comes in at VCC; sinking leaves at GND.
      expect(sum("VCC")).toBeCloseTo(idd + (sign > 0 ? load : 0), 7);
      expect(sum("GND")).toBeCloseTo(-idd - (sign < 0 ? load : 0), 7);
      expect(i.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 9);
    }
  });

  it("ESP8266 boards: RST resets and EN (CH_PD) enables the chip, with the schematics' pull-ups", () => {
    // The ESP-01 / ESP-01S parts have neither terminal: always enabled, never powered by pins.
    const build = (kind: PartKind) => netlistOf(circuit([mcu(kind, { RST: "rst", EN: "en" })])).elements;
    for (const [kind, rst, en] of [["nodemcu", 12e3, 12e3]] as const) {
      const net = build(kind);
      expect(net.find((e) => e.id === "U1")).toMatchObject({ power: { reset: "rst", enable: "en" } });
      expect(net.find((e) => e.id === "U1:RRST")).toMatchObject({ b: "rst", ohms: rst });
      const ren = net.find((e) => e.id === "U1:REN");
      expect(ren).toMatchObject({ b: "en", ohms: en });
    }
    // The D1 mini has no EN header pin (its 12 kΩ CH_EN pull-up stays on the board).
    const d1 = build("d1mini");
    expect(d1.find((e) => e.id === "U1")).toMatchObject({ power: { reset: "rst" } });
    expect(d1.find((e) => e.id === "U1:RRST")).toMatchObject({ ohms: 12e3 });
    // Unwired: neither.
    for (const kind of ["nodemcu", "esp01", "esp01s"] as const) {
      const open = netlistOf(circuit([mcu(kind, {})]));
      expect(open.elements.find((e) => e.id === "U1")).not.toHaveProperty("power");
    }
  });

  it("a crystal on XTAL1 / XTAL2 sets the clock: 8 MHz on a part set to 16 MHz runs at half speed", () => {
    const run = (crystal: boolean, ends = ["x1", "x2"]) => {
      const net = netlistOf(
        circuit([
          mcu("atmega328p", { PB5: "led", PB6: "x1", PB7: "x2" }, undefined, PULSE),
          ...(crystal ? [{ kind: "crystal", model: "8 MHz", nets: ends } as Spec] : []),
          R(1e6, "x1", "0"),
          R(1e6, "x2", "0"),
          V(2.5, "half"),
          R(10e3, "led", "half"),
        ]),
      );
      const r = tran(net, 150e-6, 1e-7);
      const [up, down] = [true, false].map((u) => edges(r, "led", 4).find((e) => e.up === u)!.t);
      return down - up;
    };
    expect(run(true)).toBeCloseTo(96e-6, 5);
    // Without it, or with it elsewhere, the setting holds.
    expect(run(false)).toBeCloseTo(48e-6, 5);
    expect(run(true, ["x1", "0"])).toBeCloseTo(48e-6, 5);
  });

  it("crystalClock follows the engine's rule on the shared fixture", () => {
    const fixture = JSON.parse(
      readFileSync(
        new URL("../../../../crates/engine-core/tests/data/crystal_clock.json", import.meta.url),
        "utf8",
      ),
    ) as { netlist: Netlist; expect: Record<string, [string, number] | null> };
    for (const [id, want] of Object.entries(fixture.expect)) {
      const got = crystalClock(fixture.netlist.elements, id);
      if (want === null) expect(got, id).toBeUndefined();
      else {
        expect(got?.crystal, id).toBe(want[0]);
        expect(got!.hz).toBeCloseTo(want[1], 6);
      }
    }
  });

  it("the inspector's clock: the crystal's across the oscillator pins, else the setting", () => {
    const parts = (
      crystal: boolean,
      kind: PartKind = "atmega328p",
      by: Record<string, string> = { PB6: "x1", PB7: "x2" },
    ) => {
      const s = circuit([
        mcu(kind, by),
        ...(crystal ? [{ kind: "crystal", id: "Y1", model: "8 MHz", nets: ["x2", "x1"] } as Spec] : []),
        R(1e6, "x1", "0"),
        R(1e6, "x2", "0"),
      ]);
      return clockInUse(
        s.parts.find((p) => p.id === "U1")!,
        netlistOf(s).elements,
      );
    };
    const xtal = parts(true);
    expect(xtal?.crystal).toBe("Y1");
    expect(xtal!.hz).toBeCloseTo(8e6, -2);
    expect(parts(false)).toEqual({ hz: 16e6 });
    // dsPIC: OSC1 / OSC2; FCY then follows from the FOSC word.
    const ds = parts(true, "dspic30f2010", { OSC1: "x1", RC15: "x2" });
    expect(ds).toMatchObject({ crystal: "Y1", fcyByFosc: true });
  });

  it("STM32 boards mark their 5 V tolerant (FT) pins", () => {
    // DS5319 Table 5 (F103, LQFP48) and DS9716 Table 8 (F401: every I/O FT).
    for (const [pin, ft] of [
      ["PA0", false],
      ["PA7", false],
      ["PA8", true],
      ["PA15", true],
      ["PB1", false],
      ["PB2", true],
      ["PB5", false],
      ["PB6", true],
      ["PC13", false],
      ["PD0", false],
    ] as const)
      expect(stm32Tolerant("STM32F103C8", pin), pin).toBe(ft);
    expect(stm32Tolerant("STM32F401CC", "PA0")).toBe(true);
    // DS10693 Rev 11 table 10: PA4 and PA5 are TTa (3.3 V), the rest FT.
    expect(stm32PinNames("STM32F446RE").filter((s) => !stm32Tolerant("STM32F446RE", s))).toEqual([
      "PA4",
      "PA5",
    ]);
    const e = netlistOf(circuit([mcu("bluePill", {})])).elements.find((x) => x.id === "U1");
    expect(e?.kind === "logic" && Array.isArray(e.tolerant) && e.tolerant.length === e.pins.length).toBe(
      true,
    );
  });

  it("the ATmega328P's Brown-out setting reaches the engine (BOD), off by default", () => {
    const part = (bod?: number) => {
      const s = circuit([mcu("atmega328p", { PB5: "x" }), R(1e3, "x", "0")]);
      if (bod !== undefined) s.parts[0].params.bod = bod;
      return netlistOf(s).elements.find((x) => x.id === "U1");
    };
    expect(part()).toMatchObject({ model: { VCC: 5 } });
    expect(part()).not.toMatchObject({ model: { BOD: expect.anything() } });
    expect(part(4.3)).toMatchObject({ model: { BOD: 4.3 } });
  });
});
