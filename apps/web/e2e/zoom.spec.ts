import { expect, test, type Page } from "@playwright/test";

/** Ctrl + wheel over `testId` (trackpad pinches arrive the same way); the page must not zoom. */
async function ctrlWheel(page: Page, testId: string, dy: number) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, dy);
  await page.keyboard.up("Control");
}

/** A two-finger spread over `testId`, as touch pointer events. */
async function pinchOut(page: Page, testId: string) {
  await page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    const y = r.top + r.height / 2;
    const cx = r.left + r.width / 2;
    const ev = (type: string, id: number, x: number) =>
      el.dispatchEvent(
        new PointerEvent(type, {
          pointerId: id,
          pointerType: "touch",
          clientX: x,
          clientY: y,
          bubbles: true,
        }),
      );
    ev("pointerdown", 1, cx - 20);
    ev("pointerdown", 2, cx + 20);
    ev("pointermove", 1, cx - 40);
    ev("pointermove", 2, cx + 40);
    ev("pointerup", 1, cx - 40);
    ev("pointerup", 2, cx + 40);
  });
}

test("the scope zooms in time with Ctrl + wheel and a pinch", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Scope" }).click();
  const div = page.getByRole("combobox", { name: "Time per division" });
  await expect(div).toHaveValue("auto");
  await ctrlWheel(page, "scope", -120);
  const zoomed = await div.inputValue();
  expect(zoomed).not.toBe("auto");
  expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
  await pinchOut(page, "scope");
  expect(Number(await div.inputValue())).toBeLessThan(Number(zoomed));
});

test("the logic analyzer zooms in time with Ctrl + wheel and a pinch", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Logic" }).click();
  const div = page.getByRole("combobox", { name: "Logic time per division" });
  await expect(div).toHaveValue("auto");
  await ctrlWheel(page, "logic", 120);
  const out = await div.inputValue();
  expect(out).not.toBe("auto");
  await pinchOut(page, "logic");
  expect(Number(await div.inputValue())).toBeLessThan(Number(out));
});
