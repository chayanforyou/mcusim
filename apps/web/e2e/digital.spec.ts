import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * 2 Hz clock → 74HC161 → CD4511 → 7-segment; a push button lighting an LED;
 * a toggle switch feeding a pot, a NAND gate and a relay coil.
 */
const DEMO = path.join(process.cwd(), "e2e/fixtures/digital-demo.mcusim.json");

const litSegments = (page: Page) =>
  page
    .locator('[data-part="DS1"] [data-segment][data-lit]')
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-segment")).join(""));
/** Centre of a part's hit area, in page coordinates. */
async function pointOn(page: Page, id: string) {
  const b = (await page.locator(`[data-part="${id}"] rect[fill="transparent"]`).first().boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2] as const;
}
const glowing = (page: Page) => page.locator('[data-part="LED1"] [data-testid="led-glow"]');

test("digital parts count, and switches act on a running simulation", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').setInputFiles(DEMO);
  await expect(page.locator('[data-part="DS1"]')).toBeVisible();
  await page.getByRole("tab", { name: /Warnings/ }).click();
  await expect(page.getByText("No warnings.")).toBeVisible();
  await page.getByRole("button", { name: "Fit to view" }).click();

  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("sim-time")).toHaveText(/^[\d.]+ \S*s$/);

  // The counter drives the display through several digits.
  const seen = new Set<string>();
  await expect
    .poll(async () => seen.add(await litSegments(page)).size, { timeout: 15_000 })
    .toBeGreaterThanOrEqual(3);

  // Holding the push button lights the LED; releasing it puts it out.
  await expect(glowing(page)).toHaveCount(0);
  await page.mouse.move(...(await pointOn(page, "SW1")));
  await page.mouse.down();
  await expect(glowing(page)).toHaveCount(1);
  await page.mouse.up();
  await expect(glowing(page)).toHaveCount(0);

  // Flipping the toggle switch does not restart the run.
  const before = await page.getByTestId("sim-time").textContent();
  await page.mouse.click(...(await pointOn(page, "SW2")));
  await expect(page.locator('[data-part="SW2"]')).toContainText("closed");
  await page.waitForTimeout(500);
  const after = await page.getByTestId("sim-time").textContent();
  const sec = (s: string | null) => {
    const m = /^([\d.]+) (ms|s)/.exec(s ?? "");
    return m ? parseFloat(m[1]) * (m[2] === "ms" ? 1e-3 : 1) : NaN;
  };
  expect(sec(after)).toBeGreaterThan(sec(before));

  // The logic analyzer reads the clock and the counter as a bus.
  await page.getByRole("tab", { name: "Logic" }).click();
  await page.getByRole("button", { name: "Stop" }).click();
  for (const net of ["q0", "q1", "q2", "q3", "clk"]) {
    await page.getByRole("combobox", { name: "Add channel" }).selectOption(net);
  }
  await page.getByRole("button", { name: "Run" }).click();
  const measurements = page.getByRole("table", { name: "Logic measurements" });
  await expect(measurements.locator('tr[data-channel="clk"]')).toContainText("2 Hz", { timeout: 10_000 });
  await expect(measurements.locator('tr[data-channel="clk"]')).toContainText("50.0 %");
  await expect(page.getByTestId("logic-bus")).toHaveText(/bus 0x[0-9A-F]{2} \(\d+\)/);
});
