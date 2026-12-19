import { describe, expect, it } from "vitest";
import { firmwareSize } from "./firmware";

const HEX = ":0400000001020304F2\n:00000001FF\n";

describe("firmwareSize", () => {
  it("answers per image and per space, also when asked again", () => {
    for (let round = 0; round < 2; round++) {
      expect(firmwareSize(HEX, { flash: 1024 })).toBe(4);
      expect(firmwareSize(HEX, { flash: 1024, memEnd: 0 })).toBe(0);
      expect(() => firmwareSize(HEX, { flash: 1024, noHex: true })).toThrow("ELF or .bin");
      expect(firmwareSize(`base64:${btoa("abcdef")}`, { flash: 1024, binary: true })).toBe(6);
      expect(() => firmwareSize(`base64:${btoa("abcdef")}`, { flash: 1024 })).toThrow("Intel HEX only");
    }
  });
});
