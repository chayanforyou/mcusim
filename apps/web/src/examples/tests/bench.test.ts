/** The `Bench` test helper itself: what it reads before running, and pressing buttons. */
import { describe, expect, it } from "vitest";
import { circuit, R, V } from "@/parts/fixtures";
import { Bench } from "./sim";

describe("Bench", () => {
  const s = circuit([
    { ...V(5, "vcc"), id: "V1" },
    { kind: "pushButton", id: "SW1", nets: ["vcc", "out"] },
    { ...R(1e3, "out", "0"), id: "R1" },
    { ...R(500, "vcc", "0"), id: "R2" },
  ]);

  it("reads currents right away, without being run first", () => {
    expect(new Bench(s).current("R2")).toBeCloseTo(10e-3, 9);
  });

  it("presses and releases a push button by its id", () => {
    const b = new Bench(s);
    expect(b.v("out")).toBeCloseTo(0, 3);
    expect(b.press("SW1").for(1e-4).current("R1")).toBeCloseTo(5e-3, 6);
    expect(b.release("SW1").for(1e-4).v("out")).toBeCloseTo(0, 3);
  });
});
