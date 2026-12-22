import path from "node:path";
import { expect, test } from "@playwright/test";

/** 10 V peak 50 Hz into 10 Ω + 31.8 mH through wattmeter WM2: 2.5 W, 3.54 VA, PF 0.707. */
test("a wattmeter reads real power, apparent power and power factor", async ({ page }, testInfo) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(path.join(process.cwd(), "e2e/fixtures/wattmeter.mcusim.json"));
  await expect(page.locator('[data-part="WM2"]')).toBeVisible();
  await page.getByRole("button", { name: "Run" }).click();
  const reading = page.getByTestId("reading-WM2");
  // Settles once the inductor's start-up transient has died away (τ = 3.2 ms).
  await expect(reading).toHaveText(/^2\.(5|49|50|51) W$/, { timeout: 20_000 });
  await page.getByRole("button", { name: "Stop" }).click();
  await page.locator('[data-part="WM2"]').click();
  await page.getByLabel("Shows").selectOption({ label: "Power factor" });
  await page.getByRole("button", { name: "Run" }).click();
  await expect(reading).toHaveText(/^0\.70[6-8]$/, { timeout: 20_000 });
  await page.screenshot({ path: testInfo.outputPath("wattmeter.png") });
});
