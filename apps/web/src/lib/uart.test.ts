import { describe, expect, it } from "vitest";
import type { Digital } from "@/components/logic/analyzer";
import { decodeUart, type UartLine } from "./uart";

/** The edges of `bytes` sent back to back from `t0`, as a digitised line. */
function wire(l: UartLine, bytes: number[], t0: number, gap = 0, badParity = false): Digital {
  const tb = 1 / l.baud;
  const mark = !l.invert;
  const bits: boolean[] = [];
  for (const b of bytes) {
    bits.push(!mark);
    let ones = 0;
    for (let k = 0; k < l.bits; k++) {
      const one = ((b >> k) & 1) === 1;
      ones += one ? 1 : 0;
      bits.push(one === mark);
    }
    if (l.parity !== "none") {
      const p = (ones % 2 === 1) === (l.parity === "even");
      bits.push((p !== badParity) === mark);
    }
    for (let k = 0; k < l.stop + gap; k++) bits.push(mark);
  }
  const edges: Digital["edges"] = [];
  let level = mark;
  bits.forEach((v, k) => {
    if (v !== level) edges.push({ t: t0 + k * tb, high: v });
    level = v;
  });
  return { start: mark, edges };
}

const L: UartLine = { baud: 9600, bits: 8, parity: "none", stop: 1 };

describe("decodeUart", () => {
  it("reads back-to-back bytes", () => {
    const text = [..."Hi\n"].map((c) => c.charCodeAt(0));
    const { frames } = decodeUart(wire(L, text, 1e-3), 0, 0.01, L);
    expect(frames.map((f) => f.value)).toEqual(text);
    expect(frames.every((f) => !f.error)).toBe(true);
  });

  it("handles parity, two stop bits, 7 bits and inverted lines", () => {
    const l: UartLine = { baud: 115200, bits: 7, parity: "even", stop: 2, invert: true };
    const { frames } = decodeUart(wire(l, [0x41, 0x7f, 0], 5e-6, 3), 0, 1e-3, l);
    expect(frames.map((f) => f.value)).toEqual([0x41, 0x7f, 0]);
    const bad = decodeUart(wire({ ...l, invert: false }, [0x41], 0, 0, true), 0, 1e-3, {
      ...l,
      invert: false,
    });
    expect(bad.frames[0].error).toBe("parity");
  });

  it("flags a framing error at the wrong baud rate", () => {
    const { frames } = decodeUart(wire(L, [0x00], 0), 0, 0.01, { ...L, baud: 19200 });
    expect(frames[0].error).toBe("framing");
  });

  it("passes over a pulse shorter than a start bit and reads the frames after it", () => {
    const tb = 1 / L.baud;
    const text = [..."hello"].map((c) => c.charCodeAt(0));
    const line = wire(L, text, 6 * tb);
    const glitch = [
      { t: 0.1 * tb, high: false },
      { t: 0.85 * tb, high: true },
    ];
    const r = decodeUart({ ...line, edges: [...glitch, ...line.edges] }, 0, 0.01, L);
    expect(r.frames.map((f) => f.value)).toEqual(text);
    expect(r.glitches).toBe(1);
    // A line held low (a break) is no glitch.
    const held = decodeUart({ start: true, edges: [{ t: tb, high: false }] }, 0, 0.01, L);
    expect(held).toMatchObject({ glitches: 0, frames: [{ value: 0, error: "framing" }] });
  });

  it("resumes at a frame cut off by the window", () => {
    const d = wire(L, [0x55, 0xaa], 1e-3);
    const tb = 1 / 9600;
    const cut = 1e-3 + 15 * tb;
    const first = decodeUart(d, 0, cut, L);
    expect(first.frames.map((f) => f.value)).toEqual([0x55]);
    expect(first.resume).toBeLessThan(1e-3 + 10 * tb);
    const rest = decodeUart(d, first.resume, 0.01, L);
    expect(rest.frames.map((f) => f.value)).toEqual([0xaa]);
  });
});
