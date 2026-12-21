import { describe, expect, it } from "vitest";
import { bareName, renamed, saveName } from "./fileName";

describe("file name in the toolbar", () => {
  it("hides the extension", () => {
    expect(bareName("untitled.mcusim")).toBe("untitled");
    expect(bareName("zener-regulator.mcusim.json")).toBe("zener-regulator");
    expect(bareName("lab.json")).toBe("lab");
    expect(bareName("shared-divider")).toBe("shared-divider");
    expect(bareName("v1.2 board.mcusim")).toBe("v1.2 board");
  });

  it("keeps a name that is only an extension", () => {
    expect(bareName(".mcusim")).toBe(".mcusim");
  });

  it("saves every document as .mcusim", () => {
    expect(saveName("untitled.mcusim")).toBe("untitled.mcusim");
    expect(saveName("divider.mcusim.json")).toBe("divider.mcusim");
    expect(saveName("lab.json")).toBe("lab.mcusim");
    expect(saveName("v1.2 board")).toBe("v1.2 board.mcusim");
  });

  it("keeps the document's extension when renamed", () => {
    expect(renamed("divider", "untitled.mcusim")).toBe("divider.mcusim");
    expect(renamed(" divider ", "untitled.mcusim.json")).toBe("divider.mcusim.json");
    expect(renamed("divider.mcusim", "untitled.mcusim")).toBe("divider.mcusim");
    expect(renamed("divider", "shared")).toBe("divider");
  });
});
