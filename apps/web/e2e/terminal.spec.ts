import path from "node:path";
import { expect, test } from "@playwright/test";

const fixture = (name: string) => path.join(process.cwd(), `e2e/fixtures/${name}.mcusim.json`);

async function load(page: import("@playwright/test").Page, name: string, part: string) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').first().setInputFiles(fixture(name));
  await expect(page.locator(`[data-part="${part}"]`)).toBeVisible();
}

test("a terminal with TX looped to RX reads back what is typed", async ({ page }) => {
  await load(page, "terminal-loop", "TERM1");
  await page.getByRole("tab", { name: "TERM1" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await expect(input).toBeEnabled();
  await input.fill("loop 123");
  await input.press("Enter");
  await expect(page.getByTestId("terminal-TERM1")).toHaveText("loop 123\n", { timeout: 20_000 });
});

/**
 * The Uno echo firmware (500 kbaud USART) wired to a terminal: the terminal
 * decodes the TXD pin's waveform and drives RXD, with no serial-monitor shortcut.
 */
test("a terminal talks to an Arduino Uno over its pins", async ({ page }) => {
  await load(page, "uno-terminal", "TERM2");
  await page.getByRole("tab", { name: "TERM2" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  const out = page.getByTestId("terminal-TERM2");
  await expect(out).toHaveText("ready\n", { timeout: 20_000 });
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await page.getByLabel("Line ending").selectOption({ label: "Newline (LF)" });
  await input.fill("pins ok");
  await input.press("Enter");
  await expect(out).toHaveText("ready\nPINS OK\n", { timeout: 20_000 });
});
