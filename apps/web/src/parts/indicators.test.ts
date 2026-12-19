/** Buzzer, RGB LED and LED bar graph in the real wasm engine. */
import { describe, expect, it } from "vitest";
import type { Part } from "@/editor/model";
import { circuit, dc, netlistOf, partCurrentsAt, R, V } from "./fixtures";
import { rgbMix, sounding } from "./indicators";

const part = (model: string) => ({ model }) as Part;

describe("buzzer", () => {
  it("active: about 30 mA at 5 V one way round, nothing the other, and it sounds", () => {
    const i = (v: number) =>
      partCurrentsAt(circuit([V(v, "a"), { kind: "buzzer", id: "BZ1", nets: ["a", "0"] }]), 1e-4).BZ1[0];
    expect(i(5)).toBeGreaterThan(25e-3);
    expect(i(5)).toBeLessThan(35e-3);
    expect(Math.abs(i(-5))).toBeLessThan(1e-6);
    expect(sounding(part("active"), i(5))).toBe(true);
    expect(sounding(part("active"), i(-5))).toBe(false);
  });

  it("passive: a 16 Ω coil, sounding while driven either way", () => {
    const s = circuit([V(1, "a"), { kind: "buzzer", id: "BZ1", model: "passive", nets: ["a", "0"] }]);
    const i = partCurrentsAt(s, 1e-3).BZ1[0];
    expect(i).toBeCloseTo(1 / 16, 3);
    expect(sounding(part("passive"), -i)).toBe(true);
    expect(sounding(part("passive"), 1e-3)).toBe(false);
  });
});

describe("RGB LED", () => {
  it("common cathode: each colour lights from its own anode pin", () => {
    const s = circuit([
      V(5, "vcc"),
      R(330, "vcc", "r"),
      R(330, "vcc", "b"),
      { kind: "rgbLed", id: "LED1", nets: ["r", "", "b", "0"] },
    ]);
    const i = partCurrentsAt(s, 1e-4).LED1;
    // Red drops less than blue, so it carries more through the same resistor.
    expect(i[0]).toBeGreaterThan(8e-3);
    expect(i[2]).toBeGreaterThan(4e-3);
    expect(i[2]).toBeLessThan(i[0]);
    expect(i[3]).toBeCloseTo(-(i[0] + i[2]), 9);
    expect(i.slice(4)).toEqual([i[0], 0, i[2]]);
    expect(rgbMix(i.slice(4))).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    expect(rgbMix([0, 0, 0])).toBeNull();
  });

  it("common anode: a colour lights when its pin is pulled low", () => {
    const s = circuit([
      V(5, "vcc"),
      R(330, "g", "0"),
      { kind: "rgbLed", id: "LED1", model: "ca", nets: ["", "g", "", "vcc"] },
    ]);
    const v = dc(netlistOf(s)).nodeVoltages;
    expect(5 - v.g).toBeGreaterThan(1.8);
    expect(5 - v.g).toBeLessThan(2.6);
    expect(partCurrentsAt(s, 1e-4).LED1[5]).toBeGreaterThan(5e-3);
  });
});

describe("LED bar graph", () => {
  it("lights only the segments that are wired and driven", () => {
    const nets = Array.from({ length: 20 }, () => "");
    nets[0] = "a1";
    nets[10] = "0";
    nets[3] = "a4";
    nets[13] = "0";
    const s = circuit([
      V(5, "vcc"),
      R(220, "vcc", "a1"),
      R(1e6, "vcc", "a4"),
      { kind: "ledBar", id: "BAR1", nets },
    ]);
    const i = partCurrentsAt(s, 1e-4).BAR1;
    expect(i[0]).toBeGreaterThan(10e-3);
    expect(i[3]).toBeLessThan(10e-6);
    expect(i[10]).toBeCloseTo(-i[0], 12);
    expect(i.filter((x) => x !== 0)).toHaveLength(4);
  });
});
