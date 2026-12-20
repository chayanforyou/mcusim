import { describe, expect, it } from "vitest";
import { openingTab } from "./dockTab";

describe("openingTab", () => {
  it("shows the logic analyzer, then the scope, else leaves the tab", () => {
    expect(openingTab(true, true)).toBe("logic");
    expect(openingTab(false, true)).toBe("logic");
    expect(openingTab(true, false)).toBe("scope");
    expect(openingTab(false, false)).toBeNull();
  });
});
