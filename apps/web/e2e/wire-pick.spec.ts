import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

/**
 * Wires are hovered and selected along their length, also where they run inside a part's
 * padded hit area (the divider's w3 and w4 stubs lie inside the net label NL1's), at low,
 * normal and high zoom. A part still wins on its drawn body.
 */

/** Wire id and the point on it to try (world units): the midpoint, w6's off GND1's pin. */
const POINTS: [string, number, number][] = [
  ["w1", 120, 140],
  ["w2", 160, 120],
  ["w3", 300, 120],
  ["w4", 320, 140],
  ["w5", 120, 260],
  ["w6", 160, 280],
  ["w7", 320, 260],
];

/** Screen position of world point `x`,`y`, or null when it is off the canvas or covered. */
async function screenOf(page: Page, x: number, y: number) {
  return page.evaluate(
    ([x, y]) => {
      const line = document.querySelector("[data-wire]") as SVGGraphicsElement;
      const p = new DOMPoint(x, y).matrixTransform(line.getScreenCTM()!);
      const top = document.elementFromPoint(p.x, p.y);
      return top?.closest('[data-testid="canvas"]') ? { x: p.x, y: p.y } : null;
    },
    [x, y],
  );
}

async function zoomTo(page: Page, percent: number) {
  const shown = page.getByText(/^\d+%$/);
  for (let i = 0; i < 20; i++) {
    const k = Number((await shown.textContent())!.replace("%", ""));
    if (k > percent * 1.12) await page.getByRole("button", { name: "Zoom out" }).click();
    else if (k < percent / 1.12) await page.getByRole("button", { name: "Zoom in" }).click();
    else return;
  }
}

const marked = /\bmarked\b/;

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
});

for (const percent of [40, 100, 200]) {
  test(`wires are hovered and selected along their length at ${percent}%`, async ({ page }) => {
    await zoomTo(page, percent);
    const tried: string[] = [];
    for (const [id, x, y] of POINTS) {
      const at = await screenOf(page, x, y);
      if (!at) continue;
      tried.push(id);
      const wire = page.locator(`[data-wire="${id}"]`);
      await page.mouse.move(at.x, at.y);
      await expect(wire, `${id} hovered`).toHaveClass(marked);
      await page.mouse.click(at.x, at.y);
      // Selected: still red once the pointer leaves it.
      await page.mouse.move(5, 5);
      await expect(wire, `${id} selected`).toHaveClass(marked);
    }
    expect(tried).toEqual(expect.arrayContaining(["w3", "w4"]));
  });
}

test("a part's drawn body still selects the part, not the wire beside it", async ({ page }) => {
  // NL1's flag runs from its pin (320,120) to 340, its name beyond; R1's zigzag is centred at 240,120.
  for (const [id, x, y] of [
    ["NL1", 330, 120],
    ["R1", 240, 120],
  ] as const) {
    const at = (await screenOf(page, x, y))!;
    await page.mouse.click(at.x, at.y);
    await page.mouse.move(5, 5);
    await expect(page.locator(`[data-part="${id}"]`)).toHaveClass(marked);
    await expect(page.locator("[data-wire].marked")).toHaveCount(0);
  }
});

/**
 * Every wire of an example at the opening (fitted) zoom, clicked at a point along it that no
 * part's drawn body covers (there the part wins, by design): the click selects the wire.
 */
for (const [search, title] of [
  ["avr blink", /^Arduino Uno blinks an LED,/],
  ["divider", /^Voltage divider,/],
] as const) {
  test(`every wire of "${search}" is picked along its length`, async ({ page }) => {
    await page.getByRole("button", { name: "File menu" }).click();
    await page.getByRole("menuitem", { name: "Examples" }).click();
    const dialog = page.getByRole("dialog", { name: "Examples" });
    await dialog.getByRole("searchbox", { name: "Search examples" }).fill(search);
    await dialog.getByRole("button", { name: title }).click();
    await expect(dialog).toBeHidden();
    // Per wire: a free screen point on it, or null when parts' bodies cover all of it.
    const points = await page.locator("[data-wire]").evaluateAll((ls) =>
      ls.map((l) => {
        const line = l as SVGLineElement;
        const n = (a: string) => Number(l.getAttribute(a));
        for (const t of [0.5, 0.3, 0.7, 0.15, 0.85]) {
          const w = new DOMPoint(n("x1") + t * (n("x2") - n("x1")), n("y1") + t * (n("y2") - n("y1")));
          const p = w.matrixTransform(line.getScreenCTM()!);
          const under = document.elementsFromPoint(p.x, p.y);
          if (!under[0]?.closest('[data-testid="canvas"]')) continue;
          const body = under.some(
            (e) => e.tagName !== "g" && e.closest("[data-part]") && !e.hasAttribute("data-hit-pad"),
          );
          if (!body) return { id: l.getAttribute("data-wire")!, x: p.x, y: p.y };
        }
        return { id: l.getAttribute("data-wire")!, x: null, y: null };
      }),
    );
    const missed: string[] = [];
    for (const { id, x, y } of points) {
      if (x === null || y === null) continue;
      await page.mouse.click(x, y);
      await page.mouse.move(5, 5);
      const cls = await page.locator(`[data-wire="${id}"]`).getAttribute("class");
      if (!cls?.includes("marked")) missed.push(id);
    }
    expect(points.filter((q) => q.x !== null).length).toBeGreaterThan(points.length / 2);
    expect(missed).toEqual([]);
  });
}
