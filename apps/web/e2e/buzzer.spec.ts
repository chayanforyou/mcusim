import { expect, test, type Page } from "@playwright/test";

declare global {
  interface Window {
    /** Oscillators sounding now. */
    tones: Set<OscillatorNode>;
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.tones = new Set();
    const { start, stop } = OscillatorNode.prototype;
    OscillatorNode.prototype.start = function (...a) {
      window.tones.add(this);
      return start.apply(this, a);
    };
    OscillatorNode.prototype.stop = function (...a) {
      window.tones.delete(this);
      return stop.apply(this, a);
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
});

const pitchesOn = (page: Page) => () => page.evaluate(() => [...window.tones].map((o) => o.frequency.value));

test("a buzzer is heard while the circuit runs, and not when paused or stopped", async ({ page }) => {
  const pitches = pitchesOn(page);
  await page.getByRole("button", { name: /^555 tone on a buzzer/ }).click();
  expect(await pitches()).toEqual([]);

  // 1.44 / ((1 kΩ + 2 · 6.8 kΩ) · 100 nF) = 986 Hz.
  const heard = async () => {
    await expect.poll(async () => (await pitches()).length).toBe(1);
    await expect.poll(async () => Math.abs((await pitches())[0] / 986 - 1)).toBeLessThan(0.05);
  };
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await heard();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(pitches).toEqual([]);
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await heard();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect.poll(pitches).toEqual([]);
});

test("an active buzzer whistles at its own pitch once it gets its supply", async ({ page }) => {
  const pitches = pitchesOn(page);
  await page.getByRole("button", { name: /^Door alarm/ }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  expect(await pitches()).toEqual([]);
  // S1 is the reed switch: the door opens.
  await page.locator('[data-part="S1"]').click();
  await expect.poll(pitches).toEqual([2300]);
});
