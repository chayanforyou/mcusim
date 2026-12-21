/** RTC module part: start time, clock stamping and the engine's I2C slave. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { initSync, TransientSession } from "@/engine/wasm/engine";
import { circuit, netlistOf, V } from "./fixtures";
import { UNO_PINS } from "./registry";
import { localSeconds, parseClock, stampClock } from "./rtc";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

describe("RTC module", () => {
  it("parses a start time as local seconds since 1970", () => {
    expect(parseClock("2026-12-31 23:59:59")).toBe(Date.UTC(2026, 11, 31, 23, 59, 59) / 1000);
    expect(parseClock("2025-06-01T08:05")).toBe(Date.UTC(2025, 5, 1, 8, 5, 0) / 1000);
    expect(parseClock("2025-13-01 00:00")).toBeNull();
    expect(parseClock("1999-01-01 00:00")).toBeNull();
  });

  it("starts clocks without a set time at the computer's local time", () => {
    const s = circuit([
      { kind: "rtc", model: "ds3231", nets: ["", "", "scl", "sda", "vcc", "0"] },
      { kind: "rtc", model: "ds1307", nets: ["", "scl", "sda", "vcc", "0"], text: "2030-01-02 03:04:05" },
      V(5, "vcc"),
    ]);
    const ms = Date.UTC(2026, 0, 1);
    const chips = stampClock(netlistOf(s), ms).elements.filter((e) => e.kind === "logic");
    expect(chips.map((e) => e.kind === "logic" && e.model?.START)).toEqual([
      localSeconds(ms),
      Date.UTC(2030, 0, 2, 3, 4, 5) / 1000,
    ]);
  });

  it.each([5, 3.3])(
    "an Uno at %s V reads, sets and reads back a DS3231 over its TWI pins",
    (vcc) => {
      const hex = readFileSync(
        fileURLToPath(new URL("../../../../crates/avr/tests/firmware/rtc.hex", import.meta.url)),
        "utf8",
      );
      const nets = UNO_PINS.map(
        (n) => ({ A4: "sda", A5: "scl", SDA: "sda", SCL: "scl", GND: "0", "5V": "vcc" })[n] ?? `${n}_n`,
      );
      const s = circuit([
        { kind: "arduinoUno", nets, text: hex, params: { vcc } },
        {
          kind: "rtc",
          model: "ds3231",
          nets: ["", "", "scl", "sda", "vcc", "0"],
          text: "2026-12-31 23:59:59",
        },
      ]);
      const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep: 2e-6 }));
      session.advance(0.1, 1e9);
      const out = JSON.parse(session.takeSerial()) as Record<string, number[]>;
      const text = String.fromCharCode(...Object.values(out)[0]);
      // Thursday = 5 (Sunday = 1); the board's own pull-ups make the bus work.
      expect(text).toBe("23:59:59 5 31/12/26\n23:59:59 5 31/12/26\n12:34:56 1 15/06/25\nr11 19\n");
    },
    60_000,
  );
});
