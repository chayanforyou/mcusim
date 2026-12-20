import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * Two Arduino Unos running the AVR test firmware (crates/avr/tests/firmware):
 * an SPI master and slave, and an I2C (TWI) master and slave. The files' logic
 * analyser part LA3 opens as the dock's logic channels and decoder, which decodes the bus.
 */
async function run(page: Page, name: string, done: RegExp) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(path.join(process.cwd(), `e2e/fixtures/${name}.mcusim.json`));
  await expect(page.locator('[data-part="UNO1"]')).toBeVisible();
  await page.getByRole("tab", { name: /Warnings/ }).click();
  await expect(page.getByText("No warnings.")).toBeVisible();
  await page.getByRole("tab", { name: "Serial" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  await page.getByLabel("Serial device").selectOption("UNO1");
  await expect(page.getByTestId("serial-output")).toContainText(done, { timeout: 20_000 });
  // The whole run so far in view, held.
  await page.getByRole("tab", { name: "Logic" }).click();
  await page.getByLabel("Logic time per division").selectOption("0.5");
  await page.getByRole("button", { name: "Hold", exact: true }).click();
  return page.getByTestId("logic-decoded");
}

test("the logic analyser decodes SPI between two Unos", async ({ page }) => {
  const decoded = await run(page, "uno-spi", /got [0-9a-f]{2}\n.*\n.*\ngot [0-9a-f]{2}\n/);
  // MOSI: the master sends 1, 2, 3, 4.
  for (const b of ["0x01", "0x02", "0x03", "0x04"]) await expect(decoded).toContainText(b);
});

test("the logic analyser decodes I2C between two Unos", async ({ page }) => {
  const decoded = await run(page, "uno-i2c", /stop/);
  await expect(decoded).toContainText("W 0x42 ACK");
  await expect(decoded).toContainText("0x11 ACK");
  await expect(decoded).toContainText("0x22 '\"' ACK");
  await expect(decoded).toContainText("R 0x42 ACK");
  await expect(decoded).toContainText("P");
});
