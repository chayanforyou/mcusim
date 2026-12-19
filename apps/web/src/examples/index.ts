/**
 * The examples library: circuits written for mcusim, one source file per
 * category, each example verified by a simulation test in `tests/`
 * (see `tests/sim.ts` for how to add one). Schematics are built on demand.
 */
import { BASICS } from "./basics";
import { DIODES } from "./diodes";
import { LOGIC } from "./logic";
import { MICROCONTROLLERS } from "./mcu";
import { MIXED_SIGNAL } from "./mixed";
import { OP_AMPS } from "./opamps";
import { POWER } from "./power";
import { RLC } from "./rlc";
import { ROBOTICS } from "./robotics";
import { SENSORS } from "./sensors";
import { SEQUENTIAL } from "./sequential";
import { TIMERS } from "./timers";
import { titled } from "./title";
import { TRANSISTORS } from "./transistors";
import { CATEGORIES, type Category, type Example } from "./types";

export { CATEGORIES, CATEGORY_FILE, LEVELS, type Category, type Example, type Level } from "./types";

const SOURCES: Record<Category, Example[]> = {
  Basics: BASICS,
  RLC: RLC,
  Diodes: DIODES,
  Transistors: TRANSISTORS,
  "Op amps": OP_AMPS,
  Timers: TIMERS,
  Power: POWER,
  Logic: LOGIC,
  Sequential: SEQUENTIAL,
  "Mixed signal": MIXED_SIGNAL,
  Sensors: SENSORS,
  Robotics: ROBOTICS,
  Microcontrollers: MICROCONTROLLERS,
};

/** Each category's examples, in the order of its file, each opening with its title on the canvas. */
export const BY_CATEGORY = Object.fromEntries(CATEGORIES.map((c) => [c, SOURCES[c].map(titled)])) as Record<
  Category,
  Example[]
>;

/** The whole library, category by category. */
export const EXAMPLES: Example[] = CATEGORIES.flatMap((c) => BY_CATEGORY[c]);
