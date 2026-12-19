import { describe, expect, it } from "vitest";
import {
  ariaKeys,
  comboText,
  isMacPlatform,
  keyHint,
  keyTip,
  matches,
  matchShortcut,
  SHORTCUT_GROUPS,
  SHORTCUTS,
  SPACE_IDLE,
  spaceStep,
  type KeyLike,
  type SpaceEvent,
} from "./shortcuts";

const press = (key: string, m: Partial<KeyLike> = {}): KeyLike => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...m,
});

describe("shortcut table", () => {
  it("binds no combo to two actions on either platform", () => {
    for (const mac of [false, true]) {
      const seen = new Map<string, string>();
      for (const s of SHORTCUTS)
        for (const c of s.combos) {
          const id = `${c.key}|${!!c.mod}|${c.shift ?? "any"}`;
          expect(seen.get(id), `${s.id} vs ${seen.get(id)}`).toBeUndefined();
          seen.set(id, s.id);
          // Every combo finds its own action, so no earlier entry shadows it.
          const e = press(c.key === "space" ? " " : c.key, {
            shiftKey: !!c.shift,
            [mac ? "metaKey" : "ctrlKey"]: !!c.mod,
          });
          expect(matchShortcut(e)).toBe(s.id);
        }
    }
  });

  it("takes no browser combo beyond the editing ones, Open and Save", () => {
    const allowed = new Set(["z", "y", "c", "x", "v", "d", "a", "o", "s"]);
    for (const s of SHORTCUTS)
      for (const c of s.combos) if (c.mod) expect(allowed.has(c.key), s.id).toBe(true);
  });

  it("puts every action in a listed group", () => {
    for (const s of SHORTCUTS) expect(SHORTCUT_GROUPS).toContain(s.group);
  });
});

describe("matchShortcut", () => {
  it("maps plain letters to tools, in either case only without Shift", () => {
    expect(matchShortcut(press("w"))).toBe("wire");
    expect(matchShortcut(press("l"))).toBe("label");
    expect(matchShortcut(press("r"))).toBe("rotate");
    expect(matchShortcut(press("W", { shiftKey: true }))).toBeNull();
    expect(matchShortcut(press("S", { shiftKey: true }))).toBe("stop");
    expect(matchShortcut(press("s"))).toBeNull();
  });

  it("takes ⌘ or Ctrl on every platform, but not both", () => {
    expect(matchShortcut(press("z", { metaKey: true }))).toBe("undo");
    expect(matchShortcut(press("z", { ctrlKey: true }))).toBe("undo");
    expect(matchShortcut(press("z", { ctrlKey: true, metaKey: true }))).toBeNull();
    expect(matchShortcut(press("z", { ctrlKey: true }))).toBe("undo");
    expect(matchShortcut(press("z", { metaKey: true }))).toBe("undo");
    expect(matchShortcut(press("Z", { ctrlKey: true, shiftKey: true }))).toBe("redo");
    expect(matchShortcut(press("y", { ctrlKey: true }))).toBe("redo");
    expect(matchShortcut(press("s", { metaKey: true }))).toBe("save");
  });

  it("keeps plain keys and modified keys apart", () => {
    expect(matchShortcut(press("c"))).toBe("chipPicker");
    expect(matchShortcut(press("c", { ctrlKey: true }))).toBe("copy");
    expect(matchShortcut(press("v"))).toBe("select");
    expect(matchShortcut(press("v", { ctrlKey: true }))).toBe("paste");
    expect(matchShortcut(press("w", { ctrlKey: true }))).toBeNull();
  });

  it("ignores Alt (Option types characters on a Mac)", () => {
    expect(matchShortcut(press("w", { altKey: true }))).toBeNull();
  });

  it("accepts symbols whether or not the layout needs Shift for them", () => {
    expect(matchShortcut(press("?", { shiftKey: true }))).toBe("help");
    expect(matchShortcut(press("+", { shiftKey: true }))).toBe("zoomIn");
    expect(matchShortcut(press("="))).toBe("zoomIn");
    expect(matchShortcut(press("-"))).toBe("zoomOut");
    expect(matchShortcut(press("/"))).toBe("searchParts");
    expect(matchShortcut(press("."))).toBe("step");
  });

  it("names Space, Escape, Delete and the arrows", () => {
    expect(matchShortcut(press(" "))).toBe("runPause");
    expect(matchShortcut(press(" ", { shiftKey: true }))).toBeNull();
    expect(matchShortcut(press("Escape"))).toBe("cancel");
    expect(matchShortcut(press("Backspace"))).toBe("delete");
    expect(matchShortcut(press("ArrowUp"))).toBe("nudgeUp");
  });

  it("checks shift exactly when a symbol combo sets it", () => {
    expect(matches({ key: "/", shift: false }, press("/", { shiftKey: true }))).toBe(false);
  });
});

describe("key text", () => {
  it("spells combos per platform", () => {
    expect(keyHint("save", true)).toBe("⌘S");
    expect(keyHint("save", false)).toBe("Ctrl+S");
    expect(comboText({ key: "z", mod: true, shift: true }, true)).toBe("⇧⌘Z");
    expect(comboText({ key: "z", mod: true, shift: true }, false)).toBe("Ctrl+Shift+Z");
    expect(keyHint("runPause", false)).toBe("Space");
    expect(keyHint("cancel", true)).toBe("Esc");
  });

  it("spells aria-keyshortcuts", () => {
    expect(ariaKeys("delete", false)).toBe("Delete Backspace");
    expect(ariaKeys("redo", true)).toBe("Meta+Shift+Z Meta+Y");
    expect(ariaKeys("wire", false)).toBe("W");
    expect(ariaKeys("runPause", false)).toBe("Space");
  });

  it("detects Apple platforms", () => {
    expect(isMacPlatform("MacIntel")).toBe(true);
    expect(isMacPlatform("macOS")).toBe(true);
    expect(isMacPlatform("iPhone")).toBe(true);
    expect(isMacPlatform("Win32")).toBe(false);
    expect(isMacPlatform("Linux x86_64")).toBe(false);
  });
});

describe("spaceStep", () => {
  const run = (events: SpaceEvent[]) => {
    let state = SPACE_IDLE;
    const toggles: boolean[] = [];
    for (const ev of events) {
      const r = spaceStep(state, ev);
      state = r.state;
      toggles.push(r.toggle);
    }
    return toggles;
  };

  it("toggles the run on a tap, however long the hold", () => {
    expect(run(["down", "up"])).toEqual([false, true]);
    expect(run(["down", "down", "down", "up"])).toEqual([false, false, false, true]);
  });

  it("pans instead when the canvas was dragged during the hold", () => {
    expect(run(["down", "drag", "drag", "up"])).toEqual([false, false, false, false]);
  });

  it("starts fresh on the next press", () => {
    expect(run(["down", "drag", "up", "down", "up"]).at(-1)).toBe(true);
  });

  it("ignores a release it did not see pressed, a drag without Space, and a cancelled hold", () => {
    expect(run(["up"])).toEqual([false]);
    expect(run(["drag", "down", "up"]).at(-1)).toBe(true);
    expect(run(["down", "cancel", "up"]).at(-1)).toBe(false);
  });
});

describe("keyTip", () => {
  it("adds every key to the button name", () => {
    expect(keyTip("delete", "Delete", false)).toEqual({
      title: "Delete (Del, Backspace)",
      "aria-keyshortcuts": "Delete Backspace",
    });
    expect(keyTip("duplicate", "Duplicate", true).title).toBe("Duplicate (⌘D)");
  });
});
