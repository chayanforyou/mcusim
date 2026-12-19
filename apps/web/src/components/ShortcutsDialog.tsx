"use client";

import { Keyboard, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { comboText, SHORTCUT_GROUPS, SHORTCUTS } from "@/lib/shortcuts";
import { IconButton } from "./ui";
import { useMac } from "./useKeys";

/** Every keyboard shortcut, by group, straight from the shortcut table. */
export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  const mac = useMac();
  const box = useRef<HTMLDivElement>(null);
  // Focus starts on Close, so Escape, Enter and Tab work at once.
  useEffect(() => box.current?.querySelector("button")?.focus(), []);

  // One listener for the dialog's lifetime, calling the latest `onClose` (as in ShareDialog).
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/40 p-4" onClick={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        className="flex max-h-full w-full max-w-2xl flex-col gap-3 rounded-lg border border-line bg-panel p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <Keyboard size={17} className="text-muted" aria-hidden />
          <h2 id="shortcuts-title" className="flex-1 font-semibold">
            Keyboard shortcuts
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={17} />
          </IconButton>
        </div>
        <div className="grid gap-x-6 gap-y-4 overflow-y-auto sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group} aria-labelledby={`keys-${group}`}>
              <h3
                id={`keys-${group}`}
                className="mb-1 text-xs font-medium tracking-wide text-muted uppercase"
              >
                {group}
              </h3>
              <dl className="text-sm">
                {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                  <div key={s.id} className="flex items-baseline justify-between gap-3 py-0.5">
                    <dt>{s.label}</dt>
                    <dd className="flex shrink-0 gap-1">
                      {s.combos.map((c) => (
                        <kbd
                          key={comboText(c, mac)}
                          className="rounded border border-line bg-raised px-1.5 font-mono text-xs text-muted"
                        >
                          {comboText(c, mac)}
                        </kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p className="text-xs text-muted">
          Shortcuts are off while typing in a field. Hold Space and drag to pan; right-drag pans too.
        </p>
      </div>
    </div>
  );
}
