import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * A 100 Hz 0/5 V square drives a PC817 (1 kΩ pull-up to 5 V: "iso"), which
 * drives a ULN2003A channel sinking 100 mA from 12 V ("o1"); the same square
 * switches a TIP122 with a 1 A load ("o2"). The file's logic analyser part LA12 opens as the
 * dock's logic channels on all four.
 */
const DEMO = path.join(process.cwd(), "e2e/fixtures/drivers.mcusim.json");

test("optocoupler, ULN2003 and Darlington switch at the input's rate", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').setInputFiles(DEMO);
  for (const id of ["U5", "U7", "Q10"]) await expect(page.locator(`[data-part="${id}"]`)).toBeVisible();
  await page.getByRole("tab", { name: "Warnings" }).click();
  await expect(page.getByText("No warnings.")).toBeVisible();

  await page.getByRole("tab", { name: "Logic" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const row = (net: string) => page.locator(`[aria-label="Logic measurements"] tr[data-channel="${net}"]`);
  for (const net of ["sq", "iso", "o1", "o2"])
    await expect(row(net)).toContainText("100 Hz", { timeout: 20_000 });
});
