import { describe, expect, it } from "vitest";
import { feedbackTarget, feedbackText, mailtoUrl } from "./feedback";

const input = { message: "  Scope froze \n", contact: "", app: "0.1.0", engine: "0.2.0", userAgent: "UA/1" };

describe("feedbackText", () => {
  it("puts the message first, then contact and versions", () => {
    expect(feedbackText(input)).toBe(
      "Scope froze\n\n---\nContact: (none)\nApp: mcusim web 0.1.0\nEngine: 0.2.0\nBrowser: UA/1",
    );
    expect(feedbackText({ ...input, contact: " me@example.com " })).toContain("Contact: me@example.com\n");
  });
});

describe("feedbackTarget", () => {
  it("is none when unset, blank or not a mailto/https URL", () => {
    for (const s of [undefined, "", "  ", "http://example.com/form", "javascript:alert(1)", "nope"])
      expect(feedbackTarget(s)).toEqual({ kind: "none" });
  });
  it("reads mailto and https settings", () => {
    expect(feedbackTarget(" mailto:a@b.org ")).toEqual({ kind: "mail", url: "mailto:a@b.org" });
    expect(feedbackTarget("https://example.com/f?x=1")).toEqual({
      kind: "form",
      url: "https://example.com/f?x=1",
    });
  });
});

describe("mailtoUrl", () => {
  it("encodes subject and body with CRLF line breaks", () => {
    expect(mailtoUrl("mailto:a@b.org", "Hi there", "a&b\nc")).toBe(
      "mailto:a@b.org?subject=Hi%20there&body=a%26b%0D%0Ac",
    );
  });
  it("extends a query the setting already has", () => {
    expect(mailtoUrl("mailto:a@b.org?cc=c@d.org", "s", "b")).toBe(
      "mailto:a@b.org?cc=c@d.org&subject=s&body=b",
    );
  });
});
