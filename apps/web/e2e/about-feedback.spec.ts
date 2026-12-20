import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
});

test("About shows the version, the maker and the repository, and Escape closes it", async ({ page }) => {
  await page.getByRole("button", { name: "About" }).click();
  const about = page.getByRole("dialog", { name: "About" });
  await expect(about).toBeVisible();
  await expect(about.getByTestId("about-version")).toHaveText(/^v\d+\.\d+\.\d+/);
  await expect(about.getByTestId("about-maker")).toContainText("Chayan Mistry");
  const maker = about.getByRole("link", { name: /Chayan Mistry on GitHub \(@chayanforyou\)/ });
  await expect(maker).toContainText("@chayanforyou");
  await expect(maker).toHaveAttribute("href", "https://github.com/chayanforyou");
  await expect(maker).toHaveAttribute("rel", "noopener noreferrer");
  await expect(about.getByRole("link", { name: "Repository on GitHub" })).toHaveAttribute(
    "href",
    "https://github.com/chayanforyou/mcusim",
  );
  await expect(about.getByRole("link", { name: "Issues on GitHub" })).toHaveAttribute(
    "href",
    "https://github.com/chayanforyou/mcusim/issues",
  );
  await expect(about.getByTestId("about-engine")).toContainText("loaded");
  await page.keyboard.press("Escape");
  await expect(about).toHaveCount(0);
});

test("Feedback opens a prefilled GitHub issue in a new tab", async ({ page }) => {
  // Record what the app asks to open instead of loading github.com.
  await page.evaluate(() => {
    const w = window as unknown as { opened: [string, string, string][] };
    w.opened = [];
    window.open = (url, target, features) => {
      w.opened.push([String(url), String(target), String(features)]);
      return null;
    };
  });
  await page.getByRole("button", { name: "Feedback" }).click();
  const dialog = page.getByRole("dialog", { name: "Feedback" });
  const send = dialog.getByRole("button", { name: "Send on GitHub" });
  await expect(send).toBeDisabled();
  await expect(dialog.getByText(/public GitHub issue/)).toBeVisible();

  // The kinds are a radio group: arrow keys move the choice.
  await dialog.getByRole("radio", { name: /Bug/ }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("radio", { name: /Idea/ })).toBeChecked();

  await dialog.getByLabel("Message").fill("Zoom presets\nwould help.");
  await expect(send).toBeEnabled();
  await send.click();
  await expect(dialog).toHaveCount(0);

  const opened = await page.evaluate(() => (window as unknown as { opened: string[][] }).opened);
  expect(opened).toHaveLength(1);
  const [url, target, features] = opened[0];
  expect(target).toBe("_blank");
  expect(features).toBe("noopener,noreferrer");
  const u = new URL(url);
  expect(u.origin + u.pathname).toBe("https://github.com/chayanforyou/mcusim/issues/new");
  expect(u.searchParams.get("title")).toBe("[Idea] Zoom presets");
  expect(u.searchParams.get("labels")).toBe("enhancement");
  expect(u.searchParams.get("body")).toMatch(/^Zoom presets\nwould help\.\n\n---\nApp: mcusim web /);
});
