/**
 * The firmware bundled with the examples is the build of its source: each
 * copy in `firmware.ts` equals its committed build in `firmware/<family>/`,
 * and where a family's toolchain is installed, building the sources again
 * gives the same files, with nothing linked but our own code. What each
 * program does in its circuit is checked in `tests/mcu.sim.test.ts`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as FW from "./firmware";

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const read = (rel: string) => readFileSync(path(rel), "utf8").trim();

/** Each bundled program and the committed build it copies. */
const BUILDS: Record<string, string> = {
  PIC_PWM_HEX: "../../../../crates/engine-core/tests/firmware/pic/pwm877.hex",
  PIC_LCD_HEX: "../../../../crates/engine-core/tests/firmware/pic/lcd628.hex",
  PIC_BLINK_HEX: "./firmware/pic/blink675.hex",
  PIC_DIMMER_HEX: "./firmware/pic/dimmer877.hex",
  DSPIC_SOFTPWM_HEX: "./firmware/dspic/softpwm4013.hex",
  DSPIC_MCPWM_HEX: "./firmware/dspic/mcpwm2010.hex",
  STM32_BLINK_HEX: "./firmware/stm32/blink.hex",
  STM32_DIMMER_HEX: "./firmware/stm32/dimmer.hex",
  PY32_DIMMER_HEX: "./firmware/py32/dimmer.hex",
  PY32_ECHO_HEX: "./firmware/py32/echo.hex",
  PY32_CHASER_HEX: "./firmware/py32/chaser.hex",
  STC8_DIMMER_HEX: "./firmware/stc8/dimmer.hex",
  CH32_SERVO_HEX: "./firmware/ch32/servo.hex",
  STM8_DIMMER_HEX: "./firmware/stm8/dimmer.hex",
  NUCLEO_TOGGLE_HEX: "./firmware/stm32/toggle.hex",
  STC8_ECHO_HEX: "./firmware/stc8/echo.hex",
  STC8_FACE_HEX: "./firmware/stc8/face.hex",
  ESP8266_ECHO_ELF: "./firmware/esp8266/echo.elf",
  ESP32_TFT_ELF: "./firmware/esp32/tft.elf",
  ...Object.fromEntries(
    [
      "blink",
      "echo",
      "dimmer",
      "hello",
      "thermo",
      "range",
      "chaser",
      "memory",
      "clock",
      "matrix",
      "tft",
      "tfttest",
      "glcd",
    ].map((n) => [`AVR_${n.toUpperCase()}_HEX`, `./firmware/avr/${n}.hex`]),
  ),
};

/** A committed build as firmware.ts holds it: HEX text, or a binary as `base64:`. */
function committed(rel: string): string {
  return rel.endsWith(".hex") ? read(rel) : `base64:${readFileSync(path(rel)).toString("base64")}`;
}

/** The first of `dirs` that holds every tool in `tools`. */
const toolDir = (dirs: string[], tools: string[]) =>
  dirs.find((d) => tools.every((t) => existsSync(join(d, t)))) ?? null;

const HOME = process.env.HOME ?? "";
const PATHS = (process.env.PATH ?? "").split(":");
const versions = (dir: string) => (existsSync(dir) ? readdirSync(dir).map((v) => join(dir, v, "bin")) : []);

/** Each family's build script and the environment it needs, if its toolchain is here. */
const AVR_BIN = toolDir(
  [...PATHS, ...versions(join(HOME, "Library/Arduino15/packages/arduino/tools/avr-gcc"))],
  ["avr-gcc", "avr-as", "avr-ld", "avr-objcopy"],
);
const XC16_BIN = toolDir(["/Applications/microchip/xc16/v2.10/bin"], ["xc16-gcc", "xc16-bin2hex"]);
const XTENSA_BIN = toolDir(
  versions(join(HOME, "Library/Arduino15/packages/esp8266/tools/xtensa-lx106-elf-gcc")),
  ["xtensa-lx106-elf-gcc"],
);
const ESP32_BIN = toolDir(versions(join(HOME, "Library/Arduino15/packages/esp32/tools/esp-x32")), [
  "xtensa-esp32-elf-gcc",
]);
const SDCC_BIN = toolDir(
  [...PATHS, ...versions(join(HOME, "Library/Arduino15/packages/stc8051/tools/sdcc"))],
  ["sdcc", "sdas8051", "packihx"],
);
/** rustup's cargo and rustc (rust-lld lives in its toolchains), ahead of any other Rust on PATH. */
const RUSTUP = toolDir(
  ["/usr/local/opt/rustup/bin", "/opt/homebrew/opt/rustup/bin", join(HOME, ".cargo/bin")],
  ["rustup", "cargo"],
);
/** LLVM's own clang: Apple's has no RISC-V targets. */
const LLVM_BIN = toolDir(["/usr/local/opt/llvm/bin", "/opt/homebrew/opt/llvm/bin"], ["clang"]);
const RUST_ENV = RUSTUP ? { PATH: `${RUSTUP}:${process.env.PATH}` } : null;
const FAMILIES: [string, Record<string, string> | null][] = [
  ["avr", AVR_BIN ? { AVR_BIN } : null],
  ["pic", RUST_ENV],
  ["dspic", XC16_BIN ? { XC16_BIN } : null],
  ["stm32", toolDir(PATHS, ["clang"]) ? RUST_ENV : null],
  ["py32", toolDir(PATHS, ["clang"]) ? RUST_ENV : null],
  ["ch32", LLVM_BIN && RUST_ENV ? { ...RUST_ENV, CC: join(LLVM_BIN, "clang") } : null],
  ["esp8266", XTENSA_BIN ? { XTENSA_BIN } : null],
  ["esp32", ESP32_BIN ? { ESP32_BIN } : null],
  ["stc8", SDCC_BIN ? { SDCC_BIN } : null],
  ["stm8", SDCC_BIN ? { SDCC_BIN } : null],
];

describe("bundled firmware", () => {
  it.each(Object.entries(BUILDS))("%s is the committed build %s", (name, rel) => {
    expect((FW as Record<string, string>)[name]).toBe(committed(rel));
  });

  it("every program in firmware.ts has its build listed here", () => {
    expect(Object.keys(FW).sort()).toEqual(Object.keys(BUILDS).sort());
  });

  describe.each(FAMILIES)("%s sources", (family, env) => {
    it.skipIf(!env)(
      "build to the committed files, linking only our own objects (needs the toolchain)",
      () => {
        const out = mkdtempSync(join(tmpdir(), `mcusim-${family}-`));
        try {
          execFileSync(path(`./firmware/${family}/build.sh`), {
            env: { ...process.env, ...env, OUT: out },
            stdio: "pipe",
          });
          const built = readdirSync(out).filter((f) => /\.(hex|elf)$/.test(f));
          expect(built.length).toBeGreaterThan(0);
          for (const f of built) {
            const rel = `./firmware/${family}/${f}`;
            const mine = f.endsWith(".hex")
              ? readFileSync(join(out, f), "utf8").replace(/\r/g, "").trim()
              : readFileSync(join(out, f)).toString("base64");
            expect(mine, f).toBe(f.endsWith(".hex") ? read(rel) : readFileSync(path(rel)).toString("base64"));
          }
          // AVR link maps: no archive (C library, libgcc) took part, only our objects.
          for (const map of readdirSync(out).filter((f) => f.endsWith(".map"))) {
            const text = readFileSync(join(out, map), "utf8");
            expect(text, map).not.toMatch(/Archive member included|\.a\(/);
          }
        } finally {
          rmSync(out, { recursive: true, force: true });
        }
      },
      300_000,
    );
  });
});
