import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BRAND, logoSvg } from "./brand";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

describe("brand colour", () => {
  it("is a plain hex colour, so CSS and the favicon both accept it", () => {
    expect(BRAND).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("is the only brand value: the accent tokens derive from --brand", () => {
    expect(css).not.toContain(BRAND);
    expect(css).toMatch(/--accent: var\(--brand\)/);
    expect(css).toMatch(/--accent-ink: color-mix\([^)]*var\(--brand\)/);
  });

  it("colours the favicon", () => {
    const svg = logoSvg(BRAND);
    expect(svg).toContain(`fill="${BRAND}"`);
    expect(svg).toContain(`stroke="${BRAND}"`);
    expect(svg.startsWith("<svg")).toBe(true);
  });
});
