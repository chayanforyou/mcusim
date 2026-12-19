/**
 * Test fixtures. Imported by tests only.
 */
import { readFileSync } from "node:fs";
import type { Schematic } from "./model";
import { parseSchematic } from "./storage";

/**
 * A 12 V source across a 10k / 5k divider (V(out) = 4 V). Read from the file the
 * e2e specs open, so unit and browser tests share one circuit.
 */
export const DIVIDER: Schematic = parseSchematic(
  readFileSync(new URL("../../e2e/fixtures/divider.mcusim.json", import.meta.url), "utf8"),
);
