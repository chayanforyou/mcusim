"use client";

import { createContext, useContext, useEffect } from "react";

/** Time-view controls of a scope or logic analyser, shown by a host in its own bar (the dock). */
export interface ViewControls {
  /** The display is frozen while the run goes on. */
  held: boolean;
  setHeld(on: boolean): void;
  /** 1 shows more time (zoom out), -1 less (zoom in). */
  zoom(dir: 1 | -1): void;
  /** Back to the automatic time per division. */
  fit(): void;
}

/**
 * Provided by the dock around its active panel. A panel elsewhere (a floating window, its own
 * browser window) finds none and keeps its own buttons.
 */
export const ViewHost = createContext<((c: ViewControls | null) => void) | null>(null);

/** Publish `c` to the host on every render; true when the host shows the controls. */
export function useViewHost(c: ViewControls): boolean {
  const publish = useContext(ViewHost);
  useEffect(() => {
    publish?.(c);
  });
  useEffect(() => (publish ? () => publish(null) : undefined), [publish]);
  return publish !== null;
}
