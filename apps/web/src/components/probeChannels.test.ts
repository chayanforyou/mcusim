import { describe, expect, it } from "vitest";
import { LOGIC_FULL, SCOPE_FULL, toggleChannel, toggleTrace } from "./probeChannels";
import type { Trace } from "./scope/Scope";

describe("scope channels", () => {
  it("fill A, B, C, D in order, reuse a freed channel and refuse a fifth", () => {
    let ts: Trace[] = [];
    for (const k of ["v:a", "v:b", "i:R1", "v:d"]) ts = toggleTrace(ts, k).traces;
    expect(ts.map((t) => [t.key, t.slot])).toEqual([
      ["v:a", 0],
      ["v:b", 1],
      ["i:R1", 2],
      ["v:d", 3],
    ]);
    const fifth = toggleTrace(ts, "v:e");
    expect(fifth).toEqual({ traces: ts, full: true });
    expect(SCOPE_FULL).toContain("4 channels (A to D)");
    // Removing B frees channel B for the next probe.
    ts = toggleTrace(ts, "v:b").traces;
    expect(toggleTrace(ts, "v:e").traces.find((t) => t.key === "v:e")?.slot).toBe(1);
  });
});

describe("logic channels", () => {
  it("number nets in order up to 16 and refuse a seventeenth", () => {
    let cs: string[] = [];
    for (let k = 0; k < 16; k++) cs = toggleChannel(cs, `n${k}`).channels;
    expect(cs[0]).toBe("n0");
    expect(cs).toHaveLength(16);
    expect(toggleChannel(cs, "x")).toEqual({ channels: cs, full: true });
    expect(LOGIC_FULL).toContain("16 channels");
    expect(toggleChannel(cs, "n3").channels).not.toContain("n3");
  });
});
