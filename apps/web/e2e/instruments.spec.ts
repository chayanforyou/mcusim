import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * Function generator FG1 (sine 50 Hz, 5 V peak) into 1 kΩ, with an AC
 * voltmeter VM3 and a frequency counter FC4 on its output.
 */
const DEMO = path.join(process.cwd(), "e2e/fixtures/instruments.mcusim.json");

/** Simulated time in seconds, from the toolbar's "t = 183 ms". */
async function simTime(page: Page) {
  const m = /([\d.]+)\s*(µ|m)?s/.exec((await page.getByTestId("sim-time").textContent()) ?? "")!;
  return Number(m[1]) * (m[2] === "m" ? 1e-3 : m[2] === "µ" ? 1e-6 : 1);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').setInputFiles(DEMO);
  await expect(page.locator('[data-part="FG1"]')).toBeVisible();
});

test("meters read the generator, and its panel changes it without a restart", async ({ page }) => {
  await page.getByRole("tab", { name: "FG1" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("reading-VM3")).toHaveText(/^3\.5[3-5] V$/, { timeout: 15_000 });
  await expect(page.getByTestId("reading-FC4")).toHaveText("50 Hz", { timeout: 15_000 });

  const before = await simTime(page);
  await page.getByRole("button", { name: "×10" }).click();
  await expect(page.getByTestId("reading-FC4")).toHaveText("500 Hz", { timeout: 20_000 });
  // Still the same run: simulated time went on rather than back to zero.
  const after = await simTime(page);
  expect(after).toBeGreaterThan(before);
  // 5 V peak: 3.54 V RMS, give or take the averaging window's edges.
  await expect(page.getByTestId("reading-VM3")).toHaveText(/^3\.5[3-5] V$/);
});

test("an instrument panel pops out into a window, keeps its place, and docks again", async ({ page }) => {
  await page.getByRole("tab", { name: "FG1" }).click();
  await page.getByRole("button", { name: "Pop out" }).click();
  const win = page.getByRole("dialog", { name: "FG1" });
  await expect(win).toBeVisible();
  await expect(page.getByText("FG1 is open in a floating window.")).toBeVisible();

  const title = win.locator("header");
  const b = (await title.boundingBox())!;
  await page.mouse.move(b.x + 40, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x - 60, b.y + 120, { steps: 5 });
  await page.mouse.up();
  const moved = (await win.boundingBox())!;
  expect(moved.y).toBeGreaterThan(b.y + 100);

  await page.waitForTimeout(800); // autosave debounce
  await page.reload();
  await expect(page.getByRole("dialog", { name: "FG1" })).toBeVisible({ timeout: 20_000 });
  expect((await page.getByRole("dialog", { name: "FG1" }).boundingBox())!.y).toBeCloseTo(moved.y, 0);

  await page.getByRole("dialog", { name: "FG1" }).getByRole("button", { name: "Dock" }).click();
  await expect(page.getByRole("dialog", { name: "FG1" })).toHaveCount(0);
  await page.getByRole("tab", { name: "FG1" }).click();
  await expect(page.getByTestId("panel-FG1")).toBeVisible();
});
