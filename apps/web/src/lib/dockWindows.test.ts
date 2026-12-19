import { describe, expect, it } from "vitest";
import { parseDockWindows } from "./dockWindows";

describe("parseDockWindows", () => {
  it("reads saved windows", () => {
    const l = { float: true, x: 10, y: 20, w: 400, h: 300 };
    expect(parseDockWindows(JSON.stringify({ scope: l }))).toEqual({ scope: l });
  });
  it("drops malformed text and entries", () => {
    expect(parseDockWindows(null)).toEqual({});
    expect(parseDockWindows("{")).toEqual({});
    expect(parseDockWindows("[1]")).toEqual({});
    const raw = JSON.stringify({
      scope: { float: "yes", x: 0, y: 0, w: 1, h: 1 },
      logic: { float: false, x: 0, y: null, w: 1, h: 1 },
      serial: { float: false, x: 1, y: 2, w: 3, h: 4, extra: 5 },
    });
    expect(parseDockWindows(raw)).toEqual({ serial: { float: false, x: 1, y: 2, w: 3, h: 4 } });
  });
});
