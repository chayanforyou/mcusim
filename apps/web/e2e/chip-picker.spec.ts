import { expect, test } from "@playwright/test";
import { openDivider } from "./helpers";

test("finds a chip by type number, shows its pins and places it", async ({ page }) => {
  await page.goto("/");
  await openDivider(page);

  await page.getByRole("button", { name: "Chip picker" }).click();
  const dialog = page.getByRole("dialog", { name: "Chip picker" });
  await expect(dialog.getByLabel("Search chips")).toBeFocused();
  await page.keyboard.type("595");

  await expect(dialog.getByRole("option").first()).toContainText("74HC595");
  const detail = dialog.getByTestId("chip-detail");
  await expect(detail).toContainText("8-bit shift register");
  for (const pin of ["SER", "SRCLK", "RCLK", "QH'"])
    await expect(detail.getByRole("cell", { name: pin, exact: true })).toBeVisible();

  // Enter places the highlighted chip: the dialog closes and the canvas places it on click.
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.click(canvas.x + 200, canvas.y + canvas.height - 160);
  await expect(page.locator('[data-part="U1"]')).toContainText("74HC595");
});

test("filters by family and places with the Place button", async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
  await page.getByRole("button", { name: "Chip picker" }).click();
  const dialog = page.getByRole("dialog", { name: "Chip picker" });
  await dialog.getByRole("button", { name: "PIC", exact: true }).click();
  await dialog.getByLabel("Search chips").fill("877");
  await expect(dialog.getByTestId("chip-detail")).toContainText("Program memory: 8K words");
  await dialog.getByRole("button", { name: "Place" }).click();
  await expect(dialog).toHaveCount(0);
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.click(canvas.x + 200, canvas.y + canvas.height - 160);
  await expect(page.locator('[data-part="U1"]')).toContainText("PIC16F877A");
});
