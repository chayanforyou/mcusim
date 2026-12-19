"use client";

import { Circle, Shapes, Slash, Square, Type } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { NoteKind } from "@/editor/model";
import { keyTip, type ShortcutId } from "@/lib/shortcuts";
import { IconButton } from "./ui";
import { useMac } from "./useKeys";

const TOOLS: { kind: NoteKind; label: string; key: ShortcutId; icon: React.ReactNode }[] = [
  { kind: "text", label: "Text note", key: "textNote", icon: <Type size={16} /> },
  { kind: "box", label: "Box note", key: "boxNote", icon: <Square size={16} /> },
  { kind: "ellipse", label: "Ellipse note", key: "ellipseNote", icon: <Circle size={16} /> },
  { kind: "line", label: "Line note", key: "lineNote", icon: <Slash size={16} /> },
];

/**
 * One tool-strip button that opens the note tools (text, box, ellipse, line),
 * so the strip stays narrow enough for a phone.
 */
export function NoteTools({ active, onPick }: { active: NoteKind | null; onPick(kind: NoteKind): void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const mac = useMac();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const current = TOOLS.find((t) => t.kind === active);
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <IconButton
        label="Notes"
        shape="tile"
        aria-haspopup="true"
        aria-expanded={open}
        active={!!current}
        onClick={() => setOpen(!open)}
      >
        {current?.icon ?? <Shapes size={16} />}
      </IconButton>
      {open && (
        <div
          role="group"
          aria-label="Note tools"
          className="absolute top-full left-1/2 mt-2 flex -translate-x-1/2 gap-0.5 rounded-xl border border-line bg-raised p-1 shadow-md"
        >
          {TOOLS.map((t) => (
            <IconButton
              key={t.kind}
              label={t.label}
              {...keyTip(t.key, t.label, mac)}
              shape="tile"
              active={t.kind === active}
              onClick={() => {
                onPick(t.kind);
                setOpen(false);
              }}
            >
              {t.icon}
            </IconButton>
          ))}
        </div>
      )}
    </div>
  );
}
