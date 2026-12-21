import { expect, test } from "@playwright/test";
import { openDivider } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
});

test("W then two clicks draws a wire", async ({ page }) => {
  const before = await page.locator("[data-wire]").count();
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.keyboard.press("w");
  await expect(page.getByRole("button", { name: "Wire (W)" })).toHaveAttribute("aria-pressed", "true");
  await page.mouse.click(canvas.x + 80, canvas.y + canvas.height - 60);
  await page.mouse.click(canvas.x + 200, canvas.y + canvas.height - 60);
  await page.keyboard.press("Escape");
  expect(await page.locator("[data-wire]").count()).toBe(before + 1);
});

test("L starts placing a net label", async ({ page }) => {
  await page.keyboard.press("l");
  await expect(page.getByRole("button", { name: "Net label" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Click to place · Esc to finish")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Net label" })).toHaveAttribute("aria-pressed", "false");
});

test("R rotates the selected part", async ({ page }) => {
  const part = page.locator('[data-part="R1"]');
  // The drawn body only: the id and value text beside it would blur its shape.
  const body = part.locator("g[transform]").first();
  const before = (await body.boundingBox())!;
  await part.click();
  await page.keyboard.press("r");
  await expect
    .poll(async () => {
      const b = (await body.boundingBox())!;
      return Math.sign(b.width - b.height);
    })
    .toBe(-Math.sign(before.width - before.height));
});

test("X, Y and the toolbar buttons flip the selected part, and keep it wired", async ({ page }) => {
  const part = page.locator('[data-part="R1"]');
  const body = part.locator("g[transform]").first();
  const before = (await body.getAttribute("transform"))!;
  expect(before).not.toContain("scale");
  await part.click();
  await page.keyboard.press("x");
  await expect(body).toHaveAttribute("transform", /scale/);
  await page.getByRole("button", { name: "Flip horizontal" }).click();
  await expect(body).toHaveAttribute("transform", before);
  await page.getByRole("button", { name: "Flip vertical" }).click();
  await expect(body).toHaveAttribute("transform", /scale/);
  await page.keyboard.press("y");
  await expect(body).toHaveAttribute("transform", before);
  // Narrower windows have these in the Wiring panel, beside its own Rotate.
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.getByRole("button", { name: "Rotate right" }).click();
  await page.getByRole("button", { name: "Rotate left" }).click();
  await expect(body).toHaveAttribute("transform", before);
});

test("R turns the part being placed before it is dropped", async ({ page }) => {
  await page.getByRole("button", { name: "Capacitor" }).click();
  await page.keyboard.press("r");
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.click(canvas.x + 160, canvas.y + canvas.height - 140);
  const part = page.locator('[data-part="C1"]');
  await expect(part).toBeVisible();
  // Its pins sit side by side when upright, so a quarter turn makes it taller than wide.
  const b = (await part.boundingBox())!;
  expect(b.height).toBeGreaterThan(b.width);
});

test("Space runs, then pauses and resumes", async ({ page }) => {
  await page.getByTestId("canvas").click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.press("Shift+S");
  await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
});

test("Space held while the canvas is dragged pans and does not run", async ({ page }) => {
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.move(canvas.x + 40, canvas.y + 40);
  await page.keyboard.down("Space");
  await page.mouse.down();
  await page.mouse.move(canvas.x + 120, canvas.y + 90, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
});

test("typing a W in a text field does not switch tools", async ({ page }) => {
  const name = page.getByRole("textbox", { name: "File name" });
  await name.click();
  await name.press("w");
  await expect(page.getByRole("button", { name: "Wire (W)" })).toHaveAttribute("aria-pressed", "false");
  await name.press("Escape");

  const search = page.getByLabel("Search parts");
  await search.click();
  await search.press("w");
  await expect(search).toHaveValue("w");
  await expect(page.getByRole("button", { name: "Wire (W)" })).toHaveAttribute("aria-pressed", "false");
});

test("? opens the shortcut list and Escape closes it", async ({ page }) => {
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Place a net label");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: /^Keyboard shortcuts/ }).click();
  await expect(dialog).toBeVisible();
});
