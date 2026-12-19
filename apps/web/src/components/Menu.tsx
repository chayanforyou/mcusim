"use client";

import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { nextUsable } from "@/lib/menu";

/** One menu entry: an action, a submenu, or a radio choice (`checked` set). */
export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  /** Right-aligned note: a shortcut or what the entry is for. */
  hint?: string;
  disabled?: boolean;
  /** Set on every entry of a choice list; true on the chosen one. */
  checked?: boolean;
  run?(): void;
  submenu?: MenuEntry[];
  /** Shows a trailing chevron: the entry opens something further (a dialog), not a submenu. */
  more?: boolean;
}

export type MenuEntry = MenuItem | "separator";

interface TriggerProps {
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  onClick(): void;
  ref: React.Ref<HTMLButtonElement>;
}

/**
 * A button that opens a menu. Arrow keys, Home and End move, Enter or Space picks, Right and
 * Left open and close a submenu, Escape closes and returns focus to the button. A click
 * outside or Tab closes it.
 */
export function Menu({
  label,
  entries,
  trigger,
  className = "",
  menuClassName = "left-0",
}: {
  label: string;
  entries: MenuEntry[];
  trigger(props: TriggerProps): ReactNode;
  className?: string;
  /** Placement of the menu under the button. */
  menuClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  return (
    <div ref={root} className={`relative ${className}`}>
      {trigger({
        "aria-haspopup": "menu",
        "aria-expanded": open,
        onClick: () => setOpen(!open),
        ref: button,
      })}
      {open && (
        <MenuList
          label={label}
          entries={entries}
          onClose={() => close(true)}
          onDone={() => close(true)}
          className={`top-full mt-1 ${menuClassName}`}
        />
      )}
    </div>
  );
}

function MenuList({
  label,
  entries,
  onClose,
  onDone,
  nested = false,
  className,
}: {
  label: string;
  entries: MenuEntry[];
  /** Escape (or Left in a submenu): close this list only. */
  onClose(): void;
  /** An entry was picked: close the whole menu. */
  onDone(): void;
  /** A submenu: Left closes it. */
  nested?: boolean;
  className: string;
}) {
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const [sub, setSub] = useState<number | null>(null);
  const usable = entries.map((e) => e !== "separator" && !e.disabled);
  const focus = (i: number) => i >= 0 && items.current[i]?.focus();

  useEffect(() => {
    // Open on the chosen entry of a choice list, else on the first usable one.
    const chosen = entries.findIndex((e) => e !== "separator" && e.checked);
    focus(chosen >= 0 ? chosen : nextUsable(usable, -1, 1));
    // Only when the list opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = items.current.findIndex((b) => b === document.activeElement);
    const moves: Record<string, () => number> = {
      ArrowDown: () => nextUsable(usable, at, 1),
      ArrowUp: () => nextUsable(usable, at < 0 ? entries.length : at, -1),
      Home: () => nextUsable(usable, -1, 1),
      End: () => nextUsable(usable, entries.length, -1),
    };
    if (e.key in moves) focus(moves[e.key]());
    else if (e.key === "Escape" || (e.key === "ArrowLeft" && nested)) onClose();
    else if (e.key === "ArrowRight" && at >= 0 && (entries[at] as MenuItem).submenu) setSub(at);
    else if (e.key === "Tab") onDone();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <ul
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`absolute z-40 min-w-48 rounded-xl border border-line bg-raised p-1.5 shadow-lg ${className}`}
    >
      {entries.map((entry, i) =>
        entry === "separator" ? (
          <li key={i} role="separator" className="mx-1 my-1 h-px bg-line" />
        ) : (
          <li
            key={entry.label}
            role="none"
            className="relative"
            onMouseEnter={() => setSub(entry.submenu ? i : null)}
          >
            <button
              ref={(b) => {
                items.current[i] = b;
              }}
              type="button"
              role={entry.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={entry.checked}
              aria-haspopup={entry.submenu ? "menu" : undefined}
              aria-expanded={entry.submenu ? sub === i : undefined}
              disabled={entry.disabled}
              onClick={() => {
                if (entry.submenu) return setSub(i);
                onDone();
                entry.run?.();
              }}
              className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2 text-left text-sm whitespace-nowrap hover:bg-panel focus-visible:bg-panel focus-visible:outline-none disabled:opacity-40"
            >
              {entry.checked !== undefined ? (
                <Check size={15} className={entry.checked ? "" : "invisible"} aria-hidden />
              ) : (
                entry.icon && <entry.icon size={16} className="text-muted" aria-hidden />
              )}
              <span className="flex-1">{entry.label}</span>
              {entry.hint && <span className="pl-4 font-mono text-xs text-muted">{entry.hint}</span>}
              {(entry.submenu || entry.more) && <ChevronRight size={15} className="text-muted" aria-hidden />}
            </button>
            {entry.submenu && sub === i && (
              <MenuList
                label={entry.label}
                entries={entry.submenu}
                onClose={() => {
                  setSub(null);
                  focus(i);
                }}
                onDone={onDone}
                nested
                className="top-0 left-full ml-1"
              />
            )}
          </li>
        ),
      )}
    </ul>
  );
}
