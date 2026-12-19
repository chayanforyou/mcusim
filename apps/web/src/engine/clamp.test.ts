import { describe, expect, it } from "vitest";
import { CLAMP_CHECKS, CLAMP_LIMIT, ClampWatch, clampMessage } from "./clamp";

describe("ClampWatch", () => {
  it("reports an input once, after its clamp has conducted at several checks in a row", () => {
    const w = new ClampWatch([
      ["TFT1", "SCK", "TFT1:SCK"],
      ["U1", "PB0", "U1:PB0:in"],
    ]);
    const over = { "TFT1:SCK": [2 * CLAMP_LIMIT], "U1:PB0:in": [1e-9] };
    for (let k = 1; k < CLAMP_CHECKS; k++) expect(w.check(over)).toEqual([]);
    expect(w.check(over)).toEqual([{ part: "TFT1", pin: "SCK", amps: 2 * CLAMP_LIMIT }]);
    expect(w.check(over)).toEqual([]);
  });

  it("starts the count again after a check under the limit (an edge, not a level)", () => {
    const w = new ClampWatch([["U2", "A", "U2:A"]]);
    const [hi, lo] = [{ "U2:A": [-1] }, { "U2:A": [0] }];
    for (let k = 0; k < 10; k++) expect(w.check(k % 2 ? lo : hi)).toEqual([]);
  });

  it("words both directions", () => {
    expect(clampMessage({ part: "TFT1", pin: "SCK", amps: 0.0123 })).toMatch(
      /^Signal above the supply into TFT1 SCK: 12\.3 mA/,
    );
    expect(clampMessage({ part: "U1", pin: "A", amps: -0.005 })).toMatch(
      /^Signal below ground into U1 A: 5\.0 mA/,
    );
  });
});
