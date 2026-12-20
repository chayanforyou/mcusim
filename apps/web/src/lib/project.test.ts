import { describe, expect, it } from "vitest";
import { engineSummary, initials, ISSUES_URL, NEW_ISSUE_URL, REPO_URL } from "./project";

describe("project links", () => {
  it("all point at the one repository", () => {
    expect(REPO_URL).toBe("https://github.com/chayanforyou/mcusim");
    expect(ISSUES_URL).toBe(`${REPO_URL}/issues`);
    expect(NEW_ISSUE_URL).toBe(`${REPO_URL}/issues/new`);
  });
});

describe("engineSummary", () => {
  it("gives the version, loading, or the failure", () => {
    expect(engineSummary({ state: "ready", version: "0.2.0" })).toBe("0.2.0");
    expect(engineSummary({ state: "loading" })).toBe("loading");
    expect(engineSummary({ state: "failed", message: "no wasm" })).toBe("failed: no wasm");
  });
});

describe("initials", () => {
  it("takes the first and last words' first letters", () => {
    expect(initials("Chayan Mistry")).toBe("CM");
    expect(initials("  ada  ")).toBe("A");
    expect(initials("Ada King Lovelace")).toBe("AL");
    expect(initials("")).toBe("");
  });
});
