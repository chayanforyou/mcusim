"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { PanelLayout } from "@/editor/model";
import { DOCK_WINDOWS_KEY, parseDockWindows, type DockWindows } from "@/lib/dockWindows";

// One parsed copy per stored text, so the snapshot stays the same object between writes.
let cache: { raw: string | null; value: DockWindows } = { raw: null, value: {} };
const listeners = new Set<() => void>();
const EMPTY: DockWindows = {};

function read(): DockWindows {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(DOCK_WINDOWS_KEY);
  } catch {
    // Storage blocked: windows are not remembered.
  }
  if (raw !== cache.raw) cache = { raw, value: parseDockWindows(raw) };
  return cache.value;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Floating windows of the dock's own tabs, remembered in this browser. */
export function useDockWindows() {
  const windows = useSyncExternalStore(subscribe, read, () => EMPTY);
  const setWindow = useCallback((tab: string, layout: PanelLayout) => {
    try {
      localStorage.setItem(DOCK_WINDOWS_KEY, JSON.stringify({ ...read(), [tab]: layout }));
    } catch {
      return;
    }
    listeners.forEach((f) => f());
  }, []);
  return { windows, setWindow };
}
