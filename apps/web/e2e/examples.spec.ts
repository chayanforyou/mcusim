import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
});

/** The one place that knows where the Examples entry lives. */
const openExamples = async (page: Page) => {
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
};

test("a first visit opens an empty, untitled circuit that offers the examples", async ({ page }) => {
  await expect(page.getByRole("textbox", { name: "File name" })).toHaveValue("untitled");
  await expect(page.locator("[data-part]")).toHaveCount(0);
  await page.getByRole("button", { name: "Open an example" }).click();
  await expect(page.getByRole("dialog", { name: "Examples" })).toBeVisible();
});

test("search the examples, open two, undo one and run the other", async ({ page }) => {
  const dialog = page.getByRole("dialog", { name: "Examples" });
  const search = dialog.getByRole("searchbox", { name: "Search examples" });
  const cards = dialog.getByRole("list", { name: "Examples" }).getByRole("button");
  const fileName = page.getByLabel("File name");

  // Keyboard: the search is focused on open; type, Enter opens the first match.
  await openExamples(page);
  await expect(search).toBeFocused();
  await expect(dialog.getByRole("button", { name: /^Microcontrollers, \d+$/ })).toBeVisible();
  // Every word must match (case-insensitive): only one example has all three.
  await search.fill("ZENER Shunt regulator");
  await expect(cards).toHaveCount(1);
  await search.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(fileName).toHaveValue("zener-regulator");
  await expect(page.locator('[data-part="D1"]')).toBeVisible();

  // Filters combine: Advanced AND Power shows as many cards as the Power chip counts, fewer
  // than all, and the half bridge among them.
  await openExamples(page);
  const all = await cards.count();
  const advanced = dialog
    .getByRole("group", { name: "Difficulty" })
    .getByRole("button", { name: "Advanced" });
  await advanced.click();
  await expect(advanced).toHaveAttribute("aria-pressed", "true");
  const power = dialog.getByRole("button", { name: /^Power, \d+$/ });
  const counted = Number((await power.getAttribute("aria-label"))!.split(", ")[1]);
  await power.click();
  await expect(cards).toHaveCount(counted);
  expect(counted).toBeGreaterThan(0);
  expect(counted).toBeLessThan(all);
  await expect(dialog.getByRole("button", { name: /^MOSFET half bridge/ })).toBeVisible();

  // Arrow keys move between cards; Escape closes without opening anything.
  await dialog.getByRole("button", { name: /^All, \d+$/ }).click();
  await dialog.getByRole("group", { name: "Difficulty" }).getByRole("button", { name: "All" }).click();
  await search.fill("led");
  await search.press("ArrowDown");
  await expect(cards.first()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(cards.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(fileName).toHaveValue("zener-regulator");

  // Mouse: a second example replaces the first, and Undo brings the first back.
  await openExamples(page);
  await search.fill("divider");
  await dialog.getByRole("button", { name: /^Voltage divider,/ }).click();
  await expect(fileName).toHaveValue("voltage-divider");
  await page.getByRole("button", { name: "Undo (Ctrl+Z)" }).click();
  await expect(fileName).toHaveValue("zener-regulator");
  await page.getByRole("button", { name: "Redo (Ctrl+Shift+Z)" }).click();
  await expect(fileName).toHaveValue("voltage-divider");

  // It runs: the voltmeter reads the divider's 5.4 V.
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("reading-VM1")).toHaveText("5.4 V", { timeout: 15_000 });
});

test("an opened example takes the focus, so Space runs it instead of reopening the File menu", async ({
  page,
}) => {
  const fileButton = page.getByRole("button", { name: "File menu" });
  const fileMenu = page.getByRole("menu", { name: "File" });

  // Escape without a choice still hands focus back to the menu button.
  await fileButton.click();
  await expect(fileMenu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(fileMenu).toBeHidden();
  await expect(fileButton).toBeFocused();

  await openExamples(page);
  const dialog = page.getByRole("dialog", { name: "Examples" });
  await dialog.getByRole("searchbox", { name: "Search examples" }).fill("divider");
  await dialog.getByRole("button", { name: /^Voltage divider,/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("canvas")).toBeFocused();

  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(fileMenu).toBeHidden();
});

test("every card shows a drawn preview once scrolled into view", async ({ page }) => {
  const dialog = page.getByRole("dialog", { name: "Examples" });
  await openExamples(page);
  const last = dialog.getByRole("list", { name: "Examples" }).getByRole("button").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator("svg [data-part]").first()).toBeAttached();
});

test("an example opens filling the canvas, with its probes on the scope", async ({ page }) => {
  const scopeTab = page.getByRole("tab", { name: /^Scope/ });
  await openExamples(page);
  await page.getByRole("dialog", { name: "Examples" }).getByRole("searchbox").fill("555 astable LED flasher");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("File name")).toHaveValue("astable-555");
  // The dock shows the example's stored probes.
  await expect(scopeTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("cell", { name: "V(cap)", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "V(out)", exact: true })).toBeVisible();

  // Fitted: the drawing fills the canvas's limiting side, in its middle, clear of the tool panels.
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  const rects = (selector: string) =>
    page.locator(selector).evaluateAll((els) =>
      els
        .filter((e) => e.checkVisibility())
        .map((e) => e.getBoundingClientRect())
        .map(({ left, top, right, bottom }) => ({ left, top, right, bottom })),
    );
  const [drawn, chrome] = [await rects("[data-part], [data-note]"), await rects("[data-canvas-chrome]")];
  for (const d of drawn)
    for (const c of chrome)
      expect(d.right < c.left || d.left > c.right || d.bottom < c.top || d.top > c.bottom).toBe(true);
  const [top, bottom] = [Math.min(...drawn.map((d) => d.top)), Math.max(...drawn.map((d) => d.bottom))];
  const [left, right] = [Math.min(...drawn.map((d) => d.left)), Math.max(...drawn.map((d) => d.right))];
  const above = top - canvas.y;
  const below = canvas.y + canvas.height - bottom;
  expect(Math.min(above, below, left - canvas.x, canvas.x + canvas.width - right)).toBeGreaterThan(0);
  // In the middle, or right under the Wiring panel where the circuit reaches below it.
  const panel = Math.min(...chrome.map((c) => c.bottom)) - canvas.y;
  expect(above).toBeLessThan(Math.max(below, panel) + 30);
  expect(Math.max((right - left) / canvas.width, (bottom - top) / canvas.height)).toBeGreaterThan(0.75);

  // Another example without probes starts with an empty scope (nothing carried over).
  await openExamples(page);
  await page.getByRole("dialog", { name: "Examples" }).getByRole("searchbox").fill("Voltage divider");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("File name")).toHaveValue("voltage-divider");
  await scopeTab.click();
  await expect(page.getByRole("cell", { name: "V(cap)", exact: true })).toHaveCount(0);
});

test("the stepper example turns its rotor while it runs", async ({ page }) => {
  const dialog = page.getByRole("dialog", { name: "Examples" });
  await openExamples(page);
  const search = dialog.getByRole("searchbox", { name: "Search examples" });
  await search.fill("stepper motor half steps");
  await search.press("Enter");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Run" }).click();
  const angle = async () => Number(await page.getByTestId("stepper-ST1").getAttribute("data-angle"));
  await expect.poll(angle, { timeout: 25_000 }).toBeGreaterThan(5);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect.poll(angle).toBe(0);
});
