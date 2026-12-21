/**
 * The editor's keyboard shortcuts: one table, a pure matcher from key events to actions, the
 * text shown for a key on each platform, and the Space tap-or-pan decision.
 * Pure, so it is tested without a DOM; the DOM guards (typing, dialogs) live in the caller.
 */

export type ShortcutId =
  | "select"
  | "cancel"
  | "wire"
  | "label"
  | "ground"
  | "scopeProbe"
  | "logicProbe"
  | "serialProbe"
  | "textNote"
  | "boxNote"
  | "ellipseNote"
  | "lineNote"
  | "rotate"
  | "rotateLeft"
  | "flipHorizontal"
  | "flipVertical"
  | "delete"
  | "undo"
  | "redo"
  | "copy"
  | "cut"
  | "paste"
  | "duplicate"
  | "selectAll"
  | "nudgeLeft"
  | "nudgeRight"
  | "nudgeUp"
  | "nudgeDown"
  | "open"
  | "save"
  | "fit"
  | "zoomIn"
  | "zoomOut"
  | "searchParts"
  | "chipPicker"
  | "runPause"
  | "step"
  | "stop"
  | "help";

export type ShortcutGroup = "Tools" | "Edit" | "File" | "View" | "Run" | "Help";

/**
 * A key combination. `key` is the normalised `KeyboardEvent.key` (see `normKey`). `mod` is ⌘ on
 * a Mac and Ctrl elsewhere. `shift` must match exactly for letters and named keys; for symbol
 * keys it is ignored unless set, because layouts need Shift to type `?` or `+`.
 */
export interface Combo {
  key: string;
  mod?: boolean;
  shift?: boolean;
}

export interface Shortcut {
  id: ShortcutId;
  label: string;
  group: ShortcutGroup;
  combos: Combo[];
  /** Fires again while the key is held (auto-repeat). */
  repeat?: boolean;
}

const k = (key: string, extra: Omit<Combo, "key"> = {}): Combo => ({ key, ...extra });
const mod = (key: string, shift = false): Combo => ({ key, mod: true, shift });

export const SHORTCUTS: readonly Shortcut[] = [
  { id: "select", label: "Select tool", group: "Tools", combos: [k("v")] },
  { id: "cancel", label: "Cancel, back to select, clear selection", group: "Tools", combos: [k("escape")] },
  { id: "wire", label: "Wire tool", group: "Tools", combos: [k("w")] },
  { id: "label", label: "Place a net label", group: "Tools", combos: [k("l")] },
  { id: "ground", label: "Place a ground", group: "Tools", combos: [k("g")] },
  { id: "scopeProbe", label: "Scope probe", group: "Tools", combos: [k("p")] },
  { id: "logicProbe", label: "Logic probe", group: "Tools", combos: [k("p", { shift: true })] },
  { id: "serialProbe", label: "Serial probe", group: "Tools", combos: [k("u")] },
  { id: "textNote", label: "Text note", group: "Tools", combos: [k("t")] },
  { id: "boxNote", label: "Box note", group: "Tools", combos: [k("b")] },
  { id: "ellipseNote", label: "Ellipse note", group: "Tools", combos: [k("e")] },
  { id: "lineNote", label: "Line note", group: "Tools", combos: [k("n")] },
  {
    id: "rotate",
    label: "Rotate selection or the part being placed",
    group: "Edit",
    combos: [k("r")],
    repeat: true,
  },
  {
    id: "rotateLeft",
    label: "Rotate the other way",
    group: "Edit",
    combos: [k("r", { shift: true })],
    repeat: true,
  },
  { id: "flipHorizontal", label: "Flip left to right", group: "Edit", combos: [k("x")] },
  { id: "flipVertical", label: "Flip top to bottom", group: "Edit", combos: [k("y")] },
  { id: "delete", label: "Delete selection", group: "Edit", combos: [k("delete"), k("backspace")] },
  { id: "undo", label: "Undo", group: "Edit", combos: [mod("z")], repeat: true },
  { id: "redo", label: "Redo", group: "Edit", combos: [mod("z", true), mod("y")], repeat: true },
  { id: "copy", label: "Copy", group: "Edit", combos: [mod("c")] },
  { id: "cut", label: "Cut", group: "Edit", combos: [mod("x")] },
  { id: "paste", label: "Paste", group: "Edit", combos: [mod("v")], repeat: true },
  { id: "duplicate", label: "Duplicate", group: "Edit", combos: [mod("d")] },
  { id: "selectAll", label: "Select all", group: "Edit", combos: [mod("a")] },
  {
    id: "nudgeLeft",
    label: "Move left one grid step",
    group: "Edit",
    combos: [k("arrowleft")],
    repeat: true,
  },
  {
    id: "nudgeRight",
    label: "Move right one grid step",
    group: "Edit",
    combos: [k("arrowright")],
    repeat: true,
  },
  { id: "nudgeUp", label: "Move up one grid step", group: "Edit", combos: [k("arrowup")], repeat: true },
  {
    id: "nudgeDown",
    label: "Move down one grid step",
    group: "Edit",
    combos: [k("arrowdown")],
    repeat: true,
  },
  { id: "open", label: "Open a file", group: "File", combos: [mod("o")] },
  { id: "save", label: "Save to a file", group: "File", combos: [mod("s")] },
  { id: "fit", label: "Fit to view", group: "View", combos: [k("f")] },
  { id: "zoomIn", label: "Zoom in", group: "View", combos: [k("+"), k("=")], repeat: true },
  { id: "zoomOut", label: "Zoom out", group: "View", combos: [k("-")], repeat: true },
  { id: "searchParts", label: "Search parts", group: "View", combos: [k("/")] },
  { id: "chipPicker", label: "Chip picker", group: "View", combos: [k("c")] },
  {
    id: "runPause",
    label: "Run, pause, resume (tap; hold and drag pans)",
    group: "Run",
    combos: [k("space")],
  },
  { id: "step", label: "Step a paused run", group: "Run", combos: [k(".")], repeat: true },
  { id: "stop", label: "Stop", group: "Run", combos: [k("s", { shift: true })] },
  { id: "help", label: "Keyboard shortcuts", group: "Help", combos: [k("?")] },
];

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = ["Tools", "Edit", "Run", "View", "File", "Help"];

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));
export const shortcut = (id: ShortcutId): Shortcut => BY_ID.get(id)!;

/** The fields of a `KeyboardEvent` the matcher reads. */
export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** `KeyboardEvent.key` in table form: lower case, Space as "space". */
export const normKey = (key: string): string => (key === " " ? "space" : key.toLowerCase());

const isSymbol = (key: string) => key.length === 1 && !/[a-z0-9]/.test(key);

/** Whether the platform's command key is ⌘ (Apple) rather than Ctrl. */
export const isMacPlatform = (platform: string): boolean => /mac|iphone|ipad|ipod/i.test(platform);

export function matches(c: Combo, e: KeyLike): boolean {
  if (e.altKey || normKey(e.key) !== c.key) return false;
  // Either command key counts on every platform (not both at once): platform detection can be
  // wrong (an external keyboard, a spoofed user agent), and Ctrl+Z on a Mac has always worked here.
  const mod = e.ctrlKey !== e.metaKey;
  if ((e.ctrlKey && e.metaKey) || mod !== !!c.mod) return false;
  if (c.shift === undefined && isSymbol(c.key)) return true;
  return e.shiftKey === !!c.shift;
}

/** The action bound to a key event, or null. Auto-repeat is the caller's call (`repeat`). */
export function matchShortcut(e: KeyLike): ShortcutId | null {
  for (const s of SHORTCUTS) if (s.combos.some((c) => matches(c, e))) return s.id;
  return null;
}

const KEY_NAMES: Record<string, string> = {
  space: "Space",
  escape: "Esc",
  delete: "Del",
  backspace: "Backspace",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
};

/** A combo as shown to the user: "⇧⌘Z" on a Mac, "Ctrl+Shift+Z" elsewhere. */
export function comboText(c: Combo, mac: boolean): string {
  const key = KEY_NAMES[c.key] ?? c.key.toUpperCase();
  if (mac) return `${c.shift ? "⇧" : ""}${c.mod ? "⌘" : ""}${key}`;
  return [c.mod && "Ctrl", c.shift && "Shift", key].filter(Boolean).join("+");
}

/** The first combo of an action, as shown in menus and tooltips. */
export const keyHint = (id: ShortcutId, mac: boolean): string => comboText(shortcut(id).combos[0], mac);

/** `aria-keyshortcuts` value for an action: every combo in the ARIA spelling. */
export function ariaKeys(id: ShortcutId, mac: boolean): string {
  const aria = (c: Combo) => {
    const key =
      c.key === "space" ? "Space" : c.key.length === 1 ? c.key.toUpperCase() : (KEY_NAMES[c.key] ?? c.key);
    const name =
      { Esc: "Escape", Del: "Delete", "←": "ArrowLeft", "→": "ArrowRight", "↑": "ArrowUp", "↓": "ArrowDown" }[
        key
      ] ?? key;
    return [c.mod && (mac ? "Meta" : "Control"), c.shift && "Shift", name].filter(Boolean).join("+");
  };
  return shortcut(id).combos.map(aria).join(" ");
}

/**
 * Space: a tap toggles the run, a hold with a drag pans the canvas. Only whether the canvas
 * was dragged (pointer moved with a button down) while Space was held decides, not how long
 * it was held.
 */
export type SpaceState = { held: false } | { held: true; dragged: boolean };
export type SpaceEvent = "down" | "drag" | "up" | "cancel";
export const SPACE_IDLE: SpaceState = { held: false };

export function spaceStep(s: SpaceState, ev: SpaceEvent): { state: SpaceState; toggle: boolean } {
  switch (ev) {
    case "down":
      // Auto-repeat keydowns keep the hold as it is.
      return { state: s.held ? s : { held: true, dragged: false }, toggle: false };
    case "drag":
      return { state: s.held ? { held: true, dragged: true } : s, toggle: false };
    case "up":
      return { state: SPACE_IDLE, toggle: s.held && !s.dragged };
    case "cancel":
      return { state: SPACE_IDLE, toggle: false };
  }
}

/** Tooltip and `aria-keyshortcuts` for a button that does action `id`, e.g. "Wire (W)". */
export function keyTip(id: ShortcutId, name: string, mac: boolean) {
  const keys = shortcut(id).combos.map((c) => comboText(c, mac));
  return { title: `${name} (${keys.join(", ")})`, "aria-keyshortcuts": ariaKeys(id, mac) };
}
