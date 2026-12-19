import type { PanelLayout } from "@/editor/model";

/**
 * Floating windows of the dock's own tabs (scope, logic, serial, warnings), kept in this
 * browser (localStorage), not in the circuit file. Pure.
 */
export type DockWindows = Record<string, PanelLayout>;

export const DOCK_WINDOWS_KEY = "mcusim.dockWindows";

/** Saved windows; malformed entries (or text) are dropped. */
export function parseDockWindows(raw: string | null): DockWindows {
  let v: unknown;
  try {
    v = raw ? JSON.parse(raw) : null;
  } catch {
    return {};
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: DockWindows = {};
  for (const [tab, l] of Object.entries(v as Record<string, unknown>)) {
    if (!l || typeof l !== "object") continue;
    const { float, x, y, w, h } = l as Record<string, unknown>;
    const nums = [x, y, w, h];
    if (typeof float !== "boolean" || !nums.every((n) => typeof n === "number" && Number.isFinite(n)))
      continue;
    out[tab] = { float, x: x as number, y: y as number, w: w as number, h: h as number };
  }
  return out;
}
