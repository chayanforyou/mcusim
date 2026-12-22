"use client";

import { useCallback, useSyncExternalStore } from "react";

const THEME_KEY = "mcusim-theme";
const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

const isDark = () => document.documentElement.classList.contains("dark");

/** Light/dark theme stored as a class on <html> (set before paint in layout.tsx). */
export function useTheme() {
  const dark = useSyncExternalStore(subscribe, isDark, () => false);
  const toggle = useCallback(() => {
    const next = !isDark();
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem(THEME_KEY, next ? "dark" : "light");
    listeners.forEach((l) => l());
  }, []);
  return { dark, toggle };
}
