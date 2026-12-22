/** Snapshot undo/redo around the document reducer. */
import type { PanelLayout, Schematic } from "./model";
import { apply, type Edit } from "./ops";

const LIMIT = 200;

export interface History {
  past: Schematic[];
  present: Schematic;
  future: Schematic[];
}

export type HistoryAction =
  | { type: "edit"; edit: Edit }
  | { type: "undo" }
  | { type: "redo" }
  /** Replace everything, clearing history (used when restoring the autosave). */
  | { type: "reset"; schematic: Schematic }
  /** Set (or with null clear) an instrument panel's layout: a view setting, not undoable. */
  | { type: "layout"; id: string; layout: PanelLayout | null };

function withPanels(schematic: Schematic, panels: Schematic["panels"]): Schematic {
  const rest = { ...schematic };
  delete rest.panels;
  return panels && Object.keys(panels).length ? { ...rest, panels } : rest;
}

export const initHistory = (present: Schematic): History => ({ past: [], present, future: [] });

export function historyReducer(h: History, a: HistoryAction): History {
  switch (a.type) {
    case "edit": {
      const next = apply(h.present, a.edit);
      if (next === h.present) return h;
      return { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [] };
    }
    // Undo and redo keep the present panel layout.
    case "undo":
      return h.past.length === 0
        ? h
        : {
            past: h.past.slice(0, -1),
            present: withPanels(h.past[h.past.length - 1], h.present.panels),
            future: [h.present, ...h.future],
          };
    case "redo":
      return h.future.length === 0
        ? h
        : {
            past: [...h.past, h.present],
            present: withPanels(h.future[0], h.present.panels),
            future: h.future.slice(1),
          };
    case "layout": {
      const panels = { ...h.present.panels };
      if (a.layout) panels[a.id] = a.layout;
      else delete panels[a.id];
      return { ...h, present: withPanels(h.present, panels) };
    }
    case "reset":
      return initHistory(a.schematic);
  }
}
