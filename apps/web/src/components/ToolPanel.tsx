"use client";

import { Minus, Plus } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  BAR,
  clampPos,
  GAP,
  PAD,
  panelSize,
  parsePanel,
  placePanel,
  resizePanel,
  TILE,
  type Home,
  type PanelState,
  type Size,
} from "@/lib/floating";
import type { keyTip } from "@/lib/shortcuts";
import { IconButton } from "./ui";

/** One button of a tool panel. */
export interface ToolButton {
  /** Accessible name; tests and screen readers find the button by it. */
  label: string;
  /** Tooltip with the shortcut keys (`keyTip`). */
  tip: ReturnType<typeof keyTip>;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick(): void;
}

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
function save(key: string, state: PanelState) {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Storage unavailable (private mode): the panel keeps its default place.
  }
  listeners.forEach((l) => l());
}

/** Follow a pointer from its press on an element: `move` gets the distance, `end` runs on release. */
function track(e: React.PointerEvent<HTMLElement>, move: (dx: number, dy: number) => void, end: () => void) {
  e.preventDefault();
  e.stopPropagation();
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  const [x0, y0] = [e.clientX, e.clientY];
  const onMove = (m: PointerEvent) => move(m.clientX - x0, m.clientY - y0);
  const stop = new AbortController();
  const onEnd = () => {
    stop.abort();
    end();
  };
  el.addEventListener("pointermove", onMove, stop);
  el.addEventListener("pointerup", onEnd, stop);
  el.addEventListener("pointercancel", onEnd, stop);
}

/**
 * Floating panel of tools over the canvas. The title bar moves it anywhere over the canvas area
 * (double-click puts it back) and folds it; pulling its left or right edge sets how many columns
 * the tools take, from one row to one column. All of it is remembered (geometry in
 * `lib/floating.ts`).
 */
export function ToolPanel({
  id,
  title,
  home,
  tools,
}: {
  id: string;
  title: string;
  home: Home;
  tools: ToolButton[];
}) {
  const root = useRef<HTMLDivElement>(null);
  const key = `mcusim-tools-${id}`;
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  const saved = useMemo(() => parsePanel(raw), [raw]);
  /** The panel while a drag is on; saved when it ends. */
  const [draft, setDraft] = useState<PanelState | null>(null);
  const [area, setArea] = useState<Size | null>(null);

  // In place before the first paint, so the first "fit to view" keeps the circuit clear of it.
  useLayoutEffect(() => {
    const el = root.current!.parentElement!;
    const measure = () => setArea([el.clientWidth, el.clientHeight]);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = tools.length;
  const state = draft ?? saved;
  const { folded } = state;
  const at = placePanel(state, n, home, area ?? [0, 0]);

  /** Drag from `e`; `next` gives the panel for the distance moved. A plain click changes nothing. */
  const drag = (e: React.PointerEvent<HTMLElement>, next: (dx: number, dy: number) => PanelState) => {
    if (!area || e.button !== 0) return;
    let last: PanelState | null = null;
    track(
      e,
      (dx, dy) => setDraft((last = { ...saved, ...next(dx, dy) })),
      () => {
        if (last) save(key, last);
        setDraft(null);
      },
    );
  };
  const pull = (side: "left" | "right", dx: number): PanelState => {
    const { cols, x, y } = resizePanel(at, side, dx, n, area!);
    return { cols, pos: { x, y } };
  };

  const edge = (side: "left" | "right") => (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`${title}: ${side} edge`}
      aria-valuenow={at.cols}
      aria-valuemin={1}
      aria-valuemax={n}
      tabIndex={0}
      title="Drag to resize"
      onPointerDown={(e) => drag(e, (dx) => pull(side, dx))}
      onKeyDown={(e) => {
        const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!dir || !area) return;
        e.preventDefault();
        e.stopPropagation();
        save(key, { ...saved, ...pull(side, dir * (TILE + GAP)) });
      }}
      className={`absolute inset-y-0 w-2.5 cursor-ew-resize touch-none rounded-full focus-visible:outline-2 focus-visible:outline-accent ${
        side === "left" ? "-left-1.5" : "-right-1.5"
      }`}
    />
  );

  return (
    <div
      ref={root}
      role="group"
      aria-label={title}
      data-testid={`tools-${id}`}
      data-canvas-chrome
      style={{ left: at.x, top: at.y, width: panelSize(n, at.cols)[0] }}
      className={`absolute z-10 rounded-md border border-line bg-raised shadow-md ${area ? "" : "invisible"}`}
    >
      <div
        title={`${title}: drag to move; double-click to put back`}
        onPointerDown={(e) =>
          drag(e, (dx, dy) => ({
            pos: clampPos({ x: at.x + dx, y: at.y + dy }, panelSize(n, at.cols, folded), area!),
          }))
        }
        onDoubleClick={() => save(key, {})}
        style={{ height: BAR }}
        className={`flex touch-none items-center gap-1 pr-1 pl-2 text-xs text-muted select-none ${
          folded ? "" : "border-b border-line"
        } ${draft ? "cursor-grabbing" : "cursor-grab"}`}
      >
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <button
          type="button"
          aria-label={`${folded ? "Open" : "Fold"} ${title}`}
          title={folded ? "Open" : "Fold"}
          aria-expanded={!folded}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => save(key, { ...saved, folded: !folded })}
          className="grid size-4.5 shrink-0 place-items-center rounded hover:bg-panel hover:text-fg"
        >
          {folded ? <Plus size={12} /> : <Minus size={12} />}
        </button>
      </div>
      {!folded && (
        <div
          style={{ gap: GAP, padding: PAD, gridTemplateColumns: `repeat(${at.cols}, ${TILE}px)` }}
          className="grid"
        >
          {tools.map((t) => (
            <IconButton
              key={t.label}
              label={t.label}
              {...t.tip}
              shape="tile"
              active={t.active}
              disabled={t.disabled}
              onClick={t.onClick}
            >
              {t.icon}
            </IconButton>
          ))}
        </div>
      )}
      {edge("left")}
      {edge("right")}
    </div>
  );
}
