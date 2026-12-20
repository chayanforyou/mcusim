/** What an example is, and the categories and levels it is filed under. */
import type { Schematic } from "@/editor/model";

/** Library categories, in the order the dialog shows them. Each has one source file (`index.ts`). */
export const CATEGORIES = [
  "Basics",
  "RLC",
  "Diodes",
  "Transistors",
  "Op amps",
  "Timers",
  "Power",
  "Logic",
  "Sequential",
  "Mixed signal",
  "Sensors",
  "Robotics",
  "Microcontrollers",
] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * Base name of each category's files: its examples in `<name>.ts`, their
 * simulation checks in `tests/<name>.sim.test.ts`.
 */
export const CATEGORY_FILE: Record<Category, string> = {
  Basics: "basics",
  RLC: "rlc",
  Diodes: "diodes",
  Transistors: "transistors",
  "Op amps": "opamps",
  Timers: "timers",
  Power: "power",
  Logic: "logic",
  Sequential: "sequential",
  "Mixed signal": "mixed",
  Sensors: "sensors",
  Robotics: "robotics",
  Microcontrollers: "mcu",
};

/** How much the reader should already know, easiest first. */
export const LEVELS = ["basic", "intermediate", "advanced"] as const;
export type Level = (typeof LEVELS)[number];

export interface Example {
  /** Stable id (also the file name the example opens as). */
  id: string;
  title: string;
  /** One or two sentences: what it shows and what to try. */
  description: string;
  category: Category;
  /** Extra search words, space separated. */
  keywords: string;
  level: Level;
  /** Up to three short lower-case tags shown on the example's card. */
  tags: string[];
  /**
   * What to do or watch, shown under the title on the canvas (at most `HINT_MAX` characters):
   * only for interactive examples whose action the drawing does not make obvious.
   */
  hint?: string;
  /**
   * One or two short lines under the circuit on the canvas: what it does or what to try, in
   * plain words (at most `CAPTION_MAX` characters each).
   */
  caption?: string[];
  /**
   * Why this example keeps supply net labels (vcc, vee, …) where the house style joins supply
   * pins by rail wires: boards and chips with many supply pins, or rails that would cross.
   */
  supplyLabels?: string;
  build(): Schematic;
}
