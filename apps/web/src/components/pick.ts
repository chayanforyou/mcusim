/**
 * What the pointer picks on the canvas: one rule for click (select, drag, actuate) and hover
 * (drawn red, `marked`). Pure helpers for `EditorCanvas`, which gathers the DOM facts.
 */
import { GRID } from "@/editor/geometry";
import { NOTHING, type Part, type Selection } from "@/editor/model";
import { PARTS } from "@/parts/registry";

/** A part under the pointer, and whether on its drawn body (a shape) or only its padded hit area. */
export interface PartUnder {
  id: string;
  body: boolean;
}

/** Wire pick distance in screen pixels. */
const WIRE_PX = 6;
/**
 * Inside a part's padded hit area a wire wins only this close, in world units at most, so
 * at low zoom the pad still picks small parts.
 */
const WIRE_IN_PAD = GRID / 2;

/**
 * The part, wire or note under the pointer, in this order:
 * 1. while running, a part the simulation operates (anywhere in its hit area);
 * 2. a part's drawn body (strokes, fills, text; a pin end too, where its lead is drawn);
 * 3. a wire: within 6 px, or inside a part's padded hit area within min(6 px, half a grid step);
 * 4. a part's padded hit area;
 * 5. a note.
 */
export function pick(o: {
  under: readonly PartUnder[];
  parts: readonly Part[];
  running: boolean;
  /** View zoom (screen pixels per world unit). */
  k: number;
  /** The nearest wire within `tolerance` world units. */
  wireAt(tolerance: number): string | undefined;
  noteAt(tolerance: number): string | undefined;
}): Selection {
  const only = (id: string): Selection => ({ parts: [id], wires: [] });
  if (o.running) {
    const operable = o.under.find((u) => {
      const part = o.parts.find((q) => q.id === u.id);
      return part && PARTS[part.kind].interactive;
    });
    if (operable) return only(operable.id);
  }
  const body = o.under.find((u) => u.body);
  if (body) return only(body.id);
  const px = WIRE_PX / o.k;
  const wire = o.wireAt(o.under.length ? Math.min(px, WIRE_IN_PAD) : px);
  if (wire) return { parts: [], wires: [wire] };
  if (o.under.length) return only(o.under[0].id);
  const note = o.noteAt(px);
  return note ? { parts: [], wires: [], notes: [note] } : NOTHING;
}

/**
 * Hover key (`p:`, `w:` or `n:` and the id) of pick result `t`, or null: nothing there, or
 * a part the running simulation operates (a click actuates it instead of selecting it).
 */
export function hoverKey(t: Selection, parts: readonly Part[], running: boolean): string | null {
  const part = parts.find((q) => q.id === t.parts[0]);
  if (part) return running && PARTS[part.kind].interactive ? null : `p:${part.id}`;
  if (t.wires[0]) return `w:${t.wires[0]}`;
  return t.notes?.[0] ? `n:${t.notes[0]}` : null;
}

/**
 * Whether hover shows now: only where a click would select, with the select tool, no part
 * being placed, no gesture under way (drag, marquee, pan, pinch) and the space-bar hand off.
 */
export const hoverShows = (s: { tool: string; placing: boolean; gesture: string; spaceHeld: boolean }) =>
  s.tool === "select" && !s.placing && s.gesture === "none" && !s.spaceHeld;
