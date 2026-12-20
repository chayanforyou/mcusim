"use client";

import { useSyncExternalStore } from "react";
import { useFlags } from "./useFlags";

/** Same test as the `wide` variant in globals.css: room for side panels beside the canvas. */
const WIDE = "(min-width: 768px) and (min-height: 501px)";
const isWide = () => matchMedia(WIDE).matches;
const subscribeWide = (cb: () => void) => {
  const m = matchMedia(WIDE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

export type Pane = "properties";
const SHOWN: Record<Pane, boolean> = { properties: true };

/**
 * The properties panel beside the canvas on wide screens can be hidden, remembered across
 * visits; the palette is always shown there. On narrow screens both are drawers instead (the
 * Workbench's `drawer` state).
 */
export function usePanes() {
  const wide = useSyncExternalStore(subscribeWide, isWide, () => true);
  const [shown, set] = useFlags("mcusim-panes", SHOWN);
  return { wide, shown, set, toggle: (p: Pane) => set(p, !shown[p]) };
}
