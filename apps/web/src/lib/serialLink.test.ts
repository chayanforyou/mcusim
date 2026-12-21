import { describe, expect, it } from "vitest";
import { TraceBuffer } from "@/engine/trace";
import { pumpSerial, rxText, serialSession, typeSerial } from "./serialLink";

const LINE = { baud: 1000, bits: 8, parity: "none", stop: 1, high: 5 } as const;

/** Samples of `byte` on rx (1 kbaud, 8N1, 5 V) from `t0`. */
function feed(b: TraceBuffer, bytes: number[], t0: number) {
  const bits = bytes.flatMap((x) => [0, ...Array.from({ length: 8 }, (_, k) => (x >> k) & 1), 1]);
  const rows: number[] = [];
  const sample = (t: number, v: number) => rows.push(t, v);
  sample(t0 - 1e-3, 5);
  bits.forEach((bit, k) => {
    const t = t0 + k * 1e-3;
    sample(t, bit * 5);
    sample(t + 0.999e-3, bit * 5);
  });
  sample(t0 + bits.length * 1e-3 + 1e-3, 5);
  b.append(["t", "v:rx"], new Float64Array(rows));
}

describe("serial session", () => {
  it("decodes across calls and sends typed bytes in order", () => {
    const b = new TraceBuffer();
    const s = serialSession(b, "T");
    const sent: number[] = [];
    feed(b, [0x48, 0x69], 1e-3);
    typeSerial(s, [1, 2, 3]);
    pumpSerial(s, LINE, "rx", b, (x) => sent.push(x));
    expect(rxText(s.rx)).toBe("Hi");
    expect(sent).toEqual([1, 2, 3]);
    feed(b, [0x0a], 30e-3);
    pumpSerial(s, LINE, "rx", b, (x) => sent.push(x));
    expect(rxText(s.rx)).toBe("Hi\n");
    expect(sent).toEqual([1, 2, 3]);
    expect(rxText([0x41, 0x0d, 0x01])).toBe("A[01]");
  });

  it("hands the engine no more than its queue holds ahead of time", () => {
    const b = new TraceBuffer();
    const s = serialSession(b, "T");
    feed(b, [], 1e-3);
    const sent: number[] = [];
    typeSerial(s, new Array(300).fill(0x55));
    pumpSerial(s, LINE, "rx", b, (x) => sent.push(x));
    expect(sent.length).toBe(128);
    expect(s.queue.length).toBe(172);
  });

  it("starts over when a new run begins", () => {
    const b = new TraceBuffer();
    const s = serialSession(b, "T");
    feed(b, [0x41], 1e-3);
    pumpSerial(s, LINE, "rx", b, null);
    expect(s.rx).toEqual([0x41]);
    b.clear();
    // A new run that has already passed where the last one stopped.
    feed(b, [0x42], 20e-3);
    pumpSerial(s, LINE, "rx", b, null);
    expect(s.rx).toEqual([0x42]);
  });
});
