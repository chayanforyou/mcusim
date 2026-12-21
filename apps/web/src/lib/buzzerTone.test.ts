import { describe, expect, it } from "vitest";
import { TraceBuffer } from "@/engine/trace";
import { ACTIVE_HZ, buzzerTone, type BuzzerInput } from "./buzzerTone";

/** A buffer with column `v:a` = `f(t)`, sampled every 20 µs up to `end`. */
function wave(end: number, f: (t: number) => number) {
  const rows: number[] = [];
  for (let k = 0; k * 20e-6 <= end; k++) rows.push(k * 20e-6, f(k * 20e-6));
  const buf = new TraceBuffer();
  buf.append(["t", "v:a"], new Float64Array(rows));
  return buf;
}
const square = (hz: number, v: number) => (t: number) => ((t * hz) % 1 < 0.5 ? v : 0);
const passive: BuzzerInput = { active: false, across: { pos: "v:a" }, ohms: 16, on: 5e-3 };
const active: BuzzerInput = { active: true, across: { pos: "v:a" }, ohms: 140, on: 10e-3 };

describe("buzzerTone", () => {
  it.each([25, 440, 1000, 5000])("a passive buzzer gives the pitch of its drive: %d Hz", (hz) => {
    const got = buzzerTone(wave(0.3, square(hz, 1)), passive)!;
    expect(Math.abs(got / hz - 1)).toBeLessThan(0.01);
  });

  it("a passive buzzer is silent on DC, with a weak drive, and once the drive ends", () => {
    expect(
      buzzerTone(
        wave(0.1, () => 1),
        passive,
      ),
    ).toBeNull();
    expect(buzzerTone(wave(0.1, square(1000, 0.05)), passive)).toBeNull();
    const burst = wave(0.1, (t) => (t < 0.097 ? square(1000, 1)(t) : 0));
    expect(buzzerTone(burst, passive)).toBeNull();
  });

  it("an active buzzer whistles at its own pitch while its current flows", () => {
    expect(
      buzzerTone(
        wave(0.1, () => 4),
        active,
      ),
    ).toBe(ACTIVE_HZ);
    expect(
      buzzerTone(
        wave(0.1, () => 0.5),
        active,
      ),
    ).toBeNull();
    // On PWM too, by the mean current.
    expect(buzzerTone(wave(0.1, square(490, 4)), active)).toBe(ACTIVE_HZ);
  });

  it("nothing sounds before the first samples", () => {
    expect(buzzerTone(new TraceBuffer(), passive)).toBeNull();
    expect(buzzerTone(new TraceBuffer(), active)).toBeNull();
  });
});
