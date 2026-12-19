import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
});

async function pickNoteTool(page: Page, name: string) {
  // Scoped to the strip: the parts palette has a "Notes" category too.
  const strip = page.getByTestId("tool-strip");
  await strip.getByRole("button", { name: "Notes" }).click();
  await strip.getByRole("button", { name }).click();
}

/** Drag on the canvas from (x0, y0) to (x1, y1), in pixels from its top left. */
async function drag(page: Page, x0: number, y0: number, x1: number, y1: number) {
  const c = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.move(c.x + x0, c.y + y0);
  await page.mouse.down();
  await page.mouse.move(c.x + (x0 + x1) / 2, c.y + (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(c.x + x1, c.y + y1, { steps: 4 });
  await page.mouse.up();
}

async function addText(page: Page, x: number, y: number, text: string) {
  await pickNoteTool(page, "Text note");
  const c = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.click(c.x + x, c.y + y);
  const field = page.getByRole("textbox", { name: "Note text" });
  await field.fill(text);
  await field.press("Enter");
}

test("draws each kind of note, edits, moves, undoes and restores them", async ({ page }) => {
  await pickNoteTool(page, "Box note");
  await drag(page, 30, 90, 150, 170);
  const box = page.locator("rect[data-note]");
  await expect(box).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Box" })).toBeAttached();

  await pickNoteTool(page, "Ellipse note");
  await drag(page, 30, 200, 150, 260);
  await expect(page.locator("ellipse[data-note]")).toHaveCount(1);

  await pickNoteTool(page, "Line note");
  await drag(page, 30, 290, 150, 330);
  await expect(page.locator("line[data-note]")).toHaveCount(1);

  await addText(page, 200, 90, "Divider notes");
  const text = page.locator("text[data-note]");
  await expect(text).toHaveText("Divider notes");

  // Double-click edits the text in place.
  // Notes take no pointer events themselves (the canvas hit-tests them), so skip the check.
  await text.dblclick({ force: true });
  const field = page.getByRole("textbox", { name: "Note text" });
  await field.fill("Edited note");
  await field.press("Enter");
  await expect(text).toHaveText("Edited note");

  // Drag the box by its top edge (not a corner handle).
  await page.keyboard.press("Escape");
  const before = (await box.boundingBox())!;
  const c = (await page.getByTestId("canvas").boundingBox())!;
  const x = before.x + before.width / 2 - c.x;
  const y = before.y - c.y;
  await drag(page, x, y, x + 60, y + 40);
  const after = (await box.boundingBox())!;
  expect(after.x).toBeGreaterThan(before.x + 30);
  expect(after.y).toBeGreaterThan(before.y + 20);

  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await box.boundingBox())!.x).toBeCloseTo(before.x, 0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await box.boundingBox())!.x).toBeCloseTo(after.x, 0);

  await page.waitForTimeout(800); // autosave debounce
  await page.reload();
  await expect(page.locator("rect[data-note]")).toHaveCount(1);
  await expect(page.locator("ellipse[data-note]")).toHaveCount(1);
  await expect(page.locator("line[data-note]")).toHaveCount(1);
  await expect(page.locator("text[data-note]")).toHaveText("Edited note");
});

test("a note never blocks the part on top and the circuit still runs", async ({ page }) => {
  // A filled box over the whole divider.
  const c = (await page.getByTestId("canvas").boundingBox())!;
  await pickNoteTool(page, "Box note");
  await drag(page, 10, 70, c.width - 10, c.height - 70);
  await page.getByRole("checkbox", { name: "Faint fill" }).check();

  await page.keyboard.press("Escape");
  await page.locator('[data-part="R2"]').click();
  await expect(page.getByLabel("Resistance")).toBeVisible();

  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByText("4 V", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("No warnings.")).toBeVisible();
});

test("deletes a note with the Delete key", async ({ page }) => {
  await addText(page, 200, 90, "Temporary");
  await expect(page.locator("text[data-note]")).toHaveCount(1);
  await page.keyboard.press("Delete");
  await expect(page.locator("text[data-note]")).toHaveCount(0);
});
