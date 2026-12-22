import { expect, test, type Page } from "@playwright/test";

/** A 5 V source and two push buttons, S1 above S2. */
const CIRCUIT = {
  version: 1,
  geometry: 99,
  name: "buttons",
  parts: [
    { id: "V1", kind: "dcVoltage", at: [0, 60], rot: 0, params: { volts: 5 } },
    { id: "S1", kind: "pushButton", at: [160, 0], rot: 0, params: {} },
    { id: "S2", kind: "pushButton", at: [160, 120], rot: 0, params: {} },
    { id: "NL1", kind: "label", at: [0, 20], rot: 0, params: {}, text: "supply" },
    { id: "GND1", kind: "ground", at: [0, 100], rot: 0, params: {} },
  ],
  wires: [],
};

/** Opens and runs the circuit; returns what is drawn of a button and where it is. */
async function run(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  const file = {
    name: "b.mcusim",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(CIRCUIT)),
  };
  await page.locator('input[type="file"]').first().setInputFiles(file);
  await expect(page.locator('[data-part="S2"]').first()).toBeVisible();
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("sim-time")).toHaveText(/^[\d.]+ \S*s$/);
  const part = (id: string) => page.locator(`[data-part="${id}"]`).first();
  const middle = async (id: string) => {
    const b = (await part(id).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  /** The button's lines: they move when it is pressed. */
  const drawn = (id: string) =>
    part(id).evaluate((g) =>
      [...g.querySelectorAll("path, line")].map((e) => e.outerHTML.replace(/ class="[^"]*"/, "")).join(),
    );
  return { middle, drawn };
}

test("a button held when Escape is pressed comes up", async ({ page }) => {
  const { middle, drawn } = await run(page);
  const up = await drawn("S1");
  const { x, y } = await middle("S1");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect.poll(() => drawn("S1")).not.toBe(up);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(() => drawn("S1")).toBe(up);
});

test("a second finger does not leave the first one's button pressed", async ({ page }) => {
  const { middle, drawn } = await run(page);
  const up = await drawn("S1");
  const [first, second] = [await middle("S1"), await middle("S2")];
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchEnd", touchPoints: { x: number; y: number; id: number }[]) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ ...first, id: 1 }]);
  await expect.poll(() => drawn("S1")).not.toBe(up);
  await touch("touchStart", [
    { ...first, id: 1 },
    { ...second, id: 2 },
  ]);
  await touch("touchEnd", []);
  await expect.poll(() => drawn("S1")).toBe(up);
});
