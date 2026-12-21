import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

const box = async (page: Page, id: string) => (await page.getByTestId(`tools-${id}`).boundingBox())!;

/** Drag from (x, y) by (dx, dy). */
async function drag(page: Page, x: number, y: number, dx: number, dy = 0) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
}

test("tool panels take one, two or many rows by their sides, and remember it", async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
  // One row, left of the Drawing panel's single column.
  const row = await box(page, "wiring");
  const drawing = await box(page, "drawing");
  expect(row.width).toBeGreaterThan(row.height * 3);
  expect(row.x + row.width).toBeLessThan(drawing.x);
  expect(drawing.height).toBeGreaterThan(drawing.width * 3);

  // The left edge in by three tools: two rows; the right side stays.
  await drag(page, row.x, row.y + 40, 114);
  const two = await box(page, "wiring");
  expect(two.width).toBeCloseTo(row.width - 114, 0);
  expect(two.x + two.width).toBeCloseTo(row.x + row.width, 0);
  expect(two.height).toBeCloseTo(row.height + 38, 0);

  // The right edge in as far as it goes: one column; the left side stays.
  await drag(page, two.x + two.width, two.y + 40, -400);
  const column = await box(page, "wiring");
  expect(column.x).toBeCloseTo(two.x, 0);
  // One of the buttons folds the panel; the others are its tools.
  const tools = (await page.getByTestId("tools-wiring").getByRole("button").count()) - 1;
  expect(column.height).toBeCloseTo(row.height + (tools - 1) * 38, 0);

  await page.reload();
  await expect.poll(async () => box(page, "wiring")).toEqual(column);
  await page.getByTestId("tools-wiring").getByText("Wiring").dblclick();
  await expect.poll(async () => box(page, "wiring")).toEqual(row);
});

test("the panels move and fold apart from each other", async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
  const [wiring, drawing] = [await box(page, "wiring"), await box(page, "drawing")];
  await drag(page, drawing.x + 12, drawing.y + 12, -200, 150);
  const moved = await box(page, "drawing");
  expect(moved.x).toBeCloseTo(drawing.x - 200, 0);
  expect(moved.y).toBeCloseTo(drawing.y + 150, 0);
  expect(await box(page, "wiring")).toEqual(wiring);

  await page.getByRole("button", { name: "Fold Drawing" }).click();
  await expect(page.getByRole("button", { name: "Text note" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open Drawing" }).click();
  await page.getByRole("button", { name: "Text note" }).click();
  await expect(page.getByRole("button", { name: "Text note" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Select (Esc)" })).toHaveAttribute("aria-pressed", "false");
});

test("the toolbar copies, cuts, pastes, deletes and zooms", async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
  const bar = page.getByRole("banner");
  const button = (name: string) => bar.getByRole("button", { name, exact: true });
  const resistors = page.locator('[data-part^="R"]');
  for (const name of ["Copy", "Cut", "Paste", "Delete"]) await expect(button(name)).toBeDisabled();

  await page.locator('[data-part="R2"]').click();
  await button("Copy").click();
  await button("Paste").click();
  await expect(resistors).toHaveCount(3);
  await button("Delete").click();
  await expect(resistors).toHaveCount(2);
  await page.locator('[data-part="R2"]').click();
  await button("Cut").click();
  await expect(resistors).toHaveCount(1);
  await button("Paste").click();
  await expect(resistors).toHaveCount(2);

  const zoom = async () => Number(await page.getByTestId("canvas").getAttribute("data-zoom"));
  const start = await zoom();
  await button("Zoom in").click();
  await expect.poll(zoom).toBeGreaterThan(start);
  await button("Zoom out").click();
  await button("Zoom out").click();
  await expect.poll(zoom).toBeLessThan(start);
  await button("Fit to view").click();
  await expect.poll(zoom).toBeGreaterThan(0);

  // A narrower window has no room for them there: zoom floats, delete joins Wiring.
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(button("Zoom in")).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("button", { name: "Zoom in" })).toBeVisible();
  await expect(page.getByTestId("tools-wiring").getByRole("button", { name: "Delete (Del)" })).toBeVisible();
});
