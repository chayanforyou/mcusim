import { describe, expect, it } from "vitest";
import { openingTab } from "./dockTab";

describe("openingTab", () => {
  it("shows the logic analyzer, then the scope, else leaves the tab", () => {
    expect(openingTab(true, true, true)).toBe("logic");
    expect(openingTab(false, true, false)).toBe("logic");
    expect(openingTab(true, false, true)).toBe("scope");
    expect(openingTab(false, false, true)).toBe("serial");
    expect(openingTab(false, false, false)).toBeNull();
  });
});
