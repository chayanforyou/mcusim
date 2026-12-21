import { devices, expect, test } from "@playwright/test";

/** What the server's HTML shows by itself, before any script has run. */
test.use({ javaScriptEnabled: false });

test("the canvas shows the logo, not the empty state, until the circuit is read", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status", { name: "Opening the circuit" })).toBeVisible();
  await expect(page.getByText("Drop parts here")).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Rotate your phone to landscape" })).toBeHidden();
});

test("a phone held upright shows the rotate hint from the first paint", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ ...devices["Pixel 7"], baseURL, javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.getByRole("dialog", { name: "Rotate your phone to landscape" })).toBeVisible();
  await context.close();
});
