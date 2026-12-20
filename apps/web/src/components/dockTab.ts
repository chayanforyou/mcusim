import type { DockTab } from "./BottomDock";

/**
 * The dock tab a document opens on: the logic analyzer when it opens with channels, else the
 * scope when it opens with probes; null leaves the tab as it is.
 */
export function openingTab(probes: boolean, logic: boolean): DockTab | null {
  if (logic) return "logic";
  return probes ? "scope" : null;
}
