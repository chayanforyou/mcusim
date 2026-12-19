import { describe, expect, it } from "vitest";
import { INHERITED, inlineStyle } from "./styles";

const base = Object.fromEntries(INHERITED.map((p) => [p, "x"]));

describe("inlineStyle", () => {
  it("writes every inherited property on the root", () => {
    const style = inlineStyle({ ...base, opacity: "1" }, null);
    expect(style.split(";")).toHaveLength(INHERITED.length);
    expect(style).toContain("fill:x");
  });

  it("writes only what differs from the parent", () => {
    const own = { ...base, stroke: "rgb(58, 63, 69)", "font-size": "9px", opacity: "1" };
    expect(inlineStyle(own, base)).toBe("stroke:rgb(58, 63, 69);font-size:9px");
  });

  it("writes non-inherited properties only when not at their initial value", () => {
    expect(inlineStyle({ ...base, opacity: "0.6", filter: "none" }, base)).toBe("opacity:0.6");
    expect(inlineStyle({ ...base, opacity: "1", filter: "blur(2px)" }, base)).toBe("filter:blur(2px)");
  });
});
