import path from "node:path";
import { expect, type Page } from "@playwright/test";

/** A 12 V source across a 10k / 5k divider (V(out) = 4 V): V1, R1, R2, GND1, NL1, wires w1 to w7. */
const DIVIDER = path.join(process.cwd(), "e2e/fixtures/divider.mcusim.json");

/**
 * Open the divider through the file input, as File → Open does. Waits for the engine first
 * (Run enabled): by then the page is hydrated, so the input's change is not lost.
 */
export async function openDivider(page: Page) {
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').first().setInputFiles(DIVIDER);
  await expect(page.locator('[data-part="R2"]')).toBeVisible();
}
