import { describe, expect, it } from "vitest";
import { browserOwns, canvasTakesFocus, isTextEntry, usesSpace } from "./shortcuts";

const none = { selected: false, inCanvas: false, inOutput: false };

describe("browserOwns", () => {
  it("leaves copy and cut of selected text outside the canvas to the browser", () => {
    const text = { ...none, selected: true, inOutput: true };
    expect(browserOwns("c", text)).toBe(true);
    expect(browserOwns("x", text)).toBe(true);
    expect(browserOwns("c", { ...none, selected: true })).toBe(true);
  });

  it("keeps copy, cut and duplicate for the editor without a text selection", () => {
    for (const k of ["c", "x", "d", "v", "z"]) expect(browserOwns(k, none)).toBe(false);
  });

  it("keeps shortcuts for the editor when the selection is in the canvas", () => {
    const canvas = { selected: true, inCanvas: true, inOutput: false };
    expect(browserOwns("c", canvas)).toBe(false);
    expect(browserOwns("a", canvas)).toBe(false);
  });

  it("scopes select-all to a text output panel", () => {
    expect(browserOwns("a", { ...none, inOutput: true })).toBe(true);
    expect(browserOwns("a", { ...none, selected: true })).toBe(false);
  });
});

describe("usesSpace", () => {
  it("lets interactive controls keep Space", () => {
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "a"])
      expect(usesSpace({ tagName })).toBe(true);
    expect(usesSpace({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(usesSpace({ tagName: "DIV", role: "checkbox" })).toBe(true);
  });

  it("takes Space for panning elsewhere", () => {
    expect(usesSpace({ tagName: "BODY" })).toBe(false);
    expect(usesSpace({ tagName: "svg", role: "application" })).toBe(false);
  });
});

describe("isTextEntry", () => {
  it("keeps typed keys in fields and editable text", () => {
    for (const tagName of ["INPUT", "textarea", "SELECT"]) expect(isTextEntry({ tagName })).toBe(true);
    expect(isTextEntry({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("leaves buttons and the canvas to the shortcuts", () => {
    for (const tagName of ["BUTTON", "BODY", "svg"]) expect(isTextEntry({ tagName })).toBe(false);
  });
});

describe("canvasTakesFocus", () => {
  it("moves focus off the control that opened a document", () => {
    for (const tagName of ["BUTTON", "INPUT", "svg"]) expect(canvasTakesFocus({ tagName })).toBe(true);
  });

  it("leaves focus alone when nothing is focused", () => {
    expect(canvasTakesFocus(null)).toBe(false);
    expect(canvasTakesFocus({ tagName: "BODY" })).toBe(false);
  });
});
