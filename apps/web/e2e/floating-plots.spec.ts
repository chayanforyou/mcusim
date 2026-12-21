import { expect, test } from "@playwright/test";
import { openDivider } from "./helpers";

/** In a floating window the plot gets the room; the measurements come on request. */
for (const [tab, plot, table] of [
  ["Scope", "scope", "Min"],
  ["Logic", "logic", "%"],
] as const) {
  test(`the ${tab} window gives its width to the plot`, async ({ page }) => {
    await page.goto("/");
    await openDivider(page);
    if (tab === "Logic") {
      await page.getByRole("tab", { name: tab }).click();
      await page.getByLabel("Add channel").selectOption("out");
    } else {
      await page.keyboard.press("p");
      await page.locator('[data-wire="w3"]').click({ force: true });
      await page.keyboard.press("v");
    }
    await page.getByRole("button", { name: "Pop out" }).click();
    const win = page.getByRole("dialog", { name: tab });
    const share = async () =>
      (await win.getByTestId(plot).boundingBox())!.width / (await win.boundingBox())!.width;
    await page.getByRole("button", { name: "Run" }).click();
    await expect.poll(share).toBeGreaterThan(0.7);
    await expect(win.getByRole("table").getByText(table)).toHaveCount(0);
    await win.getByRole("button", { name: "Measurements" }).click();
    await expect(win.getByRole("table").getByText(table).first()).toBeVisible();
  });
}
