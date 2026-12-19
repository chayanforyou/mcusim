"use client";

import { CopyPlus, GripVertical, RotateCw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { clampPos, parsePos, placePanel, roomFor, type Pos, type Size } from "@/lib/floating";
import { keyTip } from "@/lib/shortcuts";
import { IconButton } from "./ui";
import { useMac } from "./useKeys";

const KEY = "mcusim-toolstrip-pos";
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const read = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
/** Remember the strip's place; null forgets it (back to the default). */
function save(pos: Pos | null) {
  try {
    if (pos) localStorage.setItem(KEY, JSON.stringify(pos));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable (private mode): the place lasts until reload only.
  }
  listeners.forEach((l) => l());
}

/**
 * Floating strip over the canvas: the editing tools, then rotate / duplicate / delete for the
 * selection. It starts centred at the top of the visible canvas (between open side panels) and
 * wraps rather than spill over them; the grip moves it anywhere over the canvas area
 * (remembered, and kept inside when the area shrinks); a double-click on the grip puts it back.
 */
export function ToolStrip(p: {
  tools: ReactNode;
  hasSelection: boolean;
  /** A selection or a part being placed can be turned. */
  canRotate: boolean;
  onRotate(): void;
  onDuplicate(): void;
  onDelete(): void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const raw = useSyncExternalStore(subscribe, read, () => null);
  const saved = useMemo(() => parsePos(raw), [raw]);
  const [dragging, setDragging] = useState<Pos | null>(null);
  const [box, setBox] = useState<{ size: Size; area: Size } | null>(null);
  const mac = useMac();

  // Track the strip's and the area's sizes, so the place is re-clamped on resize.
  useEffect(() => {
    const el = strip.current;
    const area = el?.parentElement;
    if (!el || !area) return;
    const measure = () =>
      setBox({ size: [el.offsetWidth, el.offsetHeight], area: [area.clientWidth, area.clientHeight] });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(area);
    return () => ro.disconnect();
  }, []);

  const at = box ? placePanel(dragging ?? saved, box.size, box.area) : null;

  const onGrip = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!box || !at || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    const start = at;
    const [x0, y0] = [e.clientX, e.clientY];
    let last: Pos | null = null;
    const move = (m: PointerEvent) => {
      last = clampPos({ x: start.x + m.clientX - x0, y: start.y + m.clientY - y0 }, box.size, box.area);
      setDragging(last);
    };
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", up);
      // A plain click (or the first half of a double-click) leaves the place alone.
      if (last) save(last);
      setDragging(null);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", up);
  };

  return (
    <div
      ref={strip}
      data-testid="tool-strip"
      data-canvas-chrome
      style={at && box ? { left: at.x, top: at.y, maxWidth: roomFor(box.area) } : undefined}
      className={`absolute z-10 flex w-max flex-wrap items-center gap-0.5 rounded-xl border border-line bg-raised p-1 shadow-md ${
        at ? "" : "top-3 left-1/2 -translate-x-1/2"
      }`}
    >
      <div
        title="Drag to move; double-click to put back"
        aria-hidden
        onPointerDown={onGrip}
        onDoubleClick={() => save(null)}
        className={`grid h-9 w-4 shrink-0 touch-none place-items-center rounded-md text-muted/70 hover:text-fg ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <GripVertical size={14} />
      </div>
      {p.tools}
      <span className="mx-1 h-5 w-px bg-line" />
      <IconButton
        label="Rotate (R)"
        {...keyTip("rotate", "Rotate", mac)}
        shape="tile"
        disabled={!p.canRotate}
        onClick={p.onRotate}
      >
        <RotateCw size={16} />
      </IconButton>
      <IconButton
        label="Duplicate (Ctrl+D)"
        {...keyTip("duplicate", "Duplicate", mac)}
        shape="tile"
        disabled={!p.hasSelection}
        onClick={p.onDuplicate}
      >
        <CopyPlus size={16} />
      </IconButton>
      <IconButton
        label="Delete (Del)"
        {...keyTip("delete", "Delete", mac)}
        shape="tile"
        disabled={!p.hasSelection}
        onClick={p.onDelete}
      >
        <Trash2 size={16} />
      </IconButton>
    </div>
  );
}
