/**
 * Part modules must not need the registry loaded first: the registry imports them, so a value
 * import back from it is a cycle that leaves `PARTS` half built when a part module loads first.
 * This file imports a part module before anything else on purpose.
 */
import { SLIDERS } from "./sensors";
import { describe, expect, it } from "vitest";
import { PARTS } from "./registry";

describe("part modules", () => {
  it("load before the registry without breaking it", () => {
    expect(SLIDERS.ldr.key).toBe("lux");
    expect(PARTS.ldr.kind).toBe("ldr");
  });
});
