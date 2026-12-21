/**
 * Slider parts (potentiometers, sensors): the parameter a drag changes and its range. A leaf
 * module, so part files can use it without importing the registry (which imports them).
 */

import { rotate, type Pt, type Rot } from "@/editor/geometry";

/** The parameter a slider part's drag changes, and its range. */
export interface Slider {
  key: string;
  min: number;
  max: number;
  log?: boolean;
  /** Drawn as a wiper that slides along the part. */
  wiper?: boolean;
}

/** Where a slider part's value `v` sits in its range (0 to 1), and back. */
export const sliderAt = (s: Slider, v: number) =>
  s.log ? Math.log(v / s.min) / Math.log(s.max / s.min) : (v - s.min) / (s.max - s.min);
export const sliderValue = (s: Slider, f: number) => {
  const x = Math.min(1, Math.max(0, f));
  return s.log ? s.min * (s.max / s.min) ** x : s.min + x * (s.max - s.min);
};
export const POSITION: Slider = { key: "position", min: 0, max: 1, wiper: true };

/**
 * Fraction of its range that a drag by `d` (in lengths of the full range) moves slider `s` of a part
 * turned by `rot`: a wiper along the part, as it is drawn moving; the others up or to the right for more.
 */
export function dragFraction(s: Slider, d: Pt, rot: Rot): number {
  const [x, y] = s.wiper ? rotate([1, 0], rot) : [1, -1];
  return d[0] * x + d[1] * y;
}
