import { describe, expect, it } from "vitest";
import { matchingTypes } from "./PartsPalette";

describe("type-number search", () => {
  it("offers parts placed with the matching model", () => {
    expect(matchingTypes("irfz44")).toEqual([
      expect.objectContaining({ name: "IRFZ44N · N-channel MOSFET", kind: "nmos", model: "IRFZ44N" }),
    ]);
    const tip = matchingTypes("tip3").map((i) => [i.kind, i.model]);
    expect(tip).toEqual([
      ["npn", "TIP31C"],
      ["pnp", "TIP32C"],
    ]);
    expect(matchingTypes("4558")[0]).toMatchObject({ kind: "opamp", model: "JRC4558" });
    expect(matchingTypes("7809")[0]).toMatchObject({ kind: "regulator", model: "7809" });
  });

  it("needs two characters", () => {
    expect(matchingTypes("i")).toEqual([]);
  });
});
