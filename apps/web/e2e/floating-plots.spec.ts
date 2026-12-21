import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

/** Puts a scope probe on the divider's output wire. */
async function probeWire(page: Page) {
  await page.keyboard.press("p");
  await page.locator('[data-wire="w3"]').click({ force: true });
  await page.keyboard.press("v");
}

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
      await probeWire(page);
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

/** Every pixel of the plot as one string. */
const picture = (page: Page, plot: string) =>
  page
    .getByTestId(plot)
    .evaluate((el) => (el instanceof HTMLCanvasElement ? el : el.querySelector("canvas")!).toDataURL());

test("stopped plots take the new theme's colours at once", async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
  for (const [tab, plot] of [
    ["Scope", "scope"],
    ["Logic", "logic"],
  ]) {
    await page.getByRole("tab", { name: tab }).click();
    if (tab === "Logic") await page.getByLabel("Add channel").selectOption("out");
    else await probeWire(page);
    // Settled: two looks in a row are the same.
    let first = "";
    await expect
      .poll(async () => first === (first = await picture(page, plot)), { intervals: [300] })
      .toBe(true);
    await page.getByRole("button", { name: /^(Light|Dark) theme$/ }).click();
    await expect.poll(() => picture(page, plot)).not.toBe(first);
    const second = await picture(page, plot);
    // A redraw in the same theme changes nothing: the colours were already right.
    await page.setViewportSize({ width: 1290, height: 800 });
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => picture(page, plot)).toBe(second);
  }
});
