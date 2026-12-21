"use client";

import { useCallback, useSyncExternalStore } from "react";

/** Whether the page matches a media query now; `server` is the answer before hydration. */
export function useMedia(query: string, server = false): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const m = matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => matchMedia(query).matches,
    () => server,
  );
}

/** Same test as the `roomy` variant in globals.css: the toolbar has room for the edit and zoom buttons. */
export const ROOMY = "(min-width: 1100px)";
/** The `spacious` variant: room for the turn and flip buttons too. */
export const SPACIOUS = "(min-width: 1340px)";
