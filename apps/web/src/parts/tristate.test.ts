/** Tri-state buffer in the real wasm engine. */
import { describe, expect, it } from "vitest";
import { circuit, dc, netlistOf, R, V } from "./fixtures";

/** Buffer of `model` with A and the enable set; Y pulled to 2.5 V by 10 kΩ from each rail. */
function y(model: string | undefined, a: number, en: number) {
  const s = circuit([
    V(5, "vcc"),
    V(a, "a"),
    V(en, "en"),
    R(10e3, "vcc", "y"),
    R(10e3, "y", "0"),
    { kind: "tristate", model, nets: ["a", "en", "y"] },
  ]);
  return dc(netlistOf(s)).nodeVoltages.y;
}

describe("tri-state buffer", () => {
  it("drives Y from A while enabled (active high) and floats otherwise", () => {
    expect(y(undefined, 5, 5)).toBeGreaterThan(4.9);
    expect(y(undefined, 0, 5)).toBeLessThan(0.1);
    expect(y(undefined, 5, 0)).toBeCloseTo(2.5, 2);
    expect(y(undefined, 0, 0)).toBeCloseTo(2.5, 2);
  });

  it("enables on ~OE low for the 74HC125 type", () => {
    expect(y("low", 5, 0)).toBeGreaterThan(4.9);
    expect(y("low", 0, 0)).toBeLessThan(0.1);
    expect(y("low", 5, 5)).toBeCloseTo(2.5, 2);
  });

  it("lets two buffers share one line, the enabled one wins", () => {
    const s = circuit([
      V(5, "vcc"),
      V(5, "a1"),
      V(0, "a2"),
      V(5, "en1"),
      V(0, "en2"),
      R(10e3, "bus", "0"),
      { kind: "tristate", nets: ["a1", "en1", "bus"] },
      { kind: "tristate", nets: ["a2", "en2", "bus"] },
    ]);
    expect(dc(netlistOf(s)).nodeVoltages.bus).toBeGreaterThan(4.9);
  });
});
