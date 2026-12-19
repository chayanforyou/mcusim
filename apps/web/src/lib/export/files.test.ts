import { describe, expect, it } from "vitest";
import { exportFileName } from "./files";

describe("exportFileName", () => {
  it.each([
    ["divider", "svg", "divider.svg"],
    ["divider.json", "png", "divider.png"],
    ["a/b: c?", "pdf", "a-b- c-.pdf"],
    ["  ", "svg", "schematic.svg"],
    ["..hidden", "png", "hidden.png"],
  ] as const)("%j as %s is %s", (name, format, out) => {
    expect(exportFileName(name, format)).toBe(out);
  });
});
