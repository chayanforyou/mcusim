import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * A file saved with the removed instrument parts: function generator FG1 (0/5 V square,
 * 1 kHz) into an RC (1 kΩ, 100 nF); scope part OSC4 on A = square, B = RC output, triggered
 * on A at 2.5 V; logic analyser part LA5 on D0 = square, D1 = RC output. Both open in the dock.
 */
const DEMO = path.join(process.cwd(), "e2e/fixtures/scope-logic.mcusim.json");

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').setInputFiles(DEMO);
  await expect(page.locator('[data-part="FG1"]')).toBeVisible();
  await expect(page.locator('[data-part="OSC4"]')).toHaveCount(0);
});

test("a scope part's channels open on the dock scope, triggered, with its settings", async ({ page }) => {
  await page.getByRole("tab", { name: "Scope" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("trigger-status")).toHaveText("TRIG'D", { timeout: 15_000 });
  const rc = page.getByRole("row").filter({ hasText: "V(rc)" });
  await expect(rc).toContainText("1 kHz", { timeout: 15_000 });
  await page.getByRole("button", { name: "Channel and trigger settings" }).click();
  await expect(page.getByLabel("Trigger source")).toHaveValue("A");
  // A free-running scope with the trigger off.
  await page.getByLabel("Trigger source").selectOption("");
  await expect(page.getByTestId("trigger-status")).toHaveCount(0);
  // Fixed scale and AC coupling are shown on the channel's label.
  await page.getByLabel("B volts per division").selectOption("1");
  await page.getByRole("button", { name: "B coupling" }).click();
  await expect(page.locator(`span[data-channel="B"]`)).toContainText("1 V/div");
  await expect(page.locator(`span[data-channel="B"]`)).toContainText("AC");
});

test("a logic analyser part's inputs open as the dock's logic channels", async ({ page }) => {
  await page.getByRole("tab", { name: "Logic" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const d0 = page.locator('[aria-label="Logic measurements"] tr[data-channel="sq"]');
  await expect(d0).toContainText("1 kHz", { timeout: 15_000 });
  await expect(d0).toContainText("50.0 %");
  await expect(page.locator('[aria-label="Logic channels"] [data-channel="rc"]')).toBeVisible();
});
