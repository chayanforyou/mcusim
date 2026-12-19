import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Function generator FG1 (0/5 V square, 1 kHz) into an RC (1 kΩ, 100 nF);
 * scope OSC4 on A = square, B = RC output, triggered on A at 2.5 V; logic
 * analyser LA5 on D0 = square, D1 = RC output.
 */
const DEMO = path.join(process.cwd(), "e2e/fixtures/scope-logic.mcusim.json");

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').setInputFiles(DEMO);
  await expect(page.locator('[data-part="OSC4"]')).toBeVisible();
});

test("a scope part shows its wired channels, triggered", async ({ page }) => {
  await page.getByRole("tab", { name: "OSC4" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("trigger-status")).toHaveText("TRIG'D", { timeout: 15_000 });
  const rc = page.getByRole("row").filter({ hasText: "B (rc)" });
  await expect(rc).toContainText("1 kHz", { timeout: 15_000 });
  // A free-running scope with the trigger off.
  await page.getByLabel("Trigger source").selectOption("0");
  await expect(page.getByTestId("trigger-status")).toHaveCount(0);
  // Fixed scale and AC coupling are shown on the channel's label.
  await page.getByLabel("B volts per division").selectOption("1");
  await page.getByRole("button", { name: "B coupling" }).click();
  await expect(page.getByText("1 V/div")).toBeVisible();
});

test("a logic analyser part reads its wired inputs", async ({ page }) => {
  await page.getByRole("tab", { name: "LA5" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const d0 = page.locator('[aria-label="Logic measurements"] tr[data-channel="sq"]');
  await expect(d0).toContainText("1 kHz", { timeout: 15_000 });
  await expect(d0).toContainText("50.0 %");
  await expect(page.locator('[aria-label="Logic channels"]')).toContainText("D1");
});
