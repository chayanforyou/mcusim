import { expect, test, type Page } from "@playwright/test";

async function openEcho(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
  await page.getByRole("button", { name: /^Arduino Uno serial echo/ }).click();
  await page.getByRole("tab", { name: "Serial" }).click();
}
/** The net label `name` on the canvas. */
const label = (page: Page, name: string) => page.locator('[data-part^="NL"]').filter({ hasText: name });
const markers = (page: Page) => page.locator('[data-probe-marker="serial"]');

test("the serial probe connects RX, then TX, to a chip by hand", async ({ page }) => {
  await openEcho(page);
  // The example opens with both on; without them the Serial tab shows nothing.
  await expect(page.getByLabel("Baud rate")).toHaveValue("9600");
  await page.getByRole("button", { name: "Remove RX probe" }).click();
  await page.getByRole("button", { name: "Remove TX probe" }).click();
  await expect(page.getByLabel("Baud rate")).toHaveCount(0);
  await expect(markers(page)).toHaveCount(0);

  // Crossed over, as a USB-serial adapter: RX on the chip's TX, TX on its RX.
  await page.keyboard.press("u");
  await label(page, "tx").click();
  await expect(markers(page)).toHaveAttribute("data-channel", "RX");
  await label(page, "rx").click();
  await expect(markers(page)).toHaveCount(2);

  await page.getByRole("button", { name: "Run" }).click();
  const out = page.getByTestId("serial-output");
  await expect(out).toHaveText("Echo ready\n", { timeout: 20_000 });
  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("hello pin");
  await input.press("Enter");
  await expect(out).toHaveText("Echo ready\nhello pin\n", { timeout: 20_000 });
});

test("RX alone only receives, TX alone only sends", async ({ page }) => {
  await openEcho(page);
  const input = page.getByRole("textbox", { name: "Serial input" });
  const out = page.getByTestId("serial-output");
  await page.getByRole("button", { name: "Remove TX probe" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(out).toHaveText("Echo ready\n", { timeout: 20_000 });
  await expect(input).toBeDisabled();
  // The chip's RX is open now: it must idle, not echo noise.
  await page.waitForTimeout(3000);
  await expect(out).toHaveText("Echo ready\n");

  // RX off; then one click on the chip's RX is the Serial tab's RX, a second one its TX.
  await page.getByRole("button", { name: "Remove RX probe" }).click();
  await page.keyboard.press("u");
  await label(page, "rx").click();
  await label(page, "rx").click();
  await expect(markers(page)).toHaveAttribute("data-channel", "TX");
  await expect(input).toBeEnabled();
  await input.fill("x");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  await expect(out).toHaveText("");
});

test("the I2C memory example takes a line typed with Enter", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
  await page.getByRole("button", { name: /^Arduino Uno keeps text in I2C memory/ }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("tab", { name: "Serial" }).click();
  await expect(page.getByText("Memory:").first()).toBeVisible();
  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("hello");
  await input.press("Enter");
  await expect(page.getByText("Memory: hello")).toBeVisible();
});
