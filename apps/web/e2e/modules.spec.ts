import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

async function open(page: Page, fixture: string) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(path.join(process.cwd(), `e2e/fixtures/${fixture}.mcusim.json`));
  await page.getByRole("button", { name: "Run" }).click();
}

test("an ST7920 shows what an Uno draws on it", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, "glcd");
  const glcd = page.getByTestId("glcd-G2");
  const dark = (x: number, y: number) =>
    glcd.evaluate(
      (c: HTMLCanvasElement, [px, py]) => c.getContext("2d")!.getImageData(px, py, 1, 1).data[1] < 100,
      [x, y],
    );
  // The block is drawn last: once it shows, the line is there too.
  await expect.poll(() => dark(16, 40), { timeout: 60_000 }).toBe(true);
  expect(await dark(64, 10)).toBe(true);
  expect(await dark(64, 20)).toBe(false);
});

test("a servo follows its pulses and a DC motor runs at its rated speed", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, "motors");
  // 600 °/s from 90°: 180° after 0.15 s of simulated time.
  await expect(page.getByTestId("servo-SV5")).toHaveAttribute("data-angle", "180.0", { timeout: 60_000 });
  await expect(page.locator('[data-part="M3"]').getByTestId("motor-rpm")).toHaveText(/^11[45]\d\d rpm$/);

  // Its rotor turns while the run goes on, and stands still while it is paused.
  const rotor = page.locator('[data-part="M3"]').getByTestId("motor-rotor");
  const angle = () => rotor.getAttribute("transform");
  const before = await angle();
  await expect.poll(angle).not.toBe(before);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.waitForTimeout(200);
  const still = await angle();
  await page.waitForTimeout(300);
  expect(await angle()).toBe(still);
});
