import path from "node:path";
import { expect, test } from "@playwright/test";

/** A pattern generator clocks the MAX7219 init and a smiley (26 lit dots) into module DS2. */
test("a MAX7219 module shows what is clocked into it", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(path.join(process.cwd(), "e2e/fixtures/max7219.mcusim.json"));
  const ds = page.locator('[data-part="DS2"]');
  await expect(ds).toBeVisible();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(ds.locator("[data-lit]")).toHaveCount(26, { timeout: 20_000 });
  await ds.screenshot({ path: "/private/tmp/claude-501/s/887609407187/scratchpad/max7219.png" });
});
