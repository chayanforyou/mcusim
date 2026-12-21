import { expect, test } from "@playwright/test";
import { openDivider } from "./helpers";

test("places a part by tapping on a phone and opens the file menu", async ({ page }) => {
  await page.goto("/");
  // Held upright, the phone is asked to turn sideways; portrait still works.
  const hint = page.getByRole("dialog", { name: "Rotate your phone to landscape" });
  await expect(hint).toBeVisible();
  await page.getByRole("button", { name: "Continue in portrait" }).tap();
  await expect(hint).toBeHidden();
  // It stays away after a reload in the same session.
  await page.reload();
  await expect(page.getByTestId("canvas")).toBeVisible();
  await expect(hint).toBeHidden();
  await openDivider(page);

  await page.getByRole("button", { name: "Parts" }).tap();
  await page.getByRole("button", { name: "Capacitor" }).tap();
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.touchscreen.tap(canvas.x + canvas.width / 2, canvas.y + canvas.height - 80);
  await expect(page.locator('[data-part="C1"]')).toBeVisible();

  await page.getByRole("button", { name: "File menu" }).tap();
  await expect(page.getByRole("menuitem", { name: "Save" })).toBeVisible();
});

test("in landscape: no hint, panels as drawers, the dock folded", async ({ page }) => {
  await page.setViewportSize({ width: 915, height: 412 });
  await page.goto("/");
  await openDivider(page);
  await expect(page.getByRole("dialog", { name: "Rotate your phone to landscape" })).toBeHidden();
  await expect(page.getByRole("tabpanel")).toHaveCount(0);
  // The canvas gets most of the height.
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  expect(canvas.height).toBeGreaterThan(250);
  await page.getByRole("button", { name: "Parts" }).tap();
  await expect(page.getByRole("button", { name: "Capacitor" })).toBeVisible();
});
