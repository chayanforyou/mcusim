import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

const partIds = (page: Page) =>
  page.locator("[data-part]").evaluateAll((els) => els.map((e) => e.getAttribute("data-part")).sort());

test("a share link opens the same circuit in a fresh browser and leaves no fragment", async ({
  page,
  browser,
}) => {
  await page.goto("/");
  await openDivider(page);
  const name = page.getByRole("textbox", { name: "File name" });
  await name.fill("shared-divider");
  await name.press("Enter");
  const parts = await partIds(page);

  await page.getByRole("button", { name: "Share link" }).click();
  const field = page.getByRole("textbox", { name: "Share link" });
  await expect(field).toHaveValue(/#s=1\./);
  await expect(page.getByTestId("share-length")).toContainText("characters");
  const link = await field.inputValue();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const other = await browser.newContext();
  const visitor = await other.newPage();
  await visitor.goto(link);
  await expect(visitor.getByRole("textbox", { name: "File name" })).toHaveValue("shared-divider");
  expect(await partIds(visitor)).toEqual(parts);
  expect(new URL(visitor.url()).hash).toBe("");
  await other.close();
});

test("a damaged link reports an error and keeps the document", async ({ page }) => {
  await page.goto("/#s=1.not-a-real-circuit");
  await expect(page.getByText(/Could not open the shared link/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "File name" })).toHaveValue("untitled");
  expect(new URL(page.url()).hash).toBe("");
});
