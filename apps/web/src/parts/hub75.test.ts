/** A HUB75 panel refreshed by an Uno (crates/avr/tests/firmware/hub75.c), in the real wasm engine. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ColorPatch, Screen } from "@/engine/runner";
import { initSync, TransientSession } from "@/engine/wasm/engine";
import { circuit, netlistOf } from "./fixtures";
import { UNO_PINS } from "./registry";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

describe("HUB75 panel", () => {
  it("shows the average brightness of the rows an Uno scans", () => {
    const hex = readFileSync(
      fileURLToPath(new URL("../../../../crates/avr/tests/firmware/hub75.hex", import.meta.url)),
      "utf8",
    );
    const wires: Record<string, string> = {
      D2: "r1",
      D3: "g1",
      D4: "b1",
      D5: "r2",
      D6: "g2",
      D7: "b2",
      A0: "a",
      A1: "b",
      A2: "c",
      D8: "clk",
      D9: "lat",
      D10: "oe",
      GND: "0",
      "5V": "vcc",
    };
    const nets = UNO_PINS.map((n) => wires[n] ?? `${n}_n`);
    // Header: R1 G1 B1 GND R2 G2 B2 E A B C D CLK LAT OE GND.
    const panel = ["r1", "g1", "b1", "0", "r2", "g2", "b2", "0", "a", "b", "c", "0", "clk", "lat", "oe", "0"];
    const s = circuit([
      { kind: "arduinoUno", nets, text: hex },
      { kind: "hub75", id: "P1", model: "p6-32x16", nets: panel },
    ]);
    const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep: 1e-5 }));
    session.advance(0.01, 1e9);
    session.takeScreens(); // the first picture includes the start
    session.advance(0.02, 1e9);
    const shown = (JSON.parse(session.takeScreens()) as Record<string, Screen>).P1 as ColorPatch;
    expect([shown.width, shown.height, shown.w, shown.h]).toEqual([32, 16, 32, 16]);
    const bytes = Buffer.from(shown.data, "base64");
    const rgb = (x: number, y: number) => {
      const v = bytes.readUInt16BE(2 * (y * 32 + x));
      return [(v >> 11) / 31, ((v >> 5) & 63) / 63, (v & 31) / 31];
    };
    const [r33, , b33] = rgb(3, 3);
    expect(r33).toBeGreaterThan(0.6);
    expect(b33).toBe(0);
    expect(rgb(4, 3)).toEqual([0, 0, 0]);
    expect(rgb(10, 0)[2]).toBeGreaterThan(0.6);
    expect(rgb(20, 12)[1]).toBeGreaterThan(0.6);
    expect(rgb(5, 12)).toEqual([0, 0, 0]);
  }, 60_000);
});
