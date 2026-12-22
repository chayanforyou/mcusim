import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

/** Screen position of a part's origin (its symbol's centre). */
async function centreOf(page: Page, id: string) {
  const box = (await page.locator(`[data-part="${id}"]`).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
});

test("runs the divider, and again with a value edited", async ({ page }) => {
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByText("4 V", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await page.locator('[data-part="R2"]').click();
  const field = page.getByLabel("Resistance");
  await field.fill("10k");
  await field.press("Enter");
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByText("6 V", { exact: true }).first()).toBeVisible();
});

test("one voltage source changes its waveform in the side panel and stays wired", async ({ page }) => {
  await page.locator('[data-part="V1"]').click();
  const type = page.getByRole("combobox", { name: "Type" });
  await expect(type.locator("option")).toHaveText(["DC", "Sine (AC)", "Pulse / square", "PWL (points)"]);
  await type.selectOption({ label: "Pulse / square" });
  await expect(page.getByLabel("High level")).toBeVisible();
  await type.selectOption({ label: "PWL (points)" });
  await type.selectOption({ label: "DC" });
  // Nothing selected: the panel lists the nets' voltages.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByText("4 V", { exact: true }).first()).toBeVisible();
});

test("places a part, undoes and redoes it, and keeps it after reload", async ({ page }) => {
  await page.getByRole("button", { name: "Capacitor" }).click();
  const canvas = page.getByTestId("canvas");
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + 120, box.y + box.height - 120);
  await expect(page.locator('[data-part="C1"]')).toBeVisible();

  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator('[data-part="C1"]')).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(page.locator('[data-part="C1"]')).toBeVisible();

  await page.waitForTimeout(800); // autosave debounce
  await page.reload();
  await expect(page.locator('[data-part="C1"]')).toBeVisible();
});

test("drags a part and its wires follow", async ({ page }) => {
  const before = await page.locator("[data-wire]").count();
  const c = await centreOf(page, "R1");
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 10, c.y - 30, { steps: 5 });
  await page.mouse.move(c.x, c.y - 60, { steps: 5 });
  await page.mouse.up();
  const after = await centreOf(page, "R1");
  expect(after.y).toBeLessThan(c.y - 30);
  expect(await page.locator("[data-wire]").count()).toBeGreaterThanOrEqual(before);
  await expect(page.getByText("No warnings.")).toBeVisible();
});

test("box-selects, duplicates and deletes", async ({ page }) => {
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  // Everything in the divider fits inside the canvas after the initial fit.
  await page.mouse.move(canvas.x + 5, canvas.y + 60);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 5, canvas.y + canvas.height - 60, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole("heading", { name: "Selection" })).toBeVisible();

  await page.keyboard.press("ControlOrMeta+d");
  await expect(page.locator('[data-part="R4"]')).toBeVisible();
  await page.keyboard.press("Delete");
  await expect(page.locator('[data-part="R4"]')).toHaveCount(0);
  await expect(page.locator('[data-part="R1"]')).toBeVisible();
});

test("a picked part is placed by every click until Escape or another pick", async ({ page }) => {
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  const y = canvas.y + canvas.height - 60;
  const click = (x: number) => page.mouse.click(canvas.x + x, y);
  const parts = page.locator("[data-part]");
  const before = await parts.count();
  await page.getByRole("button", { name: "Capacitor" }).click();
  await click(100);
  await click(220);
  await expect(page.locator('[data-part="C2"]')).toBeVisible();
  // A second click on the same spot does not stack another one there.
  await click(220);
  // Another pick takes over.
  await page.getByRole("button", { name: "Diode" }).click();
  await click(340);
  await expect(page.locator('[data-part="D1"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await click(460);
  await expect(parts).toHaveCount(before + 3);
});

test("draws a wire with the wire tool", async ({ page }) => {
  const before = await page.locator("[data-wire]").count();
  await page.getByRole("button", { name: "Capacitor" }).click();
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.click(canvas.x + 200, canvas.y + canvas.height - 100);
  await page.keyboard.press("w");
  const c = await centreOf(page, "C1");
  // Start a little off the left pin: the magnet snaps onto it.
  const k = (await page.locator('[data-part="C1"]').boundingBox())!.width / 80; // pins sit 40 units either side
  await page.mouse.click(c.x - 40 * k - 4, c.y + 3);
  await page.mouse.click(c.x - 40 * k, c.y - 80 * k);
  await page.keyboard.press("Escape");
  expect(await page.locator("[data-wire]").count()).toBe(before + 1);
});

test("imports SPICE models and offers them for matching parts", async ({ page }) => {
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Import SPICE" }).click();
  await page
    .getByLabel("SPICE text")
    .fill(".model MYQ NPN(IS=2f BF=200 mfg=x)\n.subckt half a b\nR1 a b 1k\n.ends\n");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("spice-summary")).toContainText("1 model, 1 subcircuit: myq, half");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("model 'myq': ignored MFG")).toBeVisible();

  await page.getByRole("button", { name: "NPN transistor" }).click();
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.click(canvas.x + 160, canvas.y + canvas.height - 140);
  await page.keyboard.press("Escape");
  await page.locator('[data-part="Q1"]').click();
  await page.getByRole("combobox", { name: "Model", exact: true }).selectOption("myq");
  await expect(page.locator('[data-part="Q1"]')).toContainText("myq");
});

test("hovering a part draws it in the selection red, leaving it unselected", async ({ page }) => {
  const c = await centreOf(page, "R1");
  await page.mouse.move(c.x, c.y);
  const r1 = page.locator('[data-part="R1"]');
  await expect(r1).toHaveClass(/\bmarked\b/);
  const [colour, selected] = await r1.evaluate((g) => {
    const probe = document.createElement("div");
    probe.style.color = "var(--selected)";
    document.body.append(probe);
    const red = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(g).color, red];
  });
  expect(colour).toBe(selected);
  // Moving off the part clears it.
  const canvas = (await page.getByTestId("canvas").boundingBox())!;
  await page.mouse.move(canvas.x + 5, canvas.y + 60);
  await expect(r1).not.toHaveClass(/\bmarked\b/);
});
