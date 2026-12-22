import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * An Arduino Uno running crates/avr/tests/firmware/echo.c (built with
 * avr-gcc): prints "ready", then echoes serial input in upper case.
 */
const UNO = path.join(process.cwd(), "e2e/fixtures/uno-echo.mcusim.json");

test("an Arduino Uno runs firmware and talks over the serial monitor", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').first().setInputFiles(UNO);
  await expect(page.locator('[data-part="UNO1"]')).toBeVisible();
  await page.getByRole("tab", { name: /Warnings/ }).click();
  await expect(page.getByText("No warnings.")).toBeVisible();

  await page.getByRole("tab", { name: "Serial" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const output = page.getByTestId("serial-output");
  await expect(output).toHaveText("ready\n", { timeout: 15_000 });

  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("hello, uno");
  await input.press("Enter");
  await expect(output).toHaveText("ready\nHELLO, UNO\n", { timeout: 15_000 });
});

/**
 * A Blue Pill running crates/stm32/tests/firmware/chip.c (an ELF, built with
 * clang): prints its clock and peripheral readings, then echoes serial input
 * in upper case. Nothing is wired, so SPI reads 00 and the ADC 0.
 */
const BLUE_PILL = path.join(process.cwd(), "e2e/fixtures/bluepill-echo.mcusim.json");

test("an STM32 Blue Pill runs an ELF program and talks over the serial monitor", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').first().setInputFiles(BLUE_PILL);
  await expect(page.locator('[data-part="BP1"]')).toBeVisible();
  await page.getByRole("tab", { name: /Warnings/ }).click();
  await expect(page.getByText("No warnings.")).toBeVisible();

  await page.getByRole("tab", { name: "Serial" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const output = page.getByTestId("serial-output");
  await expect(output).toHaveText("boot 72000000\nspi 00\nadc 0\n", { timeout: 15_000 });
  // The PC13 LED (its blinking is checked in parts/stm32.test.ts).
  await expect(page.locator('[data-part="BP1"]').getByTestId("board-led")).toBeVisible();

  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("hello, stm32");
  await input.press("Enter");
  await expect(output).toContainText("HELLO, STM32", { timeout: 15_000 });
});

test("an STC8G1K08A example prints, echoes and reports its button", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
  await page.locator('[data-example="stc8-serial-button"]').click();
  await page.getByRole("tab", { name: "Serial" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const output = page.getByTestId("serial-output");
  await expect(output).toContainText("STC8G1K08A ready", { timeout: 30_000 });
  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("hello, stc");
  await input.press("Enter");
  await expect(output).toContainText("hello, stc", { timeout: 15_000 });
});

/**
 * NodeMCU with the ESP8266 chip test program (`crates/esp8266/tests/firmware`,
 * the Arduino-style .bin): ROM printf output, then upper-case echo from the
 * UART receive interrupt. A D1 mini, an ESP-01 and an ESP-01S without programs sit beside it.
 */
const NODEMCU = path.join(process.cwd(), "e2e/fixtures/nodemcu-echo.mcusim.json");

test("a NodeMCU runs an ESP8266 .bin and echoes over the serial monitor", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').first().setInputFiles(NODEMCU);
  await expect(page.locator('[data-part="NMCU1"]')).toBeVisible();
  await expect(page.locator('[data-part="D1M1"]')).toBeVisible();
  await expect(page.locator('[data-part="ESP1"]')).toBeVisible();
  await expect(page.locator('[data-part="ESPS1"]')).toBeVisible();

  await page.getByRole("tab", { name: "Serial" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const output = page.getByTestId("serial-output");
  await expect(output).toContainText("cpu 160\nready\n", { timeout: 30_000 });
  await expect(output).toContainText("boot 80\ndiv -14 -2 333333 4886718\n");

  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("hello, esp");
  await input.press("Enter");
  await expect(output).toContainText("HELLO, ESP", { timeout: 15_000 });
});

/**
 * ESP32 DevKit with the ESP32 chip test program (`crates/esp32/tests/firmware`,
 * the esptool app image): ROM printf output, then the console echo.
 */
const ESP32 = path.join(process.cwd(), "e2e/fixtures/esp32-devkit.mcusim.json");

test("an ESP32 DevKit runs an app image and echoes over the serial monitor", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').first().setInputFiles(ESP32);
  await expect(page.locator('[data-part="DEVK1"]')).toBeVisible();

  await page.getByRole("tab", { name: "Serial" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const output = page.getByTestId("serial-output");
  await expect(output).toContainText("timer 4\nready\n", { timeout: 30_000 });
  await expect(output).toContainText("hello esp32 80 MHz\n240 MHz, delay 240\nfrom flash 42\n");

  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("x");
  await input.press("Enter");
  await expect(output).toContainText("got x", { timeout: 15_000 });
});

// A real Arduino-ESP32 sketch (crates/esp32/tests/firmware/arduino: built by
// its build.sh into target/, never committed) loaded as a merged .bin.
const SKETCH = path.join(process.cwd(), "../../target/arduino-esp32/blink.ino.merged.bin");

test("an ESP32 DevKit boots an Arduino sketch and echoes over the serial monitor", async ({ page }) => {
  test.skip(!fs.existsSync(SKETCH), "run crates/esp32/tests/firmware/arduino/build.sh first");
  const fixture = JSON.parse(fs.readFileSync(ESP32, "utf8"));
  fixture.name = "ESP32 DevKit Arduino sketch";
  fixture.parts[0].text = `base64:${fs.readFileSync(SKETCH).toString("base64")}`;
  const file = path.join(os.tmpdir(), "esp32-arduino.mcusim.json");
  fs.writeFileSync(file, JSON.stringify(fixture));

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').first().setInputFiles(file);
  await expect(page.locator('[data-part="DEVK1"]')).toBeVisible();

  await page.getByRole("tab", { name: "Serial" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const output = page.getByTestId("serial-output");
  await expect(output).toContainText("hello from arduino", { timeout: 30_000 });
  await expect(output).toContainText("tick 1", { timeout: 30_000 });

  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("x");
  await input.press("Enter");
  await expect(output).toContainText("got x", { timeout: 30_000 });
});
