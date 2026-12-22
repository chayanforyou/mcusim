import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

type Pt = [number, number];
interface Doc {
  parts: { id: string; kind: string; at: Pt; text?: string }[];
  wires: { id: string; a: Pt; b: Pt }[];
}

const serialTab = (page: Page) => page.getByRole("tab", { name: "Serial" });

/** One Uno running the serial echo program, wired to a virtual terminal: no label, no probe. */
function wired() {
  const file = path.join(process.cwd(), "e2e/fixtures/two-serial.mcusim.json");
  const doc = JSON.parse(readFileSync(file, "utf8")) as Doc;
  const end = (name: string) => doc.parts.find((p) => p.text === name)!.at;
  const [tx, rx] = [end("TX"), end("RX")];
  const at: Pt = [rx[0] + 100, rx[1] - 40];
  const [pinTx, pinRx]: Pt[] = [at, [at[0], at[1] + 40]];
  const corner: Pt = [tx[0], pinTx[1]];
  return {
    ...doc,
    parts: [
      doc.parts.find((p) => p.id === "U1")!,
      { id: "VT1", kind: "virtualTerminal", at, rot: 0, params: { baud: 9600 } },
    ],
    wires: [
      ...doc.wires.slice(0, 2),
      { id: "T1", a: tx, b: corner },
      { id: "T2", a: corner, b: pinTx },
      { id: "T3", a: rx, b: pinRx },
    ],
  };
}

test("the Serial tab comes with a virtual terminal and goes with it", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  for (const name of ["Scope", "Logic", "Warnings"])
    await expect(page.getByRole("tab", { name })).toBeVisible();
  await expect(serialTab(page)).toHaveCount(0);

  await page.getByPlaceholder(/^Search \d+ parts/).fill("virtual terminal");
  await page.getByRole("button", { name: /Virtual terminal/ }).click();
  await page.mouse.click(640, 340);
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-part="VT1"]').first()).toBeVisible();
  await expect(serialTab(page)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("textbox", { name: "Serial input" })).toBeDisabled();

  await page.locator('[data-part="VT1"]').first().click();
  await page.keyboard.press("Delete");
  await expect(serialTab(page)).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Warnings" })).toHaveAttribute("aria-selected", "true");
});

test("a virtual terminal wired to a chip's TX and RX talks to it", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  const file = {
    name: "vt.mcusim",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(wired())),
  };
  await page.locator('input[type="file"]').first().setInputFiles(file);
  await expect(serialTab(page)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-serial-pin]")).toHaveText(["TX · U1 D1 (PD1)", "RX · U1 D0 (PD0)"]);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const out = page.getByTestId("serial-output");
  await expect(out).toHaveText("Echo ready\n", { timeout: 20_000 });
  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("hello");
  await input.press("Enter");
  await expect(out).toHaveText("Echo ready\nhello\n", { timeout: 20_000 });

  // The tab's baud rate is the part's own.
  await page.getByLabel("Baud rate").selectOption("115200");
  await expect(page.locator('[data-part="VT1"]').first()).toContainText("115200 baud");
});

test("two terminals joined by net labels are two ports of the Serial tab", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Run" })).toBeEnabled({ timeout: 20_000 });
  const file = path.join(process.cwd(), "e2e/fixtures/two-serial.mcusim.json");
  await page.locator('input[type="file"]').first().setInputFiles(file);
  const ports = page.getByRole("group", { name: "Serial port" }).getByRole("button");
  await expect(ports).toHaveText(["VT1", "VT2"]);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const out = page.getByTestId("serial-output");
  const input = page.getByRole("textbox", { name: "Serial input" });
  await expect(out).toHaveText("Echo ready\n", { timeout: 20_000 });
  await input.fill("zero");
  await input.press("Enter");
  await expect(out).toHaveText("Echo ready\nzero\n", { timeout: 20_000 });

  // The other one heard its own chip meanwhile, and not this one.
  await ports.nth(1).click();
  await expect(ports.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-serial-pin]")).toHaveText(["TX · U2 D1 (PD1)", "RX · U2 D0 (PD0)"]);
  await expect(out).toHaveText("Echo ready\n");
  await input.fill("one");
  await input.press("Enter");
  await expect(out).toHaveText("Echo ready\none\n", { timeout: 20_000 });
  await ports.nth(0).click();
  await expect(out).toHaveText("Echo ready\nzero\n");

  // Each has its own baud rate.
  await page.getByLabel("Baud rate").selectOption("115200");
  await ports.nth(1).click();
  await expect(page.getByLabel("Baud rate")).toHaveValue("9600");
});

test("the I2C memory example takes a line typed with Enter", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Examples" }).click();
  await page.getByRole("button", { name: /^Arduino Uno keeps text in I2C memory/ }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("tab", { name: "Serial" }).click();
  await expect(page.getByText("Memory:").first()).toBeVisible();
  const input = page.getByRole("textbox", { name: "Serial input" });
  await input.fill("hello");
  await input.press("Enter");
  await expect(page.getByText("Memory: hello")).toBeVisible();
});
