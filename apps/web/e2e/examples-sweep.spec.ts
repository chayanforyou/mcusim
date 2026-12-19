/**
 * Every example, opened and run in the real app: one test per category, one
 * step per example. Each must load, keep running for a moment without an
 * error, warning, console error or page error, and leaves a screenshot of the
 * canvas taken while it runs in `test-results/examples-sweep/<category>/<id>.png`
 * (see `sweep-sheet.mjs`).
 *
 * Slow (all examples), so it runs only in the `sweep` project:
 * `npm run e2e:sweep` (sets SWEEP=1, see playwright.config.ts).
 */
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CATEGORIES } from "../src/examples/types";

/** Wall-clock time each example runs before it is checked. */
const RUN_MS = 1500;
const OUT = path.join(process.cwd(), "test-results/examples-sweep");
/** "Op amps" → "op-amps". */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Examples" });

/** Open File → Examples with only `category`'s cards shown. */
async function openCategory(page: Page, category: string) {
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("searchbox", { name: "Search examples" }).fill("");
  await dialog.getByRole("group", { name: "Difficulty" }).getByRole("button", { name: "All" }).click();
  const chip = dialog.getByRole("group", { name: "Category" }).getByRole("button", { name: `${category}, ` });
  await chip.click();
  return { dialog, chip };
}

test.describe.configure({ mode: "parallel" });

for (const category of CATEGORIES) {
  test(`examples sweep: ${category}`, async ({ page }) => {
    const problems: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") problems.push(`console.error: ${m.text()}`);
    });
    page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));

    await page.goto("/");
    await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });

    // The category's example ids, from the cards (`data-example`), checked against the chip's count.
    const { dialog, chip } = await openCategory(page, category);
    const counted = Number((await chip.getAttribute("aria-label"))!.split(", ").pop());
    const cards = dialog.locator("[data-example]");
    await expect(cards).toHaveCount(counted);
    const ids = await cards.evaluateAll((els) => els.map((e) => e.getAttribute("data-example")!));
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    test.setTimeout(60_000 + ids.length * 20_000);

    const run = page.getByRole("button", { name: "Run" });
    const pause = page.getByRole("button", { name: "Pause" });
    const warningsTab = page.getByRole("tab", { name: /^Warnings/ });
    for (const id of ids) {
      await test.step(id, async () => {
        problems.length = 0;
        await openCategory(page, category);
        await dialogOf(page).locator(`[data-example="${id}"]`).click();
        await expect(dialogOf(page)).toBeHidden();
        expect.soft(await page.getByLabel("File name").inputValue(), `${id}: file name`).not.toBe("untitled");
        expect
          .soft(await page.getByTestId("canvas").locator("[data-part]").count(), `${id}: parts`)
          .toBeGreaterThan(0);

        // Fit to the canvas as it is now (the dock may have opened since the example was laid out).
        await page.getByRole("button", { name: "Fit to view" }).click();
        await run.click();
        await page.waitForTimeout(RUN_MS);
        // Still running: a run that stops on an error shows Run again.
        await expect.soft(pause, `${id}: still running after ${RUN_MS} ms`).toBeVisible();
        // What the user sees while it runs (displays and LEDs go dark after Stop): the canvas only.
        await page.getByTestId("canvas").screenshot({ path: path.join(OUT, slug(category), `${id}.png`) });

        await warningsTab.click();
        const warnings = await page.locator("ul[data-text-output] li").allTextContents();
        expect.soft(warnings, `${id}: warnings`).toEqual([]);
        expect.soft([...problems], `${id}: console and page errors`).toEqual([]);

        if (await pause.isVisible()) await page.getByRole("button", { name: "Stop" }).click();
        await expect.soft(run, `${id}: stopped`).toBeVisible();
      });
    }
  });
}
