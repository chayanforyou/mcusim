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
  // Step moves a paused run on a little, and it stays paused. One step is 0.8 ms here, less than
  // the clock shows past 100 ms, so take two.
  await page.getByRole("button", { name: "Step" }).click();
  await page.getByRole("button", { name: "Step" }).click();
  await expect.poll(() => simTime(page)).not.toBe(held);
  await page.waitForTimeout(300); // the second step may still land
  const stepped = await simTime(page);
  await page.waitForTimeout(500);
  expect(await simTime(page)).toBe(stepped);
  // The dots of a paused run stand still.
  const dots = () =>
    page
      .locator('[data-testid="current-flow"] line')
      .evaluateAll((ls) => ls.map((l) => l.getAttribute("style")));
  const still = await dots();
  expect(still.length).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  expect(await dots()).toEqual(still);
  await page.getByRole("button", { name: "Resume" }).click();
  await expect.poll(() => simTime(page)).not.toBe(stepped);
  await expect.poll(dots).not.toEqual(still);
  // Step pauses a running circuit.
  await page.getByRole("button", { name: "Step" }).click();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
});

test("pausing at the highest speed stops the run at once", async ({ page }) => {
  await page.getByRole("button", { name: "Run" }).click();
  await page.getByRole("button", { name: "Simulation speed" }).click();
  await page.getByRole("menuitemradio", { name: "Max", exact: true }).click();
  const before = await simSeconds(page);
  await expect.poll(() => simSeconds(page)).toBeGreaterThan(before + 1);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.waitForTimeout(300); // a chunk already in flight may still land
  const held = await simTime(page);
  await page.waitForTimeout(400);
  expect(await simTime(page)).toBe(held);
});

test("Step on a stopped circuit starts it, takes one tick and waits", async ({ page }) => {
  await page.getByRole("button", { name: "Step" }).click();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect.poll(() => simSeconds(page)).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  const held = await simTime(page);
  await page.waitForTimeout(500);
  expect(await simTime(page)).toBe(held);
  // A later Run is an ordinary one.
  await page.getByRole("button", { name: "Stop" }).click();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect.poll(() => simTime(page)).not.toBe(held);
});

/** Simulated time shown in the toolbar, in seconds. */
async function simSeconds(page: Page) {
  const m = /^([\d.]+) (µs|ms|s)/.exec((await simTime(page)) ?? "");
  return m ? parseFloat(m[1]) * { µs: 1e-6, ms: 1e-3, s: 1 }[m[2] as "µs" | "ms" | "s"] : NaN;
}

test("restarts from zero when a simulation setting changes during a run", async ({ page }) => {
  await page.getByRole("button", { name: "Run" }).click();
  await expect.poll(() => simSeconds(page)).toBeGreaterThan(0.1);
  const field = page.getByLabel("Max step");
  await field.fill("20u");
  const before = await simSeconds(page);
  await field.press("Enter");
  // The restarted run counts up from zero again (how far it got by the first
  // look depends on how busy the machine is).
  await expect.poll(() => simSeconds(page)).toBeLessThan(before);
});

test("the scope and the logic analyzer each have their own probe tool", async ({ page }) => {
  const [scopeTab, logicTab] = ["Scope", "Logic"].map((name) => page.getByRole("tab", { name }));
  // Each tool brings its instrument forward and feeds it, whatever tab was showing.
  await page.getByRole("button", { name: "Logic probe" }).click();
  await expect(logicTab).toHaveAttribute("aria-selected", "true");
  await scopeTab.click();
  await clickWire(page, "w3");
  await expect(logicTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-probe-marker="logic"]')).toHaveCount(1);
  await expect(page.locator('[data-probe-marker="scope"]')).toHaveCount(0);
  // A part's current is for the scope only.
  await page.locator('[data-part="R1"]').click();
  await expect(page.locator("[data-probe-marker]")).toHaveCount(1);

  await page.getByRole("button", { name: "Scope probe" }).click();
  await expect(scopeTab).toHaveAttribute("aria-selected", "true");
  await clickWire(page, "w2");
  await expect(page.locator('[data-probe-marker="scope"]')).toHaveCount(1);
  await page.keyboard.press("Shift+P");
  await expect(logicTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-probe-marker="logic"]')).toHaveCount(1);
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

/** A motor is several engine elements: its current probe used to stay empty. */
test("the scope shows a motor's current", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
  await page.getByRole("button", { name: /^H-bridge with switches/ }).click();
  await page.locator('[data-part="S2"]').click();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByRole("row", { name: /I\(M1\)/ })).toContainText(/\d+(\.\d+)? m?A/);
});

test("probes stay on their wire through edits and a reload", async ({ page }) => {
  await page.keyboard.press("p");
  await clickWire(page, "w2");
  await page.locator('[data-part="R1"]').click();
  await page.keyboard.press("Shift+P");
  await clickWire(page, "w3");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-probe-marker]")).toHaveCount(3);

  // R1 goes with its current trace; the voltage probe stays on the source's wire.
  await page.locator('[data-part="R1"]').click();
  await page.keyboard.press("Delete");
  await expect(page.locator("[data-probe-marker]")).toHaveCount(2);
  await expect(page.locator('[data-probe-marker="scope"]')).toHaveCount(1);

  await page.waitForTimeout(800); // the autosave
  await page.reload();
  await expect(page.locator('[data-probe-marker="scope"]')).toHaveCount(1);
  await expect(page.locator('[data-probe-marker="logic"]')).toHaveCount(1);
});

test("a changed setting leaves a paused run paused, and stopping takes the current dots away", async ({
  page,
}) => {
  const dots = page.locator('[data-testid="current-flow"] line');
  await page.getByRole("button", { name: "Run" }).click();
  await expect(dots.first()).toBeAttached();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Run" })).toBeVisible();
  await expect(dots).toHaveCount(0);

  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("sim-time")).toHaveText(/^[\d.]+ \S*s$/);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByLabel("Max step").fill("20u");
  await page.getByLabel("Max step").press("Enter");
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  const held = await simTime(page);
  await page.waitForTimeout(500);
  expect(await simTime(page)).toBe(held);
});

/** An upright potentiometer used to be dragged left and right only. */
test("a potentiometer is dragged the way its arrow moves", async ({ page }) => {
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /DC motor and servo/ })
    .click();
  const pot = page.locator('[data-part="RV1"]');
  await expect(pot).toContainText("50%");
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("sim-time")).toHaveText(/^[\d.]+ \S*s$/);
  const b = (await pot.locator("path").first().boundingBox())!;
  const drag = async (dx: number, dy: number) => {
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
  };
  await drag(60, 0);
  await expect(pot).toContainText("50%");
  await drag(0, -200);
  await expect(pot).toContainText(/\b0%/);
  await drag(0, 200);
  await expect(pot).toContainText("100%");
});
