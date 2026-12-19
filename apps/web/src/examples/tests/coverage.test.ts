/** Every category has its example file and its simulation test file (`sim.ts` says how to write one). */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BY_CATEGORY, CATEGORIES, CATEGORY_FILE } from "../index";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

describe("examples library layout", () => {
  it.each(CATEGORIES)("%s has its source and simulation test files", (c) => {
    expect(existsSync(here(`../${CATEGORY_FILE[c]}.ts`))).toBe(true);
    expect(existsSync(here(`./${CATEGORY_FILE[c]}.sim.test.ts`))).toBe(true);
  });

  it("keeps category files independent: shared helpers come from kit.ts or build.ts", () => {
    const files = Object.values(CATEGORY_FILE);
    for (const f of files) {
      const imports = [...readFileSync(here(`../${f}.ts`), "utf8").matchAll(/from "\.\/([\w-]+)"/g)].map(
        (m) => m[1],
      );
      expect(
        imports.filter((i) => files.includes(i)),
        f,
      ).toEqual([]);
    }
  });

  it("files every example under the category of its file", () => {
    for (const c of CATEGORIES) for (const e of BY_CATEGORY[c]) expect(e.category, e.id).toBe(c);
  });
});
