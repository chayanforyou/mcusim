import { readFileSync } from "node:fs";
import { expect } from "vitest";
import type { TranResult } from "@/engine/protocol";
import type { ColorPatch, DotScreen } from "@/engine/runner";
import { max7219Board, max7219Pins, matrixImage } from "@/parts/max7219";
import {
  at,
  average,
  Bench,
  edit,
  example,
  falls,
  mean,
  net,
  period,
  rises,
  run,
  simulates,
  trace,
} from "./sim";

/** Duty cycle of `name` from whole periods after `t0`: mean high time over mean period. */
function pwmDuty(r: TranResult, name: string, t0: number): number {
  const level = Math.max(...trace(r, name)) / 2;
  const up = rises(r, name, level, t0);
  const down = falls(r, name, level, up[0]);
  const n = Math.min(up.length - 1, down.length);
  return mean(down.slice(0, n).map((t, k) => t - up[k])) / period(up.slice(0, n + 1));
}

/** Dot (x, y) of a monochrome display: rows of `width / 8` bytes, bit 7 the leftmost dot. */
const dot = (d: DotScreen, x: number, y: number) => (d.pixels[(y * d.width + x) >> 3] >> (7 - (x & 7))) & 1;

/** RGB565 colour of pixel (x, y) of a colour patch. */
function rgb565(p: ColorPatch, x: number, y: number): number {
  const bytes = Buffer.from(p.data, "base64");
  const k = 2 * ((y - p.y) * p.w + (x - p.x));
  return (bytes[k] << 8) | bytes[k + 1];
}

/** The 5x7 digit font of `firmware/avr/matrix.c`, read from its source: ten rows of five column bytes. */
function matrixFont(): number[][] {
  const src = readFileSync(new URL("../firmware/avr/matrix.c", import.meta.url), "utf8");
  const table = /FONT\[10\]\[5\] = \{([\s\S]*?)\};/.exec(src)![1];
  return [...table.matchAll(/\{([^}]*)\}/g)].map((m) => m[1].split(",").map((v) => Number(v.trim())));
}

simulates(
  "Microcontrollers",
  {
    "avr-blink": () => {
      const r = run(example("avr-blink"), 2.2, 5e-3);
      // Timer1: 31250 counts of 16 µs per half period.
      const up = rises(r, "led", 2.5);
      expect(up).toHaveLength(2);
      expect(period(up)).toBeCloseTo(1, 3);
    },

    "avr-serial-echo": () => {
      const b = new Bench(example("avr-serial-echo"), 1e-5, { keyboard: { net: "rx", baud: 9600 } }).until(
        20e-3,
      );
      expect(b.serial("U1")).toBe("Echo ready\r\n");
      // 10 bits per byte at 9600 baud: about 1 ms each way.
      b.type("Hi!\r").for(15e-3);
      expect(b.serial("U1")).toBe("Echo ready\r\nHi!\r\n");
    },

    "avr-pot-dimmer": () => {
      for (const position of [0.25, 0.8]) {
        const r = run(edit(example("avr-pot-dimmer"), { RV1: { position } }), 12e-3, 2e-6);
        // 16 MHz / 64 / 256 = 977 Hz; duty (ADC / 4 + 1) / 256 ≈ the wiper position.
        expect(1 / period(rises(r, "pwm", 2.5, 2e-3))).toBeCloseTo(976.6, 0);
        expect(pwmDuty(r, "pwm", 2e-3)).toBeCloseTo(position, 2);
        expect(average(r, "pot", 2e-3)).toBeCloseTo(5 * position, 2);
      }
    },

    "avr-lcd-hello": () => {
      const b = new Bench(example("avr-lcd-hello"), 1e-5).until(0.2);
      expect(b.text("LCD1")[0].trimEnd()).toBe("Hello, world!");
      expect(b.text("LCD1")[1].trimEnd()).toBe("Uptime 0 s");
      b.until(2.1);
      expect(b.text("LCD1")[1].trimEnd()).toBe("Uptime 2 s");
    },

    "avr-i2c-thermometer": () => {
      for (const [temp, shown] of [
        [23.75, "23.75\xdfC"],
        [-5.5, "-5.50\xdfC"],
      ] as const) {
        const b = new Bench(edit(example("avr-i2c-thermometer"), { RTC1: { temp } }), 1e-5).until(0.15);
        expect(b.text("LCD1")[0].trimEnd()).toBe("Temperature");
        expect(b.text("LCD1")[1].trimEnd()).toBe(shown);
      }
    },

    "avr-ultrasonic-range": () => {
      const b = new Bench(example("avr-ultrasonic-range"), 1e-5).until(0.12);
      expect(b.text("LCD1")[1].trimEnd()).toBe("100 cm");
    },

    "avr-shift-register": () => {
      const s = example("avr-shift-register");
      const r = run(s, 1.6, 5e-3);
      const q = ["QA", "QB", "QC", "QD", "QE", "QF", "QG", "QH"].map((k) => net(s, "U2", k));
      const lit = (t: number) => q.flatMap((name, k) => (at(r, name, t) > 2.5 ? [k] : []));
      // One LED at a time, a step every 100 ms: QA to QH and back.
      const seen = Array.from({ length: 16 }, (_, n) => lit(0.05 + 0.1 * n));
      expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1, 0, 1].map((k) => [k]));
    },

    "avr-i2c-memory": () => {
      const b = new Bench(example("avr-i2c-memory"), 1e-5, { keyboard: { net: "rx", baud: 9600 } }).until(
        20e-3,
      );
      expect(b.serial("U1")).toBe("Memory: \r\n");
      // Each line ending of the Serial tab, and a terminal's CR.
      let shown = "Memory: \r\n";
      for (const [text, end] of [
        ["mcusim", "\r"],
        ["lf", "\n"],
        ["both", "\r\n"],
      ]) {
        b.type(text + end).for(40e-3);
        shown += `Memory: ${text}\r\n`;
        expect(b.serial("U1")).toBe(shown);
      }
    },

    "avr-rtc-clock": () => {
      // 2026-12-18 was a Friday.
      const b = new Bench(example("avr-rtc-clock"), 1e-5).until(0.15);
      expect(b.text("LCD1").map((r) => r.trim())).toEqual(["09:30:58", "Fri 18/12/2026"]);
      b.until(2.15);
      expect(b.text("LCD1")[0].trim()).toBe("09:31:00");
    },

    "avr-matrix-clock": () => {
      const font = matrixFont();
      /** The 32 x 8 picture of "hh:mm" as matrix.c draws it, colon lit or not. */
      const picture = (digits: number[], colon: boolean) => {
        const cols = new Array<number>(32).fill(0);
        [2, 8, 19, 25].forEach((x, k) => font[digits[k]].forEach((c, i) => (cols[x + i] = c)));
        if (colon) cols[15] = cols[16] = 0x36;
        return Array.from({ length: 8 }, (_, y) => cols.map((c) => (c >> y) & 1));
      };
      const sketch = example("avr-matrix-clock");
      const part = sketch.parts.find((p) => p.id === "DS1")!;
      // A generic module as drawn, unrotated: the input header (DIN) left of the board, DOUT right.
      expect([part.params.wiring, part.rot]).toEqual([0, 0]);
      const [x0, , x1] = max7219Board(part);
      const pins = max7219Pins(part);
      expect(pins[2][0]).toBeLessThan(x0);
      expect(pins[5][0]).toBeGreaterThan(x1);
      /** The dots the part draws, as seen on the canvas (rot 0: part coordinates). */
      const shown = (d: DotScreen) => matrixImage(part, d.pixels);
      /** Chip `k`'s rows (k = 0 nearest DIN), as the chip holds them: bit 7 first. */
      const chip = (d: DotScreen, k: number) => Array.from({ length: 8 }, (_, r) => d.pixels[r * 4 + k]);
      const bits = (rows: number[][], from: number) =>
        rows.map((row) => row.slice(from, from + 8).reduce((v, on) => (v << 1) | on, 0));
      const b = new Bench(sketch, 1e-5).until(0.1);
      // Started at 07:45:58: an even second lights the colon, the next one does not.
      const lit = picture([0, 7, 4, 5], true);
      expect(shown(b.screen("DS1") as DotScreen)).toEqual(lit);
      // Upright and in order: the chip nearest DIN holds the leftmost eight columns,
      // the far end of the chain the rightmost ones (the '5').
      expect(chip(b.screen("DS1") as DotScreen, 0)).toEqual(bits(lit, 0));
      expect(chip(b.screen("DS1") as DotScreen, 3)).toEqual(bits(lit, 24));
      b.until(1.1);
      expect(shown(b.screen("DS1") as DotScreen)).toEqual(picture([0, 7, 4, 5], false));
    },

    "avr-tft-colours": () => {
      const b = new Bench(example("avr-tft-colours"), 1e-5).until(0.35);
      const p = b.screen("TFT1") as ColorPatch;
      expect([p.width, p.height]).toEqual([128, 160]);
      // The band: rows 60 to 99, a colour per 16 columns; black (the memory's start) around it.
      expect([rgb565(p, 8, 59), rgb565(p, 8, 100)]).toEqual([0, 0]);
      const bars = [0xffff, 0xffe0, 0x07ff, 0x07e0, 0xf81f, 0xf800, 0x001f, 0x0000];
      for (const x of [0, 8, 15])
        for (const y of [60, 80, 99]) expect(bars.map((_, k) => rgb565(p, 16 * k + x, y))).toEqual(bars);
    },

    "avr-graphic-lcd": () => {
      const b = new Bench(example("avr-graphic-lcd"), 1e-5).until(0.3);
      const d = b.screen("GLCD1") as DotScreen;
      // Border, both diagonals through the middle, the circle (radius 20 about 64, 32), and empty space.
      for (const [x, y] of [
        [0, 0],
        [127, 0],
        [0, 63],
        [127, 63],
        [64, 0],
        [0, 32],
        [64, 32],
        [84, 32],
        [44, 32],
        [64, 12],
        [64, 52],
      ])
        expect(dot(d, x, y), `${x},${y}`).toBe(1);
      for (const [x, y] of [
        [100, 10],
        [20, 40],
        [64, 20],
        [110, 50],
      ])
        expect(dot(d, x, y), `${x},${y}`).toBe(0);
    },

    "pic12-blink-level": () => {
      const r = run(example("pic12-blink-level"), 1.6, 2e-3);
      // Timer1 first overflows after 65536 · 8 µs, then every 62500 · 8 µs = 0.5 s.
      const up = rises(r, "blink", 2.5);
      expect(up[0]).toBeCloseTo(0.524, 2);
      expect(period(up)).toBeCloseTo(1, 2);
      // Wiper at 0.6: ADRESH 153 is past 64 and 128 but not 192.
      expect(["bar1", "bar2", "bar3"].map((n) => at(r, n, 1.5) > 2.5)).toEqual([true, true, false]);
    },

    "pic16-pot-dimmer": () => {
      for (const position of [0.3, 0.7]) {
        const r = run(edit(example("pic16-pot-dimmer"), { RV1: { position } }), 4e-3, 0.5e-6);
        // 4 MHz / 4 / 256 = 3906 Hz; duty = ADC / 1024 ≈ the wiper position.
        expect(1 / period(rises(r, "pwm", 2.5, 1e-3))).toBeCloseTo(3906, -1);
        expect(pwmDuty(r, "pwm", 1e-3)).toBeCloseTo(position, 2);
      }
    },

    "dspic4013-pot-dimmer": () => {
      for (const position of [0.3, 0.7]) {
        const r = run(edit(example("dspic4013-pot-dimmer"), { RV1: { position } }), 6e-3, 1e-6);
        // 256 ticks of 96 cycles at 24.576 MHz: 1 ms. Duty: the reading's top 8 bits / 256.
        expect(period(rises(r, "pwm", 2.5, 1.5e-3)) * 1e3).toBeCloseTo(1, 3);
        expect(pwmDuty(r, "pwm", 1.5e-3)).toBeCloseTo(position, 2);
      }
    },

    "dspic2010-pot-dimmer": () => {
      for (const position of [0.3, 0.7]) {
        const r = run(edit(example("dspic2010-pot-dimmer"), { RV1: { position } }), 300e-6, 20e-9);
        // 512 cycles at 24.576 MHz: 48 kHz. Duty: the 10-bit reading / 1024.
        expect(period(rises(r, "pwm", 2.5, 50e-6)) * 1e6).toBeCloseTo(512 / 24.576, 2);
        expect(pwmDuty(r, "pwm", 50e-6)).toBeCloseTo(position, 2);
      }
    },

    "stm32-blink-button": () => {
      for (const [pressed, seconds] of [
        [0, 1],
        [1, 0.2],
      ]) {
        const r = run(edit(example("stm32-blink-button"), { SW1: { pressed } }), 2.3, 1e-3);
        // Ten SysTick wraps of 100 ms per period, two while the button is held.
        expect(period(rises(r, "led", 1.65))).toBeCloseTo(seconds, 3);
      }
    },

    "stm32-pot-dimmer": () => {
      for (const position of [0.3, 0.7]) {
        const r = run(edit(example("stm32-pot-dimmer"), { RV1: { position } }), 6e-3, 0.5e-6);
        // 8 MHz / 4096 = 1953 Hz; duty = ADC / 4096 ≈ the wiper position.
        expect(1 / period(rises(r, "pwm", 1.65, 1e-3))).toBeCloseTo(1953.1, 0);
        expect(pwmDuty(r, "pwm", 1e-3)).toBeCloseTo(position, 2);
      }
    },

    "esp8266-blink-echo": () => {
      const r = run(example("esp8266-blink-echo"), 2.2, 2e-3);
      // CCOUNT: 40 M cycles at 80 MHz per half period; the LED is lit (pin low) first.
      const down = falls(r, "led", 1.65);
      expect(down[0]).toBeCloseTo(0.5, 2);
      expect(period(down)).toBeCloseTo(1, 3);
      const b = new Bench(example("esp8266-blink-echo"), 1e-5, {
        keyboard: { net: "rx", baud: 115200, high: 3.3 },
      }).until(5e-3);
      expect(b.serial("U1")).toBe("ESP8266 echo\r\n");
      b.type("ok\r").for(5e-3);
      expect(b.serial("U1")).toBe("ESP8266 echo\r\nok\r\n");
    },

    "pic-pwm-filter": () => {
      const r = run(example("pic-pwm-filter"), 3e-3, 0.5e-6);
      expect(period(rises(r, "pwm", 2.5), 2) * 1e6).toBeCloseTo(50, 0);
      // CCPR1L 25, CCP1CON<5:4> 2, PR2 49: duty (4 · 25 + 2) / (4 · 50) = 51 %.
      expect(average(r, "avg", 2.5e-3)).toBeCloseTo(0.51 * 5, 1);
    },

    "pic-lcd": () => {
      const b = new Bench(example("pic-lcd")).until(60e-3);
      expect(b.text("LCD1")[0].slice(0, 2)).toBe("Hi");
    },
  },
  { "ips-inverter": "ships without firmware: the user loads their own HEX into U1" },
  60_000,
);
