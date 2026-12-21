import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

const handle = (page: Page, id: string) => page.locator(`[data-wire-handle="${id}"]`);

/** Drag from the middle of `id` by (dx, dy) screen pixels. */
async function dragHandle(page: Page, id: string, dx: number, dy: number) {
  const b = (await handle(page, id).boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
  // V1 up and across to R1: two pieces, one corner.
  await page.locator('[data-wire="w1"]').click({ force: true });
});

test("a click selects the whole wire and shows its handles", async ({ page }) => {
  for (const id of ["w1", "w2"]) await expect(page.locator(`[data-wire="${id}"]`)).toHaveClass(/\bmarked\b/);
  await expect(page.locator("[data-wire-handle]")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-wire-handle]")).toHaveCount(0);
});

test("handles move a piece and a corner; the circuit stays wired", async ({ page }) => {
  const before = (await handle(page, "piece-1").boundingBox())!;
  await dragHandle(page, "piece-1", 0, -60);
  // Up and across, then down to R1's pin: three pieces, still selected.
  await expect(page.locator("[data-wire-handle]")).toHaveCount(7);
  expect((await handle(page, "piece-1").boundingBox())!.y).toBeLessThan(before.y - 30);
  await dragHandle(page, "point-1", 40, 0);
  await expect(page.getByText("No warnings.")).toBeVisible();
  // With nothing selected the side panel lists every net.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByText("4 V", { exact: true }).first()).toBeVisible();
});

test("an end comes off its pin, and undo puts it back", async ({ page }) => {
  await dragHandle(page, "point-2", -10, -60);
  await expect(page.getByText("No warnings.")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByText("No warnings.")).toBeVisible();
});
