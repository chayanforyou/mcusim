import { expect, test } from "@playwright/test";

/** The Uno echo example: a probe on the pin the chip sends on, typed text into the one it reads. */
test("a serial probe reads a wire, and sends on another net", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
  await page.getByRole("button", { name: /^Arduino Uno serial echo/ }).click();
  // It opens with its serial probe; without one the Serial tab shows nothing.
  await page.getByRole("tab", { name: "Serial" }).click();
  await expect(page.getByLabel("Baud rate")).toHaveValue("9600");
  await expect(page.getByLabel("Send on")).toHaveValue("rx");
  await page.getByRole("button", { name: "Remove line" }).click();
  await expect(page.getByLabel("Serial device")).toHaveCount(0);
  await expect(page.getByText(/^Put a serial probe on/)).toBeVisible();
  await page.keyboard.press("u");
  await page.locator('[data-part^="NL"]').filter({ hasText: "tx" }).click();
  await expect(page.locator('[data-probe-marker="serial"]')).toHaveAttribute("data-channel", "S1");
  await expect(page.getByLabel("Serial device")).toHaveValue("tx");
  const input = page.getByRole("textbox", { name: "Serial input" });
  await expect(input).toBeDisabled();
  await page.getByLabel("Send on").selectOption("rx");
  await page.getByRole("button", { name: "Run" }).click();
  const out = page.getByTestId("serial-output");
  await expect(out).toHaveText("Echo ready\n", { timeout: 20_000 });
  await input.fill("hello pin");
  await input.press("Enter");
  await expect(out).toHaveText("Echo ready\nhello pin\n", { timeout: 20_000 });

  await page.getByRole("button", { name: "Remove line" }).click();
  await expect(page.locator('[data-probe-marker="serial"]')).toHaveCount(0);
});
