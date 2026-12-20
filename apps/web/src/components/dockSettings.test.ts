import { describe, expect, it } from "vitest";
import type { Digital } from "./logic/analyzer";
import { logicDecoder, scopeTrigger, withChannelSettings } from "./dockSettings";

const traces = [
  { key: "v:a", slot: 0 },
  { key: "i:R1", slot: 2 },
];

describe("dock scope settings", () => {
  it("apply to the trace on each channel", () => {
    const s = { channels: { C: { div: 0.01, offset: 0.02, ac: true }, B: { div: 1 } } };
    expect(withChannelSettings(traces, s)).toEqual([
      { key: "v:a", slot: 0 },
      { key: "i:R1", slot: 2, div: 0.01, offset: 0.02, ac: true },
    ]);
    expect(withChannelSettings(traces, undefined)).toEqual(traces);
  });

  it("trigger on the trace of the chosen channel, none when it is empty", () => {
    const trigger = (channel: "A" | "B" | "C") =>
      scopeTrigger(traces, { trigger: { channel, rising: false, level: 1 } });
    expect(trigger("C")).toEqual({ key: "i:R1", level: 1, rising: false });
    expect(trigger("B")).toBeNull();
    expect(scopeTrigger(traces, {})).toBeNull();
  });
});

describe("dock logic decoder", () => {
  it("decodes UART on the chosen channel, and needs its inputs shown", () => {
    // 9600 baud, 8N1: 'A' (0x41) after idle high.
    const bit = 1 / 9600;
    const bits = [0, 1, 0, 0, 0, 0, 0, 1, 0, 1];
    const edges: Digital["edges"] = [];
    let level = true;
    bits.forEach((b, k) => {
      if (!!b !== level) {
        level = !!b;
        edges.push({ t: 1e-3 + k * bit, high: level });
      }
    });
    const line: Digital = { start: true, edges };
    const decode = logicDecoder({ decoder: { name: "UART", inputs: [1] } }, 2)!;
    const notes = decode([{ start: false, edges: [] }, line], 0, 5e-3);
    expect(notes.map((n) => [n.row, n.text])).toContainEqual([1, expect.stringContaining("0x41")]);
    expect(logicDecoder({ decoder: { name: "UART", inputs: [3] } }, 2)).toBeUndefined();
    expect(logicDecoder({ decoder: { name: "I2C", inputs: [0, -1] } }, 2)).toBeUndefined();
    expect(logicDecoder({}, 2)).toBeUndefined();
  });
});
