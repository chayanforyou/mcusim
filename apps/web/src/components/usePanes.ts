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

export type Pane = "palette" | "properties";
const SHOWN: Record<Pane, boolean> = { palette: true, properties: true };

/**
 * Side panels shown beside the canvas on wide screens, remembered across visits. On narrow
 * screens the panels are drawers instead (the Workbench's `drawer` state).
 */
export function usePanes() {
  const wide = useSyncExternalStore(subscribeWide, isWide, () => true);
  const [shown, set] = useFlags("mcusim-panes", SHOWN);
  return { wide, shown, set, toggle: (p: Pane) => set(p, !shown[p]) };
}
