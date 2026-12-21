import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { openDivider } from "./helpers";

/** Pick `format` from the export menu and return the downloaded file's name and bytes. */
async function exportAs(page: Page, format: "SVG" | "PNG" | "PDF") {
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Export" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: new RegExp(`^${format}`) }).click(),
  ]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

/** What a standalone SVG holds, read by the browser's own XML parser. */
function inspectSvg(page: Page, text: string) {
  return page.evaluate((t) => {
    const doc = new DOMParser().parseFromString(t, "image/svg+xml");
    const root = doc.documentElement;
    return {
      ok: !doc.querySelector("parsererror") && root.localName === "svg",
      viewBox: root.getAttribute("viewBox"),
      parts: [...doc.querySelectorAll("[data-part]")].map((e) => e.getAttribute("data-part")),
      background: root.querySelector(":scope > rect")?.getAttribute("style"),
    };
  }, text);
}

/** The page's accent colour as computed styles (and so the export) spell it. */
function accentColor(page: Page) {
  return page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = "var(--accent)";
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await openDivider(page);
});

test("exports the schematic as a standalone SVG without selection or page styles", async ({ page }) => {
  await page.locator('[data-part="R2"]').click(); // selected parts must not export in the accent colour
  const { name, bytes } = await exportAs(page, "SVG");
  expect(name).toBe("divider.mcusim.svg");
  const text = bytes.toString("utf8");
  const svg = await inspectSvg(page, text);
  expect(svg.ok).toBe(true);
  expect(svg.parts).toEqual(expect.arrayContaining(["V1", "R1", "R2", "GND1", "NL1"]));
  expect(svg.viewBox).toMatch(/^-?\d+ -?\d+ \d+ \d+$/);
  expect(svg.background).toContain("fill:rgb(248, 250, 252)"); // light theme surface
  expect(text).not.toContain("var(--");
  expect(text).not.toContain("class=");
  expect(text).not.toContain(await accentColor(page)); // the brand, whatever it is set to
});

test("uses the dark theme's background in dark mode", async ({ page }) => {
  await page.getByRole("button", { name: "Dark theme" }).click();
  const svg = await inspectSvg(page, (await exportAs(page, "SVG")).bytes.toString("utf8"));
  expect(svg.background).toContain("fill:rgb(16, 20, 24)");
});

test("leaves live overlays out while running", async ({ page }) => {
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.getByRole("button", { name: "Run" }).click();
  await expect(page.getByTestId("current-flow")).toBeAttached();
  const text = (await exportAs(page, "SVG")).bytes.toString("utf8");
  expect((await inspectSvg(page, text)).ok).toBe(true);
  expect(text).not.toContain("current-flow");
  expect(text).not.toContain('data-export="skip"');
});

test("exports PNG and PDF files", async ({ page }) => {
  const png = await exportAs(page, "PNG");
  expect(png.name).toBe("divider.mcusim.png");
  expect([...png.bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(png.bytes.readUInt32BE(16)).toBeGreaterThan(100); // IHDR width in pixels

  const pdf = await exportAs(page, "PDF");
  expect(pdf.name).toBe("divider.mcusim.pdf");
  const text = pdf.bytes.toString("latin1");
  expect(text.startsWith("%PDF-1.4\n")).toBe(true);
  expect(text.endsWith("%%EOF\n")).toBe(true);
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  expect(text.slice(startxref, startxref + 5)).toBe("xref\n");
});

test("disables export for an empty schematic", async ({ page }) => {
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "New" }).click();
  await page.getByRole("button", { name: "File menu" }).click();
  await expect(page.getByRole("menuitem", { name: "Export" })).toBeDisabled();
});

test("saves as .mcusim, and that file opens again", async ({ page }, info) => {
  await page.goto("/");
  await openDivider(page);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.keyboard.press("ControlOrMeta+s"),
  ]);
  // The fixture's own name; no `.json` after it.
  expect(download.suggestedFilename()).toMatch(/^[^.]+\.mcusim$/);
  const file = info.outputPath(download.suggestedFilename());
  await download.saveAs(file);

  await page.reload();
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await expect(page.locator('[data-part="R2"]')).toHaveCount(0);
  const input = page.locator('input[type="file"]').first();
  await expect(input).toHaveAttribute("accept", /^\.mcusim,\.json/);
  await input.setInputFiles(file);
  await expect(page.locator('[data-part="R2"]')).toBeVisible();
});
