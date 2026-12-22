"use client";

import { PanelBottom, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { PanelLayout } from "@/editor/model";
import { IconButton } from "../ui";

const MIN_W = 260;
const MIN_H = 120;
/** Part of the header that must stay on screen, so the window can be dragged back. */
const KEEP = 48;

/** `l` moved and sized to fit a `vw` × `vh` viewport. */
export function clampLayout(layout: PanelLayout, vw: number, vh: number): PanelLayout {
  const w = Math.min(Math.max(MIN_W, layout.w), vw);
  const h = Math.min(Math.max(MIN_H, layout.h), vh);
  return {
    ...layout,
    w,
    h,
    x: Math.min(Math.max(KEEP - w, layout.x), vw - KEEP),
    y: Math.min(Math.max(0, layout.y), vh - KEEP),
  };
}

/**
 * An instrument panel in a window floating over the page: drag it by its
 * title bar, resize it from its corner, dock it back into the bottom dock.
 * The layout is reported when a drag ends (it is saved with the circuit).
 */
export function FloatingPanel(p: {
  title: string;
  layout: PanelLayout;
  onLayout(layout: PanelLayout): void;
  onDock(): void;
  /** Close: back to the dock, folded away (the instrument stays in the circuit). */
  onClose?(): void;
  children: ReactNode;
}) {
  // While dragging: where the drag started, and the box so far.
  const [drag, setDrag] = useState<{ mode: "move" | "size"; x: number; y: number; from: PanelLayout } | null>(
    null,
  );
  const [box, setBox] = useState<PanelLayout | null>(null);
  const fit = (layout: PanelLayout) =>
    typeof window === "undefined" ? layout : clampLayout(layout, window.innerWidth, window.innerHeight);
  const shown = fit(drag && box ? box : p.layout);

  const begin = (e: React.PointerEvent, mode: "move" | "size") => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ mode, x: e.clientX, y: e.clientY, from: shown });
    setBox(shown);
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
    const f = drag.from;
    setBox(
      fit(drag.mode === "move" ? { ...f, x: f.x + dx, y: f.y + dy } : { ...f, w: f.w + dx, h: f.h + dy }),
    );
  };
  const end = () => {
    if (!drag) return;
    setDrag(null);
    if (box) p.onLayout(box);
  };

  return (
    <section
      role="dialog"
      aria-label={p.title}
      className="fixed z-30 flex flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-xl"
      style={{ left: shown.x, top: shown.y, width: shown.w, height: shown.h }}
    >
      <header
        className="flex h-9 shrink-0 cursor-move touch-none items-center gap-1 border-b border-line pl-3 text-sm select-none"
        onPointerDown={(e) => begin(e, "move")}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <span className="truncate font-medium">{p.title}</span>
        <IconButton label="Dock" className="ml-auto" onClick={p.onDock}>
          <PanelBottom size={15} />
        </IconButton>
        {p.onClose && (
          <IconButton label="Close" onClick={p.onClose}>
            <X size={15} />
          </IconButton>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-2 text-sm">{p.children}</div>
      <div
        role="separator"
        aria-label="Resize window"
        className="absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize touch-none"
        style={{ background: "linear-gradient(135deg, transparent 50%, var(--color-line) 50%)" }}
        onPointerDown={(e) => begin(e, "size")}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      />
    </section>
  );
}
