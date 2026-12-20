"use client";

import type { ShownScreen as Screen } from "@/engine/runner";
import { Maximize, Palette, Waves, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { wireFlows } from "@/editor/flow";
import {
  add,
  distToSegment,
  eq,
  GRID,
  key,
  onSegmentInterior,
  route,
  snapPt,
  type Pt,
} from "@/editor/geometry";
import {
  isEmpty,
  NOTHING,
  onlyNote,
  type Note,
  type NoteKind,
  type Part,
  type Schematic,
  type Selection,
} from "@/editor/model";
import type { Connectivity } from "@/editor/netlist";
import { pinPositions } from "@/editor/netlist";
import type { Edit } from "@/editor/ops";
import {
  createNote,
  DEFAULT_TEXT_SIZE,
  handleAt,
  isDegenerate,
  moveNote,
  noteAt,
  noteBounds,
  notesInBox,
  resizeNote,
} from "@/editor/notes";
import {
  keyTip,
  matchShortcut,
  SPACE_IDLE,
  spaceStep,
  type SpaceEvent,
  type SpaceState,
} from "@/lib/shortcuts";
import { chromeInsets, fitView, type View } from "@/lib/fitView";
import { formatSI } from "@/lib/units";
import { defaultParams, PARTS, type Placing } from "@/parts/registry";
import { bodyCorners, drawnCorners, HIT_PAD, PartView, SYMBOL_REACH } from "@/parts/symbols";
import { dotGrid } from "@/editor/dotGrid";
import { CurrentFlow } from "./CurrentFlow";
import { NoteSelection, NotesLayer } from "./NotesLayer";
import { hoverKey, hoverShows, pick, type PartUnder } from "./pick";
import { WireLine } from "./WireLine";
import { ProbeMarkers } from "./ProbeMarkers";
import type { ProbeMarker } from "@/editor/probes";
import { canvasTakesFocus, usesSpace } from "./shortcuts";
import { IconButton } from "./ui";
import { useOverlays } from "./useFlags";
import { shortcutsBlocked, useMac } from "./useKeys";

/** Editing tools; a note kind draws that kind of note. */
export type Tool = "select" | "wire" | "probe" | NoteKind;
type ShapeKind = Exclude<NoteKind, "text">;
const isShape = (t: Tool): t is ShapeKind => t === "box" || t === "ellipse" || t === "line";

/** Scope column for a probe target: `v:<net>` for a net, `i:<part>` for a part's current. */
export type ProbeKey = `v:${string}` | `i:${string}`;
export const PART_MIME = "application/x-mcusim-part";

const MIN_K = 0.1;
const MAX_K = 6;
/** "Fit to view": screen pixels clear around the circuit, and the largest zoom it picks. */
const FIT = { margin: 28, maxK: 1.5 } as const;
/** Screen pixels a pointer may travel and still count as a tap. */
const TAP_SLOP = 4;
/** World distance within which the cursor jumps to a pin or wire end. */
const MAGNET = GRID * 0.75;
const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));
/**
 * Floating chrome over the canvas that "Fit to view" keeps the circuit clear of:
 * the zoom buttons and the movable tool strip (ToolStrip.tsx), both marked
 * `data-canvas-chrome`.
 */
const CHROME = "[data-canvas-chrome]";

interface Props {
  doc: Schematic;
  conn: Connectivity;
  /** Changes each time a different document is opened (autosave, file, example, share link, New). */
  opened: number;
  selection: Selection;
  tool: Tool;
  /** Part kind waiting to be placed (from the palette), if any. */
  placing: Placing | null;
  /** True while the circuit runs: interactive parts are operated instead of selected. */
  running: boolean;
  /** Operate an interactive part: pointer down / up on it, or dragged by `drag` (fraction of its range). */
  onActuate(id: string, action: "down" | "up" | { drag: number }): void;
  /** Net voltages while running. */
  voltages: Record<string, number> | null;
  /** Terminal currents per part while running (into each pin). */
  currents: Record<string, number[]> | null;
  /** Character display contents per part while running. */
  screens?: Record<string, Screen>;
  /** Meter readings per part while running. */
  readings?: Record<string, number | null> | null;
  onEdit(e: Edit): void;
  onSelect(s: Selection): void;
  onPlaced(): void;
  /** Probe tool: a net or part was tapped. */
  onProbe(key: ProbeKey): void;
  /** Markers of the probed signals (scope channels and logic channels). */
  markers?: ProbeMarker[];
  /** Space pressed and released without dragging the canvas (play / pause). */
  onSpaceTap?(): void;
}

type Gesture =
  | { mode: "none" }
  | { mode: "pan"; button: number }
  | { mode: "box"; from: Pt; to: Pt; add: boolean }
  | { mode: "drag"; selection: Selection; from: Pt; delta: Pt }
  | { mode: "pinch"; dist: number }
  | { mode: "actuate"; id: string }
  | { mode: "note"; kind: ShapeKind; from: Pt; to: Pt }
  | { mode: "resize"; note: Note; handle: number; to: Pt };

/** A text note being typed: a new one at `at`, or the note `id`. */
interface TextEdit {
  id?: string;
  at: Pt;
  size?: number;
  text: string;
}

/** World distance a slider (potentiometer) is dragged for its full range. */
const SLIDER_SPAN = 120;

const toggle = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

/**
 * Schematic editor canvas: pan/zoom, placing, moving, wiring and selection.
 * Holds only view state; every change to the document is one `Edit`.
 */
export function EditorCanvas(p: Props) {
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [cursor, setCursor] = useState<Pt | null>(null);
  /**
   * The part, wire or note under a hovering mouse or pen (`p:`, `w:` or `n:` and its id), drawn
   * red like a selection. Set only when it changes, so a move re-renders just the two items.
   */
  const [hover, setHover] = useState<string | null>(null);
  const [wireStart, setWireStart] = useState<Pt | null>(null);
  const [gesture, setGesture] = useState<Gesture>({ mode: "none" });
  const pointers = useRef(new Map<number, Pt>());
  const travel = useRef(0);
  /** True once the active pointer has moved past the tap slop (for rendering). */
  const [moving, setMoving] = useState(false);
  const space = useRef(false);
  // Space held: the canvas shows a hand; released without a drag it is a tap (lib/shortcuts).
  const spaceTap = useRef<SpaceState>(SPACE_IDLE);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const onSpaceTap = useRef(p.onSpaceTap);
  useEffect(() => {
    onSpaceTap.current = p.onSpaceTap;
  });
  const mac = useMac();
  const [editing, setEditingState] = useState<TextEdit | null>(null);
  // Mirrors `editing` so a commit (Enter, then the blur that follows) runs once.
  const editRef = useRef<TextEdit | null>(null);
  const setEditing = (t: TextEdit | null) => {
    editRef.current = t;
    setEditingState(t);
  };

  const toWorld = useCallback(
    (sx: number, sy: number): Pt => [(sx - view.x) / view.k, (sy - view.y) / view.k],
    [view],
  );
  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = svg.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const grid = dotGrid(view.k);

  const zoomAt = useCallback((factor: number, sx: number, sy: number) => {
    setView((v) => {
      const k = clampK(v.k * factor);
      const f = k / v.k;
      return { k, x: sx - (sx - v.x) * f, y: sy - (sy - v.y) * f };
    });
  }, []);

  const fit = useCallback(() => {
    const el = svg.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    // What is drawn: parts with their text, wires and notes. A plain symbol's strokes reach
    // past its pins (a ground's bars), so its pins count padded.
    const reach = (q: Part): Pt[] =>
      bodyCorners(q).length
        ? []
        : [q.at, ...pinPositions(q)].flatMap(([x, y]): Pt[] => [
            [x - SYMBOL_REACH, y - SYMBOL_REACH],
            [x + SYMBOL_REACH, y + SYMBOL_REACH],
          ]);
    const pts = [
      ...p.doc.parts.flatMap((q) => [...drawnCorners(q), ...reach(q)]),
      ...p.doc.wires.flatMap((w) => [w.a, w.b]),
      ...(p.doc.notes ?? []).flatMap(noteBounds),
    ];
    const xs = pts.map((q) => q[0]);
    const ys = pts.map((q) => q[1]);
    const bounds: [number, number, number, number] | null = pts.length
      ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      : null;
    // Floating chrome over the canvas, measured where it is now (the tool strip can be moved).
    const chrome = [...(el.closest("main") ?? document).querySelectorAll(CHROME)].map((c) => {
      const b = c.getBoundingClientRect();
      return { left: b.left - r.left, top: b.top - r.top, right: b.right - r.left, bottom: b.bottom - r.top };
    });
    const insets = chromeInsets(r.width, r.height, chrome);
    setView(fitView(bounds, r.width, r.height, insets, { margin: FIT.margin, minK: MIN_K, maxK: FIT.maxK }));
  }, [p.doc]);

  // Fit whenever a different document is opened (`p.opened` changes); edits keep the user's view.
  const fitted = useRef<number | null>(null);
  useEffect(() => {
    if (fitted.current === p.opened) return;
    fitted.current = p.opened;
    fit();
    // Runs after a closing dialog has handed focus back to its opener (unmount effects run first).
    if (canvasTakesFocus(document.activeElement)) svg.current?.focus({ preventScroll: true });
  }, [fit, p.opened]);

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Leaving wire mode drops an unfinished wire (state adjusted during render).
  const [lastTool, setLastTool] = useState(p.tool);
  if (lastTool !== p.tool) {
    setLastTool(p.tool);
    setWireStart(null);
  }

  const cancel = useCallback(() => {
    editRef.current = null;
    setEditingState(null);
    setWireStart(null);
    setGesture({ mode: "none" });
  }, []);
  useEffect(() => {
    const spaceEvent = (ev: SpaceEvent) => {
      const { state, toggle } = spaceStep(spaceTap.current, ev);
      spaceTap.current = state;
      space.current = state.held;
      setSpaceHeld(state.held);
      return toggle;
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (shortcutsBlocked(target) || (e.key === " " && target && usesSpace(target))) return;
      const id = matchShortcut(e);
      if (id === "runPause") spaceEvent("down");
      else if (id === "fit" && !e.repeat) fit();
      else if (id === "zoomIn" || id === "zoomOut") {
        const r = svg.current!.getBoundingClientRect();
        zoomAt(id === "zoomIn" ? 1.25 : 1 / 1.25, r.width / 2, r.height / 2);
      } else return;
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => e.key === " " && spaceEvent("up") && onSpaceTap.current?.();
    // Only a move with a button down (a pan) makes the hold a drag; hovering does not.
    const drag = (e: PointerEvent) => e.buttons !== 0 && spaceTap.current.held && spaceEvent("drag");
    const lost = () => spaceEvent("cancel");
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("pointermove", drag);
    window.addEventListener("blur", lost);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("pointermove", drag);
      window.removeEventListener("blur", lost);
    };
  }, [cancel, fit, zoomAt]);

  /** Snap to the grid, or to a nearby pin / wire end when drawing wires or labels. */
  const magnetic =
    p.tool === "wire" || p.tool === "probe" || p.placing?.kind === "label" || p.placing?.kind === "ground";
  const snapCursor = (world: Pt): Pt => {
    if (!magnetic) return snapPt(world);
    const targets = [...p.doc.parts.flatMap(pinPositions), ...p.doc.wires.flatMap((w) => [w.a, w.b])];
    let best: Pt | null = null;
    let bestD = MAGNET;
    for (const t of targets) {
      const d = Math.hypot(t[0] - world[0], t[1] - world[1]);
      if (d < bestD) [best, bestD] = [t, d];
    }
    return best ?? snapPt(world);
  };

  /** Part, wire or note under a point, by the rule in `pick` (shared by click and hover). */
  const hit = (clientX: number, clientY: number, at: Pt): Selection => {
    const under: PartUnder[] = [];
    for (const e of document.elementsFromPoint(clientX, clientY)) {
      const id = e.closest("[data-part]")?.getAttribute("data-part");
      // Groups are listed as ancestors of what was hit; only shapes say where the pointer is.
      if (!id || e.tagName === "g") continue;
      const body = !e.hasAttribute(HIT_PAD);
      const seen = under.find((u) => u.id === id);
      if (!seen) under.push({ id, body });
      else seen.body ||= body;
    }
    return pick({
      under,
      parts: p.doc.parts,
      running: p.running,
      k: view.k,
      wireAt: (tol) => {
        let best: string | undefined;
        let bestD = tol;
        for (const w of p.doc.wires) {
          const d = distToSegment(at, w.a, w.b);
          if (d <= bestD) [best, bestD] = [w.id, d];
        }
        return best;
      },
      noteAt: (tol) => noteAt(p.doc.notes, at, tol)?.id,
    });
  };

  /** What the probe tool measures at a point: a two-pin part's current, else the net there. */
  const probeAt = (clientX: number, clientY: number, at: Pt): ProbeKey | null => {
    const near = snapCursor(at);
    const pinNet = p.conn.netAt.get(key(near));
    const target = hit(clientX, clientY, at);
    const part = p.doc.parts.find((q) => q.id === target.parts[0]);
    // A tap right on a pin probes that pin's net, even on a part.
    if (part && !(pinNet && pinPositions(part).some((q) => eq(q, near)))) {
      if (pinPositions(part).length === 2 && !PARTS[part.kind].netLabel) return `i:${part.id}`;
    }
    const wire = p.doc.wires.find((w) => w.id === target.wires[0]);
    const net = pinNet ?? (wire && p.conn.netAt.get(key(wire.a))) ?? (part && p.conn.nets[part.id]?.[0]);
    return net && net !== "gnd" ? `v:${net}` : null;
  };

  /** Everything fully inside the box `a`-`b`. */
  const inBox = (a: Pt, b: Pt): Selection => {
    const [x0, x1, y0, y1] = [
      Math.min(a[0], b[0]),
      Math.max(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.max(a[1], b[1]),
    ];
    const inside = (q: Pt) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
    return {
      // A net label only with its name inside too.
      parts: p.doc.parts
        .filter((q) =>
          [q.at, ...pinPositions(q), ...(q.kind === "label" ? bodyCorners(q) : [])].every(inside),
        )
        .map((q) => q.id),
      wires: p.doc.wires.filter((w) => inside(w.a) && inside(w.b)).map((w) => w.id),
      notes: notesInBox(p.doc.notes, a, b),
    };
  };

  /** Finish typing a text note: add it, change it, or delete it if emptied. */
  const commitText = () => {
    const t = editRef.current;
    if (!t) return;
    setEditing(null);
    const old = p.doc.notes?.find((n) => n.id === t.id);
    if (old?.kind === "text") {
      if (!t.text.trim()) {
        p.onEdit({ type: "delete", selection: onlyNote(old.id) });
        p.onSelect(NOTHING);
      } else if (t.text !== old.text) p.onEdit({ type: "setNote", note: { ...old, text: t.text } });
    } else if (t.text.trim()) {
      const note = createNote(p.doc.notes, "text", t.at, t.at, t.text);
      p.onEdit({ type: "addNote", note });
      p.onSelect(onlyNote(note.id));
      p.onPlaced();
    }
  };

  /** Double-click a text note to edit it. */
  const onDoubleClick = (e: React.MouseEvent) => {
    if (p.tool !== "select" || p.placing) return;
    const id = hit(e.clientX, e.clientY, toWorld(...local(e))).notes?.[0];
    const n = p.doc.notes?.find((q) => q.id === id);
    if (n?.kind === "text") setEditing({ id: n.id, at: n.at, size: n.size, text: n.text });
  };

  const placeWire = (end: Pt) => {
    if (!wireStart) return setWireStart(end);
    if (eq(end, wireStart)) return setWireStart(null);
    p.onEdit({ type: "addWires", segments: route(wireStart, end) });
    // Stop on an existing pin or wire, otherwise keep drawing from the end.
    const connects = p.conn.netAt.has(key(end)) || p.doc.wires.some((w) => onSegmentInterior(end, w.a, w.b));
    setWireStart(connects ? null : end);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    // Working on the canvas drops a text selection elsewhere, so Ctrl/⌘+C copies parts again.
    window.getSelection()?.removeAllRanges();
    svg.current!.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    travel.current = 0;
    setMoving(false);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      return setGesture({ mode: "pinch", dist: Math.hypot(a[0] - b[0], a[1] - b[1]) });
    }
    const touch = e.pointerType === "touch";
    if (e.button !== 0 || space.current) return setGesture({ mode: "pan", button: e.button });
    if (isShape(p.tool) && !p.placing) {
      const at = snapPt(toWorld(...local(e)));
      return setGesture({ mode: "note", kind: p.tool, from: at, to: at });
    }
    if (p.tool !== "select" || p.placing) return setGesture({ mode: "pan", button: 0 });

    const world = toWorld(...local(e));
    // A lone selected note's resize handles sit above everything else.
    const lone =
      p.selection.notes?.length === 1 ? p.doc.notes?.find((n) => n.id === p.selection.notes![0]) : undefined;
    const grip = lone ? handleAt(lone, world, (touch ? 14 : 8) / view.k) : -1;
    if (lone && grip >= 0) return setGesture({ mode: "resize", note: lone, handle: grip, to: snapPt(world) });
    const target = hit(e.clientX, e.clientY, world);
    if (isEmpty(target)) {
      return setGesture(
        touch ? { mode: "pan", button: 0 } : { mode: "box", from: world, to: world, add: e.shiftKey },
      );
    }
    const only = target.parts.length === 1 ? p.doc.parts.find((q) => q.id === target.parts[0]) : undefined;
    if (p.running && only && PARTS[only.kind].interactive && !e.shiftKey) {
      p.onActuate(only.id, "down");
      return setGesture({ mode: "actuate", id: only.id });
    }
    if (e.shiftKey) {
      p.onSelect({
        parts: target.parts.reduce(toggle, p.selection.parts),
        wires: target.wires.reduce(toggle, p.selection.wires),
        notes: (target.notes ?? []).reduce(toggle, p.selection.notes ?? []),
      });
      return setGesture({ mode: "none" });
    }
    const already = [
      ...target.parts.map((id) => p.selection.parts.includes(id)),
      ...target.wires.map((id) => p.selection.wires.includes(id)),
      ...(target.notes ?? []).map((id) => !!p.selection.notes?.includes(id)),
    ].every(Boolean);
    const selection = already ? p.selection : target;
    if (!already) p.onSelect(target);
    setGesture({ mode: "drag", selection, from: snapPt(world), delta: [0, 0] });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = local(e);
    const world = toWorld(...s);
    // Keep the old point while the snapped cursor stays put: no re-render per pixel.
    const at = snapCursor(world);
    setCursor((c) => (c && c[0] === at[0] && c[1] === at[1] ? c : at));
    if (pointers.current.size === 0) {
      const next =
        e.pointerType === "touch" ? null : hoverKey(hit(e.clientX, e.clientY, world), p.doc.parts, p.running);
      setHover((h) => (h === next ? h : next));
    }
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, s);
    travel.current += Math.abs(s[0] - prev[0]) + Math.abs(s[1] - prev[1]);
    if (travel.current > TAP_SLOP && !moving) setMoving(true);

    if (gesture.mode === "pan") {
      setView((v) => ({ ...v, x: v.x + s[0] - prev[0], y: v.y + s[1] - prev[1] }));
    } else if (gesture.mode === "box") {
      setGesture({ ...gesture, to: world });
    } else if (gesture.mode === "drag" && travel.current > TAP_SLOP) {
      const now = snapPt(world);
      setGesture({ ...gesture, delta: [now[0] - gesture.from[0], now[1] - gesture.from[1]] });
    } else if (gesture.mode === "note" || gesture.mode === "resize") {
      const to = snapPt(world);
      if (!eq(to, gesture.to)) setGesture({ ...gesture, to });
    } else if (gesture.mode === "actuate") {
      p.onActuate(gesture.id, { drag: (s[0] - prev[0]) / view.k / SLIDER_SPAN });
    } else if (gesture.mode === "pinch" && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (gesture.dist > 0) zoomAt(d / gesture.dist, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      setGesture({ mode: "pinch", dist: d });
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const wasTap = pointers.current.size === 1 && travel.current <= TAP_SLOP;
    pointers.current.delete(e.pointerId);
    const world = toWorld(...local(e));

    if (gesture.mode === "actuate") {
      p.onActuate(gesture.id, "up");
    } else if (gesture.mode === "drag") {
      if (!wasTap) p.onEdit({ type: "move", selection: gesture.selection, delta: gesture.delta });
    } else if (gesture.mode === "note") {
      const note = createNote(p.doc.notes, gesture.kind, gesture.from, snapPt(world));
      if (!isDegenerate(note)) {
        p.onEdit({ type: "addNote", note });
        p.onSelect(onlyNote(note.id));
        p.onPlaced();
      }
    } else if (gesture.mode === "resize") {
      const note = resizeNote(gesture.note, gesture.handle, snapPt(world));
      if (!wasTap && !isDegenerate(note)) p.onEdit({ type: "setNote", note });
    } else if (gesture.mode === "box") {
      if (wasTap) {
        if (!gesture.add) p.onSelect(NOTHING);
      } else {
        const boxed = inBox(gesture.from, world);
        p.onSelect(
          gesture.add
            ? {
                parts: [...new Set([...p.selection.parts, ...boxed.parts])],
                wires: [...new Set([...p.selection.wires, ...boxed.wires])],
                notes: [...new Set([...(p.selection.notes ?? []), ...(boxed.notes ?? [])])],
              }
            : boxed,
        );
      }
    } else if (gesture.mode === "pan" && wasTap) {
      if (gesture.button === 2) cancel();
      else if (gesture.button === 0 && p.placing) {
        p.onEdit({ type: "addPart", ...p.placing, at: snapCursor(world) });
        p.onPlaced();
      } else if (gesture.button === 0 && p.tool === "text") {
        setEditing({ at: snapPt(world), text: "" });
      } else if (gesture.button === 0 && p.tool === "wire") {
        placeWire(snapCursor(world));
      } else if (gesture.button === 0 && p.tool === "probe") {
        const target = probeAt(e.clientX, e.clientY, world);
        if (target) p.onProbe(target);
      } else if (gesture.button === 0) {
        p.onSelect(hit(e.clientX, e.clientY, world));
      }
    }
    if (pointers.current.size === 0) setGesture({ mode: "none" });
  };

  const onDrop = (e: React.DragEvent) => {
    const data = e.dataTransfer.getData(PART_MIME);
    if (!data) return;
    e.preventDefault();
    const placing = JSON.parse(data) as Placing;
    p.onEdit({ type: "addPart", ...placing, at: snapPt(toWorld(...local(e))) });
  };

  const center = (): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [r.width / 2, r.height / 2];
  };

  // While dragging, show the selection and the wire ends attached to it at their new place.
  const sel = p.selection;
  const drag = gesture.mode === "drag" ? gesture : null;
  const dragParts = new Set(drag?.selection.parts);
  const dragWires = new Set(drag?.selection.wires);
  const movedPoints = new Set(
    drag
      ? [
          ...p.doc.parts.filter((q) => dragParts.has(q.id)).flatMap(pinPositions),
          ...p.doc.wires.filter((w) => dragWires.has(w.id)).flatMap((w) => [w.a, w.b]),
        ].map(key)
      : [],
  );
  const shift = (q: Pt, always = false) =>
    drag && (always || movedPoints.has(key(q))) ? add(q, drag.delta) : q;
  const shown = (q: Part): Part =>
    drag && (dragParts.has(q.id) || (pinPositions(q).length === 1 && movedPoints.has(key(q.at))))
      ? { ...q, at: add(q.at, drag.delta) }
      : q;

  const dragNotes = new Set(drag?.selection.notes);
  const resizing = gesture.mode === "resize" ? gesture : null;
  const notes = (p.doc.notes ?? [])
    .filter((n) => n.id !== editing?.id)
    .map((n) =>
      resizing?.note.id === n.id
        ? resizeNote(n, resizing.handle, resizing.to)
        : dragNotes.has(n.id)
          ? moveNote(n, drag!.delta)
          : n,
    );
  const draft = gesture.mode === "note" ? createNote(notes, gesture.kind, gesture.from, gesture.to) : null;

  const hoverNet = cursor ? p.conn.netAt.get(key(cursor)) : undefined;
  const voltageOf = (net: string) => (net === "gnd" ? 0 : p.voltages?.[net]);

  // Live overlays: wire tint by voltage (relative to the largest), dots for current.
  // Shared with the Simulation panel's Animate toggles, and remembered.
  const [overlays, setOverlay] = useOverlays();
  const [showVolts, showFlow] = [overlays.volts, overlays.flow];
  const setShowVolts = (on: boolean) => setOverlay("volts", on);
  const setShowFlow = (on: boolean) => setOverlay("flow", on);
  const vmax = p.voltages ? Math.max(...Object.values(p.voltages).map(Math.abs), 1e-3) : 1;
  const voltTint = (v: number | undefined) => {
    if (v === undefined || !Number.isFinite(v)) return null;
    const pct = Math.round(Math.min(1, Math.abs(v) / vmax) * 85);
    return `color-mix(in oklab, var(${v >= 0 ? "--volt-pos" : "--volt-neg"}) ${pct}%, var(--wire))`;
  };
  const flows = useMemo(
    () => (showFlow && p.currents && !drag ? wireFlows(p.doc, p.currents) : null),
    [showFlow, p.currents, p.doc, drag],
  );
  const hoverV = hoverNet !== undefined ? voltageOf(hoverNet) : undefined;
  const ghost: Part | null =
    p.placing && cursor
      ? {
          id: "",
          kind: p.placing.kind,
          at: cursor,
          rot: p.placing.rot ?? 0,
          params: defaultParams(p.placing.kind),
          text: "net",
          model: p.placing.model ?? PARTS[p.placing.kind].types?.[0].name,
        }
      : null;
  const box = gesture.mode === "box" && moving ? gesture : null;
  const hovered = hoverShows({ tool: p.tool, placing: !!p.placing, gesture: gesture.mode, spaceHeld })
    ? hover
    : null;
  const markedNotes = [...(sel.notes ?? []), ...(hovered?.startsWith("n:") ? [hovered.slice(2)] : [])];

  return (
    <div className="relative h-full w-full overflow-hidden">
      <svg
        ref={svg}
        role="application"
        aria-label="Schematic editor"
        data-testid="canvas"
        // Focusable from script only (not in the Tab order): an opened document lands here.
        tabIndex={-1}
        className={`h-full w-full touch-none select-none outline-none ${p.tool !== "select" || p.placing ? "cursor-crosshair" : ""} ${gesture.mode === "pan" && moving ? "cursor-grabbing" : ""} ${spaceHeld ? (gesture.mode === "pan" ? "cursor-grabbing! **:cursor-grabbing!" : "cursor-grab! **:cursor-grab!") : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => {
          setCursor(null);
          setHover(null);
        }}
        onContextMenu={(e) => e.preventDefault()}
        onDragOver={(e) => e.dataTransfer.types.includes(PART_MIME) && e.preventDefault()}
        onDrop={onDrop}
        onDoubleClick={onDoubleClick}
      >
        <defs>
          {grid && (
            <pattern
              id="grid"
              width={grid.pitch}
              height={grid.pitch}
              patternUnits="userSpaceOnUse"
              patternTransform={`translate(${view.x} ${view.y}) scale(${view.k})`}
            >
              {[0, grid.pitch].flatMap((cx) =>
                [0, grid.pitch].map((cy) => (
                  <circle key={`${cx},${cy}`} cx={cx} cy={cy} r={grid.r} fill="var(--grid)" />
                )),
              )}
            </pattern>
          )}
        </defs>
        {grid && <rect width="100%" height="100%" fill="url(#grid)" opacity={grid.opacity} />}

        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <NotesLayer notes={draft ? [...notes, draft] : notes} marked={markedNotes} />
          {p.doc.wires.map((w) => {
            const selected = sel.wires.includes(w.id) || hovered === `w:${w.id}`;
            const [a, b] = [shift(w.a, dragWires.has(w.id)), shift(w.b, dragWires.has(w.id))];
            const tint =
              showVolts && !selected ? voltTint(voltageOf(p.conn.netAt.get(key(w.a)) ?? "")) : null;
            return <WireLine key={w.id} id={w.id} a={a} b={b} marked={selected} tint={tint} />;
          })}
          {flows && <CurrentFlow flows={flows} />}
          {!drag &&
            p.conn.junctions.map(([x, y]) => (
              <circle key={`${x},${y}`} cx={x} cy={y} r={3} fill="var(--wire)" />
            ))}
          {p.doc.parts.map((q) => (
            <PartView
              key={q.id}
              part={shown(q)}
              state={{
                currents: p.currents?.[q.id],
                screen: p.screens?.[q.id],
                reading: p.readings ? (p.readings[q.id] ?? null) : undefined,
              }}
              loose={p.conn.loose[q.id]}
              // Selected or hovered: the whole part (net labels too) in --selected.
              selected={sel.parts.includes(q.id) || hovered === `p:${q.id}`}
              className="text-[var(--part)]"
            />
          ))}
          {p.markers && <ProbeMarkers markers={p.markers} k={view.k} />}
          <NoteSelection notes={notes.filter((n) => sel.notes?.includes(n.id))} k={view.k} />
          {wireStart && cursor && (
            <polyline
              points={[wireStart, ...route(wireStart, cursor).map((s) => s[1])]
                .map((q) => q.join(","))
                .join(" ")}
              fill="none"
              stroke="var(--accent)"
              strokeWidth={2}
              strokeDasharray="6 4"
              className="pointer-events-none"
              data-export="skip"
            />
          )}
          {p.tool === "wire" && cursor && (
            <circle
              cx={cursor[0]}
              cy={cursor[1]}
              r={4}
              fill="none"
              stroke="var(--accent)"
              className="pointer-events-none"
              data-export="skip"
            />
          )}
          {ghost && <PartView part={ghost} bare className="pointer-events-none text-accent opacity-60" />}
          {box && (
            <rect
              x={Math.min(box.from[0], box.to[0])}
              y={Math.min(box.from[1], box.to[1])}
              width={Math.abs(box.to[0] - box.from[0])}
              height={Math.abs(box.to[1] - box.from[1])}
              fill="var(--accent)"
              fillOpacity={0.08}
              stroke="var(--accent)"
              strokeDasharray="4 3"
              strokeWidth={1 / view.k}
              className="pointer-events-none"
              data-export="skip"
            />
          )}
        </g>
      </svg>

      {editing && (
        <textarea
          autoFocus
          aria-label="Note text"
          rows={editing.text.split("\n").length}
          value={editing.text}
          onChange={(e) => setEditing({ ...editing, text: e.target.value })}
          onBlur={commitText}
          onKeyDown={(e) => {
            // Enter finishes, Shift+Enter starts a new line, Escape drops the change.
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              commitText();
            } else if (e.key === "Escape") setEditing(null);
          }}
          className="absolute min-w-32 resize-none overflow-hidden border border-dashed border-accent bg-panel/80 p-0 leading-[1.25] whitespace-pre text-fg outline-none"
          style={{
            left: view.x + editing.at[0] * view.k,
            top: view.y + editing.at[1] * view.k,
            fontSize: (editing.size ?? DEFAULT_TEXT_SIZE) * view.k,
            fieldSizing: "content",
          }}
        />
      )}

      {(hoverNet || p.placing || p.tool !== "select") && (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-line bg-panel/90 px-2 py-1 font-mono text-xs text-muted shadow-sm backdrop-blur">
          {p.placing
            ? "Click to place · Esc to cancel"
            : p.tool === "text"
              ? "Click where the text goes"
              : isShape(p.tool)
                ? "Drag to draw · Esc to cancel"
                : p.tool === "probe" && !hoverNet
                  ? "Click a wire: voltage · a part: current"
                  : p.tool === "wire" && !hoverNet
                    ? wireStart
                      ? "Click to add a corner · Esc to finish"
                      : "Click a pin or grid point to start a wire"
                    : `${hoverNet}${hoverV !== undefined ? ` · ${formatSI(hoverV, "V")}` : ""}`}
        </div>
      )}

      <div
        data-canvas-chrome
        className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-lg border border-line bg-panel/90 p-0.5 shadow-sm backdrop-blur"
      >
        {p.voltages && (
          <>
            <IconButton
              label="Colour wires by voltage"
              active={showVolts}
              onClick={() => setShowVolts(!showVolts)}
            >
              <Palette size={16} />
            </IconButton>
            <IconButton label="Show current flow" active={showFlow} onClick={() => setShowFlow(!showFlow)}>
              <Waves size={16} />
            </IconButton>
            <span className="mx-0.5 h-5 w-px bg-line" />
          </>
        )}
        <IconButton
          label="Zoom out"
          {...keyTip("zoomOut", "Zoom out", mac)}
          onClick={() => zoomAt(1 / 1.25, ...center())}
        >
          <ZoomOut size={16} />
        </IconButton>
        <span className="w-12 text-center font-mono text-xs text-muted tabular-nums">
          {Math.round(view.k * 100)}%
        </span>
        <IconButton
          label="Zoom in"
          {...keyTip("zoomIn", "Zoom in", mac)}
          onClick={() => zoomAt(1.25, ...center())}
        >
          <ZoomIn size={16} />
        </IconButton>
        <IconButton label="Fit to view" {...keyTip("fit", "Fit to view", mac)} onClick={fit}>
          <Maximize size={16} />
        </IconButton>
      </div>
    </div>
  );
}
