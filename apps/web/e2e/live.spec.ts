import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/** RC low-pass (1 kΩ, 3.3 µF) driven by 5 V 50 Hz: |H| = 0.694, so V(out) peaks at 3.47 V. */
const RC = path.join(process.cwd(), "e2e/fixtures/rc-lowpass.mcusim.json");

const simTime = (page: Page) => page.getByTestId("sim-time").textContent();
/** Click the middle of a wire (a straight SVG line has a zero-width or zero-height box). */
async function clickWire(page: Page, id: string) {
  const b = (await page.locator(`[data-wire="${id}"]`).boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
}

const row = (page: Page, name: string) => page.getByRole("row").filter({ hasText: name });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.locator('input[type="file"]').setInputFiles(RC);
  await expect(page.locator('[data-part="C1"]')).toBeVisible();
});

test("runs in real time with probes, scope measurements, pause and current flow", async ({ page }) => {
  // Probe the source net, the output net and R1's current.
  await page.keyboard.press("p");
  await clickWire(page, "w2");
  await clickWire(page, "w3");
  await page.locator('[data-part="R1"]').click();
  await expect(page.getByRole("button", { name: "Remove I(R1)" })).toBeVisible();

  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("sim-time")).toHaveText(/^[\d.]+ \S*s$/);
  const t0 = await simTime(page);
  await expect.poll(() => simTime(page)).not.toBe(t0);

  // Measurements over the visible window (2 periods once the window has filled).
  await expect(row(page, "V(N1)")).toContainText("50 Hz", { timeout: 10_000 });
  await expect(row(page, "V(N1)")).toContainText("5 V");
  await expect(row(page, "V(out)")).toContainText("3.47 V", { timeout: 10_000 });
  await expect(row(page, "I(R1)")).toContainText("3.6 mA");

  // Current dots run along the wires.
  await expect(page.locator('[data-testid="current-flow"] line').first()).toBeAttached();

  // Pause freezes simulated time; resume continues it.
  await page.getByRole("button", { name: "Pause" }).click();
  await page.waitForTimeout(300); // a chunk already in flight may still land
  const held = await simTime(page);
  await page.waitForTimeout(500);
  expect(await simTime(page)).toBe(held);
  // Step moves a paused run on a little, and it stays paused.
  await page.getByRole("button", { name: "Step" }).click();
  await expect.poll(() => simTime(page)).not.toBe(held);
  const stepped = await simTime(page);
  await page.waitForTimeout(500);
  expect(await simTime(page)).toBe(stepped);
  await page.getByRole("button", { name: "Resume" }).click();
  await expect.poll(() => simTime(page)).not.toBe(stepped);
});

/** Simulated time shown in the toolbar, in seconds. */
async function simSeconds(page: Page) {
  const m = /^([\d.]+) (µs|ms|s)/.exec((await simTime(page)) ?? "");
  return m ? parseFloat(m[1]) * { µs: 1e-6, ms: 1e-3, s: 1 }[m[2] as "µs" | "ms" | "s"] : NaN;
}

test("restarts from zero when the circuit changes during a run", async ({ page }) => {
  await page.getByRole("button", { name: "Run" }).click();
  await expect.poll(() => simSeconds(page)).toBeGreaterThan(0.1);
  await page.locator('[data-part="R1"]').click();
  const field = page.getByLabel("Resistance");
  await field.fill("2k");
  const before = await simSeconds(page);
  await field.press("Enter");
  // The restarted run counts up from zero again (how far it got by the first
  // look depends on how busy the machine is).
  await expect.poll(() => simSeconds(page)).toBeLessThan(before);
});

test("pops the scope out into its own window and back", async ({ page }) => {
  await page.keyboard.press("p");
  await clickWire(page, "w3");
  await page.getByRole("button", { name: "Run" }).click();
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: "Open in a new window" }).click(),
  ]);
  await expect(popup.getByTestId("scope")).toBeVisible();
  await expect(popup.getByRole("row").filter({ hasText: "V(out)" })).toContainText("50 Hz", {
    timeout: 10_000,
  });
  await expect(page.getByText("The scope is open in its own window.")).toBeVisible();
  await popup.close();
  await expect(page.getByTestId("scope")).toBeVisible();
});
