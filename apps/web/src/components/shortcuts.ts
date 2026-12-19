/**
 * Who handles a keyboard shortcut: the schematic editor or the browser's own text handling.
 * Pure decisions; the DOM facts are read by the caller.
 */

/** Marks a read-only text output (serial monitor, terminal, warnings) whose text can be selected. */
export const TEXT_OUTPUT_ATTR = "data-text-output";

/** Where the page's text selection and focus are when a shortcut is pressed. */
export interface TextContext {
  /** The page has a non-empty text selection. */
  selected: boolean;
  /** The selection lies in the schematic canvas. */
  inCanvas: boolean;
  /** The selection or focus lies in a text output panel. */
  inOutput: boolean;
}

/**
 * Whether Ctrl/⌘+`key` belongs to the browser rather than the editor: copy and cut of selected
 * text outside the canvas, and select-all inside a text output panel.
 */
export function browserOwns(key: string, t: TextContext): boolean {
  if (t.inCanvas) return false;
  if (key === "c" || key === "x") return t.selected;
  if (key === "a") return t.inOutput;
  return false;
}

const CONTROL_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "SUMMARY"]);
const CONTROL_ROLES = new Set([
  "button",
  "checkbox",
  "switch",
  "radio",
  "tab",
  "menuitem",
  "option",
  "slider",
]);

/** Whether a focused element uses Space itself (typing, pressing a button, toggling a checkbox). */
export function usesSpace(el: {
  tagName: string;
  isContentEditable?: boolean;
  role?: string | null;
}): boolean {
  return (
    CONTROL_TAGS.has(el.tagName.toUpperCase()) || !!el.isContentEditable || CONTROL_ROLES.has(el.role ?? "")
  );
}

/** Whether a focused element takes typed keys itself (text fields, selects, editable text). */
export function isTextEntry(el: { tagName: string; isContentEditable?: boolean }): boolean {
  return !!el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName.toUpperCase());
}

/**
 * Whether a newly opened document takes focus to the canvas from the focused element `active`:
 * yes from the control that opened it (a menu button, a dialog's opener), so Space and the other
 * canvas keys act on the new circuit; no when nothing is focused (page load, the autosave).
 */
export function canvasTakesFocus(active: { tagName: string } | null): boolean {
  return !!active && active.tagName.toUpperCase() !== "BODY";
}
