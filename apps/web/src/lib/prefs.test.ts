import { describe, expect, it } from "vitest";
import { parseFlags } from "./prefs";

const D = { palette: true, properties: true };

describe("parseFlags", () => {
  it("reads saved booleans over the defaults", () => {
    expect(parseFlags('{"palette":false}', D)).toEqual({ palette: false, properties: true });
    expect(parseFlags('{"palette":false,"properties":false}', D)).toEqual({
      palette: false,
      properties: false,
    });
  });

  it("ignores junk", () => {
    for (const raw of [null, "", "{", "null", "5", "[false]", '"x"', '{"palette":"no","other":false}']) {
      expect(parseFlags(raw, D)).toEqual(D);
    }
  });

  it("does not change the defaults object", () => {
    parseFlags('{"palette":false}', D);
    expect(D.palette).toBe(true);
  });
});
