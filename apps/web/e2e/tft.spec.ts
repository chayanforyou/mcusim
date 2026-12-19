import path from "node:path";
import { expect, test } from "@playwright/test";

/** An Uno bit-bangs 3-wire 9-bit SPI (as the user's ESP32 driver) into a 2.8" ST7789. */
test("a TFT shows what an Uno draws on it", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(path.join(process.cwd(), "e2e/fixtures/tft.mcusim.json"));
  await page.getByRole("button", { name: "Run" }).click();
  const tft = page.getByTestId("tft-TFT2");
  await expect(tft).toHaveAttribute("data-on", "", { timeout: 30_000 });
  const pixel = (x: number, y: number) =>
    tft.evaluate(
      (c: HTMLCanvasElement, [px, py]) => Array.from(c.getContext("2d")!.getImageData(px, py, 1, 1).data),
      [x, y],
    );
  // The yellow square is drawn last (after MADCTL MY|MV, at the top-right corner).
  await expect.poll(() => pixel(237, 3), { timeout: 60_000 }).toEqual([255, 255, 0, 255]);
  expect(await pixel(10, 10)).toEqual([255, 0, 0, 255]);
  expect(await pixel(45, 12)).toEqual([0, 255, 0, 255]);
  await page
    .locator('[data-part="TFT2"]')
    .screenshot({ path: "/private/tmp/claude-501/s/887609407187/scratchpad/tft.png" });
});
