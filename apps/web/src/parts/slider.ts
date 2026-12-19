/**
 * Slider parts (potentiometers, sensors): the parameter a drag changes and its range. A leaf
 * module, so part files can use it without importing the registry (which imports them).
 */

/** The parameter a slider part's drag changes, and its range. */
export interface Slider {
  key: string;
  min: number;
  max: number;
  log?: boolean;
}

/** Where a slider part's value `v` sits in its range (0 to 1), and back. */
export const sliderAt = (s: Slider, v: number) =>
  s.log ? Math.log(v / s.min) / Math.log(s.max / s.min) : (v - s.min) / (s.max - s.min);
export const sliderValue = (s: Slider, f: number) => {
  const x = Math.min(1, Math.max(0, f));
  return s.log ? s.min * (s.max / s.min) ** x : s.min + x * (s.max - s.min);
};
export const POSITION: Slider = { key: "position", min: 0, max: 1 };
