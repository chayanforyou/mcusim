import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Pattern generator PG1 (01 02 04 08 at 1 kHz, looping); the file's logic analyser part LA2
 * opens as the dock's logic channels.
 */
test("a pattern generator plays its table, edited from its panel", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(path.join(process.cwd(), "e2e/fixtures/pattern.mcusim.json"));
  await expect(page.locator('[data-part="PG1"]')).toBeVisible();
  await page.getByRole("tab", { name: /Warnings/ }).click();
  await expect(page.getByText("No warnings.")).toBeVisible();

  // Word 0 gets D1 as well: 03 02 04 08.
  await page.getByRole("tab", { name: "PG1" }).click();
  await page.getByRole("button", { name: "Word 0 bit D1" }).click();
  await expect(page.getByRole("button", { name: "Word 0 bit D1" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("tab", { name: "Logic" }).click();
  // 2 ms/div: a 20 ms window holds exactly five 4 ms passes, so duty is exact once it fills.
  await page.getByLabel("Logic time per division").selectOption("0.002");
  await page.getByRole("button", { name: "Run" }).click();
  const row = (net: string) => page.locator(`[aria-label="Logic measurements"] tr[data-channel="${net}"]`);
  await expect(row("clk")).toContainText("1 kHz", { timeout: 20_000 });
  await expect(row("clk")).toContainText(/(49\.\d|50\.\d) %/);
  await expect(row("d0")).toContainText("250 Hz");
  await expect(row("d0")).toContainText(/2[45]\.\d %/);
  await expect(row("d1")).toContainText(/(49\.\d|50\.\d) %/);
});
