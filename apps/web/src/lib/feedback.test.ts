import { describe, expect, it } from "vitest";
import { CUT_NOTE, type FeedbackInput, issueBody, issueTitle, issueUrl, MAX_URL } from "./feedback";
import { NEW_ISSUE_URL } from "./project";

const input: FeedbackInput = {
  kind: "bug",
  title: "",
  message: "  Scope froze \nafter a minute",
  app: "0.1.0",
  engine: "0.2.0",
  userAgent: "UA/1",
};
const query = (url: string) => new URL(url).searchParams;

describe("issueTitle", () => {
  it("prefixes the kind and falls back to the message's first line", () => {
    expect(issueTitle(input)).toBe("[Bug] Scope froze");
    expect(issueTitle({ ...input, kind: "idea", title: " Zoom presets " })).toBe("[Idea] Zoom presets");
    expect(issueTitle({ ...input, kind: "other", message: "\n\n  second  " })).toBe("[Other] second");
  });
  it("shortens a long title without splitting a character", () => {
    const t = issueTitle({ ...input, title: "😀".repeat(200) });
    expect(t.startsWith("[Bug] 😀")).toBe(true);
    expect(Array.from(t.slice("[Bug] ".length))).toHaveLength(120);
    expect(t.endsWith("…")).toBe(true);
  });
});

describe("issueBody", () => {
  it("puts the message first, then the versions and the browser", () => {
    expect(issueBody(input)).toBe(
      "Scope froze \nafter a minute\n\n---\nApp: mcusim web 0.1.0\nEngine: 0.2.0\nBrowser: UA/1",
    );
  });
});

describe("issueUrl", () => {
  it("opens GitHub's new-issue page with title, body and label", () => {
    const url = issueUrl(input);
    expect(url.startsWith(`${NEW_ISSUE_URL}?`)).toBe(true);
    const q = query(url);
    expect(q.get("title")).toBe("[Bug] Scope froze");
    expect(q.get("body")).toBe(issueBody(input));
    expect(q.get("labels")).toBe("bug");
  });
  it("maps each kind to its label, none for Other", () => {
    expect(query(issueUrl({ ...input, kind: "idea" })).get("labels")).toBe("enhancement");
    expect(query(issueUrl({ ...input, kind: "question" })).get("labels")).toBe("question");
    expect(query(issueUrl({ ...input, kind: "other" })).has("labels")).toBe(false);
  });
  it("cuts a long multi-byte message at a character boundary to stay under the limit", () => {
    // Each emoji is two UTF-16 units and 12 characters once percent-encoded; Bengali letters 9.
    for (const unit of ["😀", "অ", "a&b "]) {
      const message = unit.repeat(5000);
      const url = issueUrl({ ...input, message });
      expect(url.length).toBeLessThanOrEqual(MAX_URL);
      const body = query(url).get("body")!;
      expect(body).toContain(CUT_NOTE);
      const kept = body.split(`\n\n${CUT_NOTE}`)[0];
      expect(kept.length).toBeGreaterThan(0);
      expect(message.startsWith(kept)).toBe(true);
      // Whole characters only: no lone half of a surrogate pair.
      expect(Array.from(kept).every((c) => c.length === 1 || c.codePointAt(0)! > 0xffff)).toBe(true);
      expect(kept).not.toMatch(/[\uD800-\uDBFF]$/);
      // As long as it can be: within one encoded character of the limit.
      expect(MAX_URL - url.length).toBeLessThan(13);
    }
  });
  it("leaves a message that fits untouched", () => {
    expect(query(issueUrl(input)).get("body")).not.toContain(CUT_NOTE);
  });
});
