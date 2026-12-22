import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
});

const run = (page: Page) => page.getByRole("button", { name: "Run", exact: true }).click();
const parts = (page: Page) =>
  page.locator("[data-part]").evaluateAll((all) => all.map((part) => part.outerHTML));

/** Drags from the middle of `selector` by (`dx`, `dy`) pixels. */
async function drag(page: Page, selector: string, dx: number, dy: number) {
  const b = (await page.locator(selector).first().boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

test("a running or paused circuit cannot be selected or edited; a stopped one can", async ({ page }) => {
  test.slow(); // many gestures, twice
  // What is selected or in hand is put away.
  await page.locator('[data-part="R2"]').click();
  await run(page);
  const marked = page.locator(".marked");
  await expect(marked).toHaveCount(0);
  await expect(page.getByText("4 V", { exact: true }).first()).toBeVisible();

  const wires = await page.locator("[data-wire]").count();
  const before = await parts(page);
  const tryAll = async () => {
    for (const item of ['[data-part="R2"]', '[data-part="NL1"]', '[data-wire="w1"]']) {
      await drag(page, item, 0, 0);
      await expect(marked).toHaveCount(0);
      await drag(page, item, 60, 40);
      await expect(marked).toHaveCount(0);
    }
    for (const key of ["ControlOrMeta+a", "Delete", "ArrowRight", "r", "ControlOrMeta+z", "w", "p", "l", "g"])
      await page.keyboard.press(key);
    await drag(page, '[data-part="R1"]', 0, 0);
    await expect(marked).toHaveCount(0);
    await expect(page.locator("[data-probe-marker]")).toHaveCount(0);
    await expect(page.locator("[data-wire]")).toHaveCount(wires);
    expect(await parts(page)).toEqual(before);
  };
  await tryAll();
  await page.getByRole("button", { name: "Pause" }).click();
  await tryAll();

  for (const name of ["Wire (W)", "Net label", "Scope probe (P)", "Logic probe (Shift+P)", "Text note"])
    await expect(page.locator("[data-canvas-chrome]").getByRole("button", { name })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Capacitor" }).first()).toBeDisabled();

  await page.getByRole("button", { name: "Stop" }).click();
  // The drags moved the view.
  await page.getByRole("button", { name: "Fit to view" }).first().click();
  await page.locator('[data-part="R2"]').click();
  await expect(page.getByLabel("Resistance")).toBeVisible();
  await page.keyboard.press("Delete");
  await expect(page.locator('[data-part="R2"]')).toHaveCount(0);
});

test("switches, sensors and other live parts are still operated during a run", async ({ page }) => {
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  const place = async (search: string, name: RegExp, x: number) => {
    await page.getByLabel("Search parts").fill(search);
    await page.getByRole("button", { name }).first().click();
    await page.mouse.click(canvas.x + x, canvas.y + canvas.height - 90);
    await page.keyboard.press("Escape");
  };
  await place("ldr", /LDR/i, 120);
  await place("hc-sr04", /HC-SR04/i, 330);
  await run(page);
  await expect(page.getByTestId("sim-time")).toHaveText(/^[\d.]+ \S*s$/);
  for (const kind of [/lx/, /cm/]) {
    const part = page.locator("[data-part]").filter({ hasText: kind });
    const id = await part.getAttribute("data-part");
    const value = await part.textContent();
    await drag(page, `[data-part="${id}"]`, 60, 0);
    await expect(part).not.toHaveText(value!);
  }
  await expect(page.locator(".marked")).toHaveCount(0);
});
