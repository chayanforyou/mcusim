"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { parseFlags, type Flags } from "@/lib/prefs";

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
/** Fallback when storage is unavailable (private mode): flags then last until reload. */
const memory = new Map<string, string>();
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
};

/**
 * On/off preferences remembered in localStorage under `key`, shared by every component that
 * reads the same key. `defaults` must be a constant (it is also what the server renders).
 */
export function useFlags<K extends string>(key: string, defaults: Flags<K>) {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  const flags = useMemo(() => parseFlags(raw, defaults), [raw, defaults]);
  const set = useCallback(
    (k: K, on: boolean) => {
      const next = JSON.stringify({ ...parseFlags(read(key), defaults), [k]: on });
      memory.set(key, next);
      try {
        localStorage.setItem(key, next);
      } catch {
        // Storage unavailable: `memory` holds the flags.
      }
      listeners.forEach((l) => l());
    },
    [key, defaults],
  );
  return [flags, set] as const;
}

/** Live overlays on the canvas: wires tinted by voltage ("signals") and current-flow dots. */
const OVERLAYS = { volts: true, flow: true };
export const useOverlays = () => useFlags("mcusim-overlays", OVERLAYS);
