import type { DockTab } from "./BottomDock";

/**
 * The dock tab a document opens on: the logic analyzer when it opens with channels, else the
 * scope when it opens with probes, else the Serial tab when it has a port; null leaves the tab as it is.
 */
export function openingTab(probes: boolean, logic: boolean, serial: boolean): DockTab | null {
  if (logic) return "logic";
  if (probes) return "scope";
  return serial ? "serial" : null;
}
