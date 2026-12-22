import { readFileSync } from "node:fs";
import { expect } from "vitest";
import type { TranResult } from "@/engine/protocol";
import type { ColorFrame, ColorPatch, DotScreen } from "@/engine/runner";
import { mergeColor } from "@/lib/screens";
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

/** First and last lit row of column `x` of an OLED, between rows `from` and `to`; null if dark. */
function lit(d: DotScreen, x: number, from: number, to: number): [number, number] | null {
  const rows = Array.from({ length: to - from }, (_, k) => from + k).filter((y) => dot(d, x, y));
  return rows.length ? [rows[0], rows[rows.length - 1]] : null;
}

/**
 * The display test of example `id` on its 240x320 display TFT1: every picture's pixels. No net is
 * watched, as in the app without probes, so that the pictures come in seconds.
 */
function displayTest(id: string) {
  const b = new Bench(example(id), 1e-5);
  b.session.setWatched([]);
  let patch: unknown;
  let frame: ColorFrame | undefined;
  /** Run on to the end of the next picture: the display changed, then rested for 0.3 s. */
  const nextPicture = () => {
    for (let resting = 0, drew = false; !drew || resting < 6;) {
      const latest = b.for(0.05).screen("TFT1") as ColorPatch;
      const changed = latest !== patch;
      patch = latest;
      if (changed) frame = mergeColor(frame, latest);
      drew ||= changed && latest.on && latest.w > 0;
      resting = changed ? 0 : resting + 1;
    }
    expect([frame!.width, frame!.height, frame!.on]).toEqual([240, 320, true]);
  };
  const at = (x: number, y: number) => {
    const [r, g, blue] = frame!.rgba.subarray(4 * (240 * y + x));
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (blue >> 3);
  };
  /** How many pixels show each colour. */
  const counts = () => {
    const seen = new Map<number, number>();
    for (let y = 0; y < 320; y++)
      for (let x = 0; x < 240; x++) seen.set(at(x, y), (seen.get(at(x, y)) ?? 0) + 1);
    return seen;
  };
  const colours = [0xffff, 0xffe0, 0x07ff, 0x07e0, 0xf81f, 0xf800, 0x001f, 0x0000];

  for (const screen of [0xf800, 0x07e0, 0x001f, 0xffff, 0x0000]) {
    nextPicture();
    expect(counts()).toEqual(new Map([[screen, 240 * 320]]));
  }
  nextPicture();
  for (const y of [0, 160, 319])
    for (const x of [0, 29]) expect(colours.map((_, k) => at(30 * k + x, y))).toEqual(colours);
  nextPicture();
  expect([...counts().values()]).toEqual(Array(48).fill(40 * 40));
  expect([at(0, 0), at(239, 319)]).toEqual([31, (30 << 11) | (63 << 5) | 1]);
  nextPicture(); // the mesh: 12 columns, and 16 rows over them
  expect([counts().get(0xffe0), counts().get(0x07ff)]).toEqual([16 * 240, 12 * (320 - 16)]);
  nextPicture(); // the fans, from two corners
  expect([at(0, 0), at(120, 0), at(239, 280), at(0, 40), at(239, 319)]).toEqual([
    0x07e0, 0x07e0, 0x07e0, 0xf81f, 0xf81f,
  ]);
  nextPicture(); // outlines, one inside the other
  const nested = colours.slice(0, 7);
  expect(nested.map((_, k) => at(15 * k, 160))).toEqual(nested);
  expect(at(120, 160)).toBe(0);
  nextPicture(); // filled squares, each over the corner of the one before
  expect(nested.map((_, k) => at(25 * k, 20 + 35 * k))).toEqual(nested);
  expect(at(200, 20)).toBe(0);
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
      const b = new Bench(example("avr-serial-echo"), 1e-5, {
        keyboard: { net: net(example("avr-serial-echo"), "VT1", "RX"), baud: 9600 },
      }).until(20e-3);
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
      const b = new Bench(example("avr-i2c-memory"), 1e-5, {
        keyboard: { net: net(example("avr-i2c-memory"), "VT1", "RX"), baud: 9600 },
      }).until(20e-3);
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

    "avr-tft-test": () => displayTest("avr-tft-test"),

    "esp32-tft-panel": () => displayTest("esp32-tft-panel"),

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

    "stc8-pot-dimmer": () => {
      for (const position of [0.3, 0.7]) {
        const r = run(edit(example("stc8-pot-dimmer"), { RV1: { position } }), 4e-3, 0.5e-6);
        // 11.0592 MHz / 12 / 256; duty = (the reading's top 8 bits + 1) / 256.
        expect(1 / period(rises(r, "pwm", 2.5, 1e-3))).toBeCloseTo(3600, -1);
        expect(pwmDuty(r, "pwm", 1e-3)).toBeCloseTo((Math.floor(position * 256) + 1) / 256, 2);
      }
    },

    "stc8-serial-button": () => {
      const r = run(example("stc8-serial-button"), 2.2, 2e-3);
      const up = rises(r, "led", 2.5);
      // Ticks 18 to 517: the greeting, 18 bytes at 9600 baud, holds up the first 17.
      expect(up[0]).toBeCloseTo(0.517, 3);
      expect(period(up)).toBeCloseTo(1, 3);
      const b = new Bench(example("stc8-serial-button"), 1e-5, {
        keyboard: { net: net(example("stc8-serial-button"), "VT1", "RX"), baud: 9600, high: 5 },
      }).until(25e-3);
      expect(b.serial("U1")).toBe("STC8G1K08A ready\r\n");
      b.type("ok\r").for(10e-3);
      expect(b.serial("U1")).toBe("STC8G1K08A ready\r\nok\r");
      b.press("SW1").for(15e-3);
      expect(b.serial("U1")).toBe("STC8G1K08A ready\r\nok\rbutton\r\n");
    },

    "stc8-oled-face": () => {
      const b = new Bench(example("stc8-oled-face"), 1e-5).until(0.6);
      const d = () => b.screen("OLED1") as DotScreen;
      const eye = (x: number) => lit(d(), x, 0, 56)!;
      const lips = (x: number) => lit(d(), x, 38, 64)!;
      const tall = (x: number) => eye(x)[1] - eye(x)[0] + 1;
      /** The columns the left eye covers. */
      const leftEye = () => {
        const on = Array.from({ length: 50 }, (_, x) => x).filter((x) => lit(d(), x, 0, 38));
        return [on[0], on[on.length - 1]];
      };
      // A press far shorter than a frame counts too: the chip's INT3 flag keeps it.
      const nextMood = () => b.press("SW1").for(1e-3).release("SW1").for(0.6);

      // Looking around: eyes of 28 x 36 dots and a smile, first ahead, then to the left.
      expect(d().on).toBe(true);
      expect(leftEye()).toEqual([14, 41]);
      expect([eye(28), eye(100)]).toEqual([
        [12, 47],
        [12, 47],
      ]);
      expect(lips(64)[1]).toBeGreaterThan(lips(55)[1]);
      b.for(0.7);
      expect(leftEye()).toEqual([6, 33]);

      nextMood(); // happy: the cheeks push the eyes into arches
      for (const x of [28, 100]) expect(eye(x)[1]).toBeLessThan(eye(x - 11)[1]);
      nextMood(); // angry: the lids fall towards the middle, the mouth bends down
      expect(eye(36)[0]).toBeGreaterThan(eye(20)[0] + 3);
      expect(eye(92)[0]).toBeGreaterThan(eye(108)[0] + 3);
      expect(lips(64)[0]).toBeLessThan(lips(57)[0]);
      nextMood(); // sad: the lids fall outwards
      expect(eye(20)[0]).toBeGreaterThan(eye(36)[0] + 3);
      expect(eye(108)[0]).toBeGreaterThan(eye(92)[0] + 3);
      nextMood(); // talking: the mouth opens and closes
      const open = Array.from({ length: 12 }, () => {
        b.for(0.05);
        return lips(64)[1] - lips(64)[0];
      });
      expect(Math.max(...open) - Math.min(...open)).toBeGreaterThanOrEqual(4);
      nextMood(); // surprised: taller eyes, a round mouth
      expect(tall(28)).toBe(44);
      expect(lit(d(), 56, 38, 64)).toBeNull();
      nextMood(); // sleepy: heavy lids
      expect(tall(28)).toBeLessThan(20);
      nextMood(); // and around again
      expect(tall(28)).toBe(36);
    },

    "ch32-knob-servo": () => {
      for (const position of [0.25, 0.75]) {
        const s = edit(example("ch32-knob-servo"), { RV1: { position } });
        const r = run(s, 0.13, 1e-5);
        const up = rises(r, "sig", 2.5, 0.03);
        expect(period(up)).toBeCloseTo(20e-3, 6);
        // 540 µs and 1.8125 µs for each of 1024 ADC steps.
        const width = falls(r, "sig", 2.5, up[0])[0] - up[0];
        expect(Math.abs(width - (540 + 1.8125 * 1024 * position) * 1e-6)).toBeLessThan(5e-6);
      }
      // The SG90 turns there: 0.54 ms is 0°, 2.4 ms 180°.
      const b = new Bench(example("ch32-knob-servo"), 1e-5).until(1);
      expect(Math.abs(b.current("SV1", 4) - (464 / 1860) * 180)).toBeLessThan(2);
    },

    "stm8-pot-dimmer": () => {
      for (const position of [0.3, 0.8]) {
        const r = run(edit(example("stm8-pot-dimmer"), { RV1: { position } }), 8e-3, 0.5e-6);
        // 1 MHz / 1024 = 976.6 Hz; duty = ADC / 1024 ≈ the wiper position.
        expect(1 / period(rises(r, "pwm", 2.5, 3e-3))).toBeCloseTo(976.6, 0);
        expect(pwmDuty(r, "pwm", 3e-3)).toBeCloseTo(position, 2);
      }
    },

    "nucleo-toggle-button": () => {
      const b = new Bench(example("nucleo-toggle-button"), 1e-4).until(0.05);
      // LED1, and LD2 on the board (its current follows those of the 32 pins).
      const lit = () => [b.lit("LED1"), b.current("U1", 33) > 1e-3];
      expect(lit()).toEqual([false, false]);
      b.press("SW1").for(0.1);
      expect(lit()).toEqual([true, true]);
      // Held or released, nothing more happens; the next press turns them off.
      b.for(0.2).release("SW1").for(0.1);
      expect(lit()).toEqual([true, true]);
      b.press("SW1").for(0.05).release("SW1").for(0.05);
      expect(lit()).toEqual([false, false]);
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

    "py32-pot-dimmer": () => {
      for (const position of [0.3, 0.7]) {
        const r = run(edit(example("py32-pot-dimmer"), { RV1: { position } }), 6e-3, 0.5e-6);
        // 8 MHz / 4096 = 1953 Hz; duty = ADC / 4096 ≈ the wiper position.
        expect(1 / period(rises(r, "pwm", 2.5, 1e-3))).toBeCloseTo(1953.1, 0);
        expect(pwmDuty(r, "pwm", 1e-3)).toBeCloseTo(position, 2);
      }
    },

    "py32-serial-button": () => {
      const r = run(example("py32-serial-button"), 2.2, 2e-3);
      const up = rises(r, "led", 1.65);
      // Ticks 18 to 517 ms: the greeting, 17 bytes at 9600 baud, holds up the first ones.
      expect(period(up)).toBeCloseTo(1, 3);
      const b = new Bench(example("py32-serial-button"), 1e-5, {
        keyboard: { net: net(example("py32-serial-button"), "VT1", "RX"), baud: 9600, high: 3.3 },
      }).until(25e-3);
      expect(b.serial("U1")).toBe("PY32F002A ready\r\n");
      b.type("ok\r").for(10e-3);
      expect(b.serial("U1")).toBe("PY32F002A ready\r\nok\r");
      b.press("SW1").for(15e-3);
      expect(b.serial("U1")).toBe("PY32F002A ready\r\nok\rbutton\r\n");
    },

    "py32-sop8-chaser": () => {
      const ex = example("py32-sop8-chaser");
      const r = run(ex, 1.25, 1e-3);
      const lit = ["PA1", "PA2", "PA3", "PA4"].flatMap((pin, k) =>
        rises(r, net(ex, "U1", pin), 1.65, 0.05).map((t) => [t, k + 1]),
      );
      lit.sort((a, b) => a[0] - b[0]);
      // PA1 is lit from the start; then PA2, PA3, PA4 and back, 100 ms apart.
      expect(lit.map(([, k]) => k)).toEqual([2, 3, 4, 3, 2, 1, 2, 3, 4, 3, 2, 1]);
      for (let i = 1; i < lit.length; i++) expect(lit[i][0] - lit[i - 1][0]).toBeCloseTo(0.1, 3);
    },

    "esp8266-blink-echo": () => {
      const r = run(example("esp8266-blink-echo"), 2.2, 2e-3);
      // CCOUNT: 40 M cycles at 80 MHz per half period; the LED is lit (pin low) first.
      const down = falls(r, "led", 1.65);
      expect(down[0]).toBeCloseTo(0.5, 2);
      expect(period(down)).toBeCloseTo(1, 3);
      const b = new Bench(example("esp8266-blink-echo"), 1e-5, {
        keyboard: { net: net(example("esp8266-blink-echo"), "VT1", "RX"), baud: 115200, high: 3.3 },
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
