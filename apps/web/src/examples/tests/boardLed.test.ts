/**
 * On-board LEDs must not slow a run down: SPI's clock on the Uno's D13 toggles at MHz, and a diode
 * there made the solver take tiny nonlinear steps at every edge (16.7 s wall per 20 ms simulated
 * for a TFT, against 0.66 s on the bare chip).
 */
import { describe, expect, it } from "vitest";
import type { ElementSpec } from "@/engine/protocol";
import { TransientSession } from "@/engine/wasm/engine";
import { netlistOf } from "@/parts/fixtures";
import { Bench, example, LED_ON } from "./sim";

/** Wall time (ms) to simulate 20 ms of `elements`. */
function wall(elements: ElementSpec[]): number {
  const s = new TransientSession(JSON.stringify({ elements }), JSON.stringify({ tstep: 1e-5 }));
  const t0 = performance.now();
  while (s.time() < 20e-3) s.advance(20e-3, 1e6);
  const ms = performance.now() - t0;
  s.free();
  return ms;
}

describe("on-board LEDs", () => {
  it("cost next to nothing on a pin clocking SPI (Uno D13)", () => {
    const { elements } = netlistOf(example("avr-matrix-clock"));
    const board = /^U1:(L|LB|RL)$/;
    expect(elements.some((e) => board.test(e.id))).toBe(true);
    const bare = wall(elements.filter((e) => !board.test(e.id)));
    // Was 6 times the bare chip's time; allow for timing noise.
    expect(wall(elements) / bare).toBeLessThan(1.6);
  });

  it("still light with the pin", () => {
    const b = new Bench(example("avr-blink"), 1e-3);
    const states = [0.2, 0.45, 0.7, 0.95, 1.2, 1.45].map((t) => {
      b.until(t);
      const board = b.currents().U1;
      return [b.v("led") > 2.5, board[board.length - 1] >= LED_ON];
    });
    for (const [high, lit] of states) expect(lit).toBe(high);
    expect(new Set(states.map(([high]) => high)).size).toBe(2);
  });
});
