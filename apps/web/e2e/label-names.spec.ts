import path from "node:path";
import { expect, test } from "@playwright/test";

test("a net label 5V supplies its net and says so", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  // An LED and its resistor on a label 5V; no source is drawn.
  const file = path.join(process.cwd(), "e2e/fixtures/two-serial.mcusim.json");
  await page.locator('input[type="file"]').first().setInputFiles(file);
  await page.locator('[data-part^="NL"]').filter({ hasText: "5V" }).click();
  await expect(page.getByText("Supplies this net: 5 V")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  // The net's voltage, in the Simulation panel.
  await expect(page.getByText("5V", { exact: true }).last()).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: "Warnings" }).click();
  await expect(page.getByText("No warnings.")).toBeVisible();
});
