/**
 * Character LCD part: a PIC16F628A writes "Hi" in 4-bit mode and the running
 * session reports what the module shows (real wasm engine).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Screen } from "@/engine/runner";
import { initSync, TransientSession } from "@/engine/wasm/engine";
import { circuit, netlistOf, R, V } from "./fixtures";
import { LCD_PINS } from "./lcdArt";
import { PIC_DEVICES } from "./picDevices";
import { picPackage } from "./registry";

initSync({ module: readFileSync(fileURLToPath(new URL("../engine/wasm/engine_bg.wasm", import.meta.url))) });

const HEX = readFileSync(
  new URL("../../../../crates/engine-core/tests/firmware/pic/lcd628.hex", import.meta.url),
  "utf8",
);

describe("Character LCD", () => {
  it("shows what a PIC writes in 4-bit mode", () => {
    const bus: Record<string, string> = { RB0: "rs", RB1: "e", RB4: "d4", RB5: "d5", RB6: "d6", RB7: "d7" };
    const pic = picPackage(PIC_DEVICES.find((d) => d.name === "PIC16F628A")!).map((p) =>
      p.nc ? "" : (bus[p.name.split("/")[0]] ?? `${p.name.split("/")[0]}_n`),
    );
    const lcd = LCD_PINS.map(
      (n) => ({ VSS: "0", VDD: "vdd", RW: "0", A: "vdd", K: "0", V0: "0" })[n] ?? n.toLowerCase(),
    );
    const s = circuit([
      { kind: "picmid", model: "PIC16F628A", nets: pic, text: HEX },
      { kind: "lcd", model: "1602", nets: lcd },
      V(5, "vdd"),
      R(1e6, "d0", "0"),
    ]);
    const session = new TransientSession(JSON.stringify(netlistOf(s)), JSON.stringify({ tstep: 1e-5 }));
    session.advance(60e-3, 1e9);
    const screens = JSON.parse(session.takeScreens()) as Record<string, Screen>;
    const shown = Object.values(screens)[0];
    if (shown.type !== "text") throw new Error("a character screen");
    expect(shown.on).toBe(true);
    expect(String.fromCharCode(...shown.rows[0].slice(0, 2))).toBe("Hi");
    expect(shown.rows[1][0]).toBe(0);
    expect(shown.cgram[0]).toBe(0x1f);
    // Nothing changed since: no update.
    expect(JSON.parse(session.takeScreens())).toEqual({});
  });
});
