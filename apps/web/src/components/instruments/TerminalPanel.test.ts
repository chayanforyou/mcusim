import { describe, expect, it } from "vitest";
import type { Part } from "@/editor/model";
import { TraceBuffer } from "@/engine/trace";
import { defaultParams } from "@/parts/registry";
import { pumpTerminal, rxText, termSession, typeTerminal } from "./TerminalPanel";

const part: Part = {
  id: "T",
  kind: "terminal",
  at: [0, 0],
  rot: 0,
  params: { ...defaultParams("terminal"), baud: 1000 },
};
const NETS = ["rx", "tx", null, "cts"];

/** Samples of `byte` on rx (1 kbaud, 8N1, 5 V) from `t0`, cts held at `cts` volts. */
function feed(b: TraceBuffer, bytes: number[], t0: number, cts: number) {
  const bits = bytes.flatMap((x) => [0, ...Array.from({ length: 8 }, (_, k) => (x >> k) & 1), 1]);
  const rows: number[] = [];
  const sample = (t: number, v: number) => rows.push(t, v, cts);
  sample(t0 - 1e-3, 5);
  bits.forEach((bit, k) => {
    const t = t0 + k * 1e-3;
    sample(t, bit * 5);
    sample(t + 0.999e-3, bit * 5);
  });
  sample(t0 + bits.length * 1e-3 + 1e-3, 5);
  b.append(["t", "v:rx", "v:cts"], new Float64Array(rows));
}

describe("terminal session", () => {
  it("decodes RX across calls and holds typed bytes while CTS is high", () => {
    const b = new TraceBuffer();
    const s = termSession(b, "T");
    const sent: number[] = [];
    feed(b, [0x48, 0x69], 1e-3, 5);
    typeTerminal(s, [1, 2, 3]);
    pumpTerminal(s, part, NETS, b, (x) => sent.push(x));
    expect(rxText(s.rx, false)).toBe("Hi");
    expect(sent).toEqual([]);
    feed(b, [0x0a], 30e-3, 0);
    pumpTerminal(s, part, NETS, b, (x) => sent.push(x));
    expect(rxText(s.rx, false)).toBe("Hi\n");
    expect(sent).toEqual([1, 2, 3]);
    expect(rxText([0x41, 0x0d, 0x01], true)).toBe("41 0D 01");
    expect(rxText([0x41, 0x0d, 0x01], false)).toBe("A[01]");
  });

  it("hands the engine no more than its queue holds ahead of time", () => {
    const b = new TraceBuffer();
    const s = termSession(b, "T");
    feed(b, [], 1e-3, 0);
    const sent: number[] = [];
    typeTerminal(s, new Array(300).fill(0x55));
    pumpTerminal(s, part, NETS, b, (x) => sent.push(x));
    expect(sent.length).toBe(128);
    expect(s.queue.length).toBe(172);
  });

  it("starts over when a new run begins", () => {
    const b = new TraceBuffer();
    const s = termSession(b, "T");
    feed(b, [0x41], 1e-3, 0);
    pumpTerminal(s, part, NETS, b, null);
    expect(s.rx).toEqual([0x41]);
    b.clear();
    // A new run that has already passed where the last one stopped.
    feed(b, [0x42], 20e-3, 0);
    pumpTerminal(s, part, NETS, b, null);
    expect(s.rx).toEqual([0x42]);
  });
});
