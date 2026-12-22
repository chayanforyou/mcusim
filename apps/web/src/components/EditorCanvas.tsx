"use client";

import type { ShownScreen as Screen } from "@/engine/runner";
import { Maximize, Palette, Waves, ZoomIn, ZoomOut } from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { wireFlows } from "@/editor/flow";
import {
  distToSegment,
  samePoint,
  GRID,
  pointKey,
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
import { apply, type Edit } from "@/editor/ops";
import {
  createNote,
  DEFAULT_TEXT_SIZE,
  handleAt,
  isDegenerate,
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
import { fitClear, type View } from "@/lib/fitView";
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
import {
  reshapeRun,
  runAt,
  selectedRun,
  wireRun,
  type Reshaped,
  type RunHandle,
  type WireRun,
} from "@/editor/wireRun";
import { handleNear, pieceAt, WireHandles } from "./WireHandles";
import { canvasTakesFocus, usesSpace } from "./shortcuts";
import { IconButton } from "./ui";
import { useOverlays } from "./useFlags";
import { shortcutsBlocked, useMac } from "./useKeys";

/** Editing tools; a note kind draws that kind of note. */
/** The probe tools: what each one tapped goes to the scope or to the logic analyzer. */
export type ProbeTool = "scopeProbe" | "logicProbe";
export type Tool = "select" | "wire" | ProbeTool | NoteKind;
/** What each probe tool measures, shown until the pointer is on a net. */
const PROBE_HINT: Record<ProbeTool, string> = {
  scopeProbe: "Click a wire: voltage · a part: current",
  logicProbe: "Click a wire or pin: logic level",
};
export const isProbe = (t: Tool): t is ProbeTool => Object.hasOwn(PROBE_HINT, t);
/** A press of a zoom button. */
export type ZoomStep = "in" | "out" | "fit";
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
 * the zoom buttons and the movable tool panels (ToolPanel.tsx), both marked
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
  /** Part in hand (from the palette), if any: every click places one until it is put away. */
  placing: Placing | null;
  /** True while the circuit runs: interactive parts are operated; nothing is selected or edited. */
  running: boolean;
  /** The run is paused: the current dots and turning motors stand still. */
  paused: boolean;
  /** Operate an interactive part: pointer down / up on it, or dragged by `drag` since (1 = full range). */
  onActuate(id: string, action: "down" | "up" | { drag: Pt }): void;
  /** Net voltages while running. */
  voltages: Record<string, number> | null;
  /** Terminal currents per part while running (into each pin). */
  currents: Record<string, number[]> | null;
  /** Character display contents per part while running. */
  screens?: Record<string, Screen>;
  /** Meter readings per part while running. */
  readings?: Record<string, number | null> | null;
  onEdit(edit: Edit): void;
  onSelect(selection: Selection): void;
  /** A part or a note was put on the canvas. */
  onPlaced(): void;
  /** A net was tapped with a probe tool, or a part with the scope's. */
  onProbe(key: ProbeKey, tool: ProbeTool): void;
  /** Markers of the probed signals (scope channels and logic channels). */
  markers?: ProbeMarker[];
  /** Space pressed and released without dragging the canvas (play / pause). */
  onSpaceTap?(): void;
  /** Set to the function behind the zoom buttons, which the toolbar has too. */
  zoomRef?: Ref<(step: ZoomStep) => void>;
}

type Gesture =
  | { mode: "none" }
  | { mode: "pan"; button: number }
  | { mode: "box"; from: Pt; to: Pt; add: boolean }
  | { mode: "drag"; selection: Selection; from: Pt; delta: Pt }
  | { mode: "reshape"; run: WireRun; handle: RunHandle; from: Pt; delta: Pt; result: Reshaped | null }
  | { mode: "pinch"; dist: number }
  | { mode: "actuate"; id: string; /** Where it was pressed. */ from: Pt }
  | { mode: "note"; kind: ShapeKind; from: Pt; to: Pt }
  | { mode: "resize"; note: Note; handle: number; to: Pt };

/** A text note being typed: a new one at `at`, or the note `id`. */
interface TextEdit {
  id?: string;
  at: Pt;
  size?: number;
  text: string;
}

/** A slider part (potentiometer, sensor) is dragged this far for its full range: in the drawing, and at least on screen. */
const SLIDER_SPAN = { world: 80, px: 120 };

const toggle = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

/**
 * Schematic editor canvas: pan/zoom, placing, moving, wiring and selection.
 * Holds only view state; every change to the document is one `Edit`.
 */
export function EditorCanvas(props: Props) {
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
  const onSpaceTap = useRef(props.onSpaceTap);
  useEffect(() => {
    onSpaceTap.current = props.onSpaceTap;
  });
  /** The interactive part held down, if any. */
  const heldPart = useRef<string | null>(null);
  const onActuate = useRef(props.onActuate);
  useEffect(() => {
    onActuate.current = props.onActuate;
  });
  /** Let go of the held part: whatever ends its gesture must do this, or a button stays pressed. */
  const releasePart = useCallback(() => {
    const id = heldPart.current;
    heldPart.current = null;
    if (id) onActuate.current(id, "up");
  }, []);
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
  /** The selected wire, when a wire is all that is selected: it shows handles. */
  const run = useMemo(
    () => (props.tool === "select" ? selectedRun(props.doc, props.selection) : undefined),
    [props.doc, props.selection, props.tool],
  );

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
    const reach = (part: Part): Pt[] =>
      bodyCorners(part).length
        ? []
        : [part.at, ...pinPositions(part)].flatMap(([x, y]): Pt[] => [
            [x - SYMBOL_REACH, y - SYMBOL_REACH],
            [x + SYMBOL_REACH, y + SYMBOL_REACH],
          ]);
    // A text note as wide as it is drawn: its width by character count is a third too much.
    const noteExtent = (note: Note): [Pt, Pt] => {
      const drawn =
        note.kind === "text" && el.querySelector<SVGTextElement>(`[data-note="${CSS.escape(note.id)}"]`);
      if (!drawn) return noteBounds(note);
      const { x, y, width, height } = drawn.getBBox();
      return [
        [x, y],
        [x + width, y + height],
      ];
    };
    const boxes = [
      ...props.doc.parts.map((part) => [...drawnCorners(part), ...reach(part)]),
      ...props.doc.wires.map((wire) => [wire.a, wire.b]),
      ...(props.doc.notes ?? []).map(noteExtent),
    ].map((pts) => {
      const [xs, ys] = [pts.map((q) => q[0]), pts.map((q) => q[1])];
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as const;
    });
    // Floating chrome over the canvas, measured where it is now (the tool panels can be moved).
    const chrome = [...(el.closest("main") ?? document).querySelectorAll(CHROME)].map((c) => {
      const b = c.getBoundingClientRect();
      return { left: b.left - r.left, top: b.top - r.top, right: b.right - r.left, bottom: b.bottom - r.top };
    });
    setView(fitClear(boxes, r.width, r.height, chrome, { margin: FIT.margin, minK: MIN_K, maxK: FIT.maxK }));
  }, [props.doc]);

  /** Zoom about the canvas's centre, or fit. */
  const zoom = useCallback(
    (step: ZoomStep) => {
      if (step === "fit") return fit();
      const r = svg.current!.getBoundingClientRect();
      zoomAt(step === "in" ? 1.25 : 1 / 1.25, r.width / 2, r.height / 2);
    },
    [fit, zoomAt],
  );
  useImperativeHandle(props.zoomRef, () => zoom, [zoom]);

  // Fit whenever a different document is opened (`p.opened` changes), before it is painted at the
  // old zoom; edits keep the user's view.
  const fitted = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (fitted.current === props.opened) return;
    fitted.current = props.opened;
    fit();
  }, [fit, props.opened]);
  // Runs after a closing dialog has handed focus back to its opener (unmount effects run first).
  useEffect(() => {
    if (canvasTakesFocus(document.activeElement)) svg.current?.focus({ preventScroll: true });
  }, [props.opened]);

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
  const [lastTool, setLastTool] = useState(props.tool);
  if (lastTool !== props.tool) {
    setLastTool(props.tool);
    setWireStart(null);
  }
  // Starting a run drops a drag under way: nothing is edited while it runs.
  const [wasRunning, setWasRunning] = useState(props.running);
  if (wasRunning !== props.running) {
    setWasRunning(props.running);
    if (props.running) setGesture({ mode: "none" });
  }

  const cancel = useCallback(() => {
    editRef.current = null;
    setEditingState(null);
    setWireStart(null);
    releasePart();
    setGesture({ mode: "none" });
  }, [releasePart]);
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
      else if (id === "fit" && !e.repeat) zoom("fit");
      else if (id === "zoomIn") zoom("in");
      else if (id === "zoomOut") zoom("out");
      else return;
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
  }, [cancel, zoom]);

  /** Snap to the grid, or to a nearby pin / wire end when drawing wires or labels. */
  const magnetic =
    props.tool === "wire" ||
    isProbe(props.tool) ||
    props.placing?.kind === "label" ||
    props.placing?.kind === "ground";
  const snapCursor = (world: Pt, magnet = magnetic): Pt => {
    if (!magnet) return snapPt(world);
    const targets = [
      ...props.doc.parts.flatMap(pinPositions),
      ...props.doc.wires.flatMap((wire) => [wire.a, wire.b]),
    ];
    let best: Pt | null = null;
    let bestD = MAGNET;
    for (const t of targets) {
      const d = Math.hypot(t[0] - world[0], t[1] - world[1]);
      if (d < bestD) [best, bestD] = [t, d];
    }
    return best ?? snapPt(world);
  };

  /** Part, wire or note under a point, by the rule in `pick` (shared by click and hover). */
  const itemUnder = (clientX: number, clientY: number, at: Pt): Selection => {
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
    const found = pick({
      under,
      parts: props.doc.parts,
      running: props.running,
      k: view.k,
      wireAt: (tol) => {
        let best: string | undefined;
        let bestD = tol;
        for (const wire of props.doc.wires) {
          const d = distToSegment(at, wire.a, wire.b);
          if (d <= bestD) [best, bestD] = [wire.id, d];
        }
        return best;
      },
      noteAt: (tol) => noteAt(props.doc.notes, at, tol)?.id,
    });
    // A wire is picked as a whole, up to its next connections; the piece hit comes first.
    return found.wires.length ? { ...found, wires: wireRun(props.doc, found.wires[0])!.ids } : found;
  };

  /**
   * What a probe tool measures at a point: the net there, or with the scope's on a two-pin part
   * its current (the logic analyzer has no currents).
   */
  const probeAt = (tool: ProbeTool, clientX: number, clientY: number, at: Pt): ProbeKey | null => {
    const near = snapCursor(at);
    const pinNet = props.conn.netAt.get(pointKey(near));
    const target = itemUnder(clientX, clientY, at);
    const part = props.doc.parts.find((part) => part.id === target.parts[0]);
    // A tap right on a pin probes that pin's net, even on a part.
    if (part && !(pinNet && pinPositions(part).some((q) => samePoint(q, near)))) {
      if (pinPositions(part).length === 2 && !PARTS[part.kind].netLabel)
        return tool === "scopeProbe" && !PARTS[part.kind].offCircuit ? `i:${part.id}` : null;
    }
    const wire = props.doc.wires.find((wire) => wire.id === target.wires[0]);
    const net =
      pinNet ?? (wire && props.conn.netAt.get(pointKey(wire.a))) ?? (part && props.conn.nets[part.id]?.[0]);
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
      parts: props.doc.parts
        .filter((part) =>
          [part.at, ...pinPositions(part), ...(part.kind === "label" ? bodyCorners(part) : [])].every(inside),
        )
        .map((part) => part.id),
      wires: props.doc.wires.filter((wire) => inside(wire.a) && inside(wire.b)).map((wire) => wire.id),
      notes: notesInBox(props.doc.notes, a, b),
    };
  };

  /** Finish typing a text note: add it, change it, or delete it if emptied. */
  const commitText = () => {
    const t = editRef.current;
    if (!t) return;
    setEditing(null);
    const old = props.doc.notes?.find((note) => note.id === t.id);
    if (old?.kind === "text") {
      if (!t.text.trim()) {
        props.onEdit({ type: "delete", selection: onlyNote(old.id) });
        props.onSelect(NOTHING);
      } else if (t.text !== old.text) props.onEdit({ type: "setNote", note: { ...old, text: t.text } });
    } else if (t.text.trim()) {
      const note = createNote(props.doc.notes, "text", t.at, t.at, t.text);
      props.onEdit({ type: "addNote", note });
      props.onSelect(onlyNote(note.id));
      props.onPlaced();
    }
  };

  /** Double-click a text note to edit it. */
  const onDoubleClick = (e: React.MouseEvent) => {
    if (props.tool !== "select" || props.placing) return;
    const id = itemUnder(e.clientX, e.clientY, toWorld(...local(e))).notes?.[0];
    const n = props.doc.notes?.find((q) => q.id === id);
    if (n?.kind === "text") setEditing({ id: n.id, at: n.at, size: n.size, text: n.text });
  };

  const placeWire = (end: Pt) => {
    if (!wireStart) return setWireStart(end);
    if (samePoint(end, wireStart)) return setWireStart(null);
    props.onEdit({ type: "addWires", segments: route(wireStart, end) });
    // Stop on an existing pin or wire, otherwise keep drawing from the end.
    const connects =
      props.conn.netAt.has(pointKey(end)) ||
      props.doc.wires.some((wire) => onSegmentInterior(end, wire.a, wire.b));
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
      releasePart();
      const [a, b] = [...pointers.current.values()];
      return setGesture({ mode: "pinch", dist: Math.hypot(a[0] - b[0], a[1] - b[1]) });
    }
    const touch = e.pointerType === "touch";
    if (e.button !== 0 || space.current) return setGesture({ mode: "pan", button: e.button });
    if (isShape(props.tool) && !props.placing) {
      const at = snapPt(toWorld(...local(e)));
      return setGesture({ mode: "note", kind: props.tool, from: at, to: at });
    }
    if (props.tool !== "select" || props.placing) return setGesture({ mode: "pan", button: 0 });

    const world = toWorld(...local(e));
    // A lone selected note's resize handles sit above everything else.
    const lone =
      props.selection.notes?.length === 1
        ? props.doc.notes?.find((note) => note.id === props.selection.notes![0])
        : undefined;
    const grip = lone ? handleAt(lone, world, (touch ? 14 : 8) / view.k) : -1;
    if (lone && grip >= 0) return setGesture({ mode: "resize", note: lone, handle: grip, to: snapPt(world) });
    // So do the handles of a selected wire.
    const reshape = (run: WireRun, handle: RunHandle) =>
      setGesture({ mode: "reshape", run, handle, from: snapPt(world), delta: [0, 0], result: null });
    const held = run && !e.shiftKey ? handleNear(run, world, (touch ? 14 : 7) / view.k) : undefined;
    if (run && held) return reshape(run, held);
    const target = itemUnder(e.clientX, e.clientY, world);
    if (props.running) {
      const [id] = target.parts;
      if (!id) return setGesture({ mode: "pan", button: 0 });
      heldPart.current = id;
      props.onActuate(id, "down");
      return setGesture({ mode: "actuate", id, from: world });
    }
    if (isEmpty(target)) {
      return setGesture(
        touch ? { mode: "pan", button: 0 } : { mode: "box", from: world, to: world, add: e.shiftKey },
      );
    }
    if (e.shiftKey) {
      props.onSelect({
        parts: target.parts.reduce(toggle, props.selection.parts),
        wires: target.wires.reduce(toggle, props.selection.wires),
        notes: (target.notes ?? []).reduce(toggle, props.selection.notes ?? []),
      });
      return setGesture({ mode: "none" });
    }
    const already = [
      ...target.parts.map((id) => props.selection.parts.includes(id)),
      ...target.wires.map((id) => props.selection.wires.includes(id)),
      ...(target.notes ?? []).map((id) => !!props.selection.notes?.includes(id)),
    ].every(Boolean);
    const selection = already ? props.selection : target;
    if (!already) props.onSelect(target);
    // A wire by itself is dragged piece by piece; with other things it moves along with them.
    const wire = selectedRun(props.doc, selection);
    if (wire) return reshape(wire, { kind: "piece", index: pieceAt(wire, world) });
    setGesture({ mode: "drag", selection, from: snapPt(world), delta: [0, 0] });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = local(e);
    const world = toWorld(...s);
    // Keep the old point while the snapped cursor stays put: no re-render per pixel.
    const at = snapCursor(world);
    setCursor((c) => (c && c[0] === at[0] && c[1] === at[1] ? c : at));
    if (pointers.current.size === 0) {
      const next = e.pointerType === "touch" ? null : hoverKey(itemUnder(e.clientX, e.clientY, world));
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
    } else if (gesture.mode === "reshape" && travel.current > TAP_SLOP) {
      const { run, handle } = gesture;
      const isEnd = handle.kind === "point" && [0, run.points.length - 1].includes(handle.index);
      // A dragged end snaps to pins and wires.
      const from = isEnd ? run.points[handle.index] : gesture.from;
      const now = snapCursor(world, isEnd);
      const delta: Pt = [now[0] - from[0], now[1] - from[1]];
      if (samePoint(delta, gesture.delta)) return;
      // Where the wire cannot go (it would join another net) it waits at the last good place.
      const result = reshapeRun(props.doc, run, handle, delta);
      if (result) setGesture({ ...gesture, delta, result });
    } else if (gesture.mode === "note" || gesture.mode === "resize") {
      const to = snapPt(world);
      if (!samePoint(to, gesture.to)) setGesture({ ...gesture, to });
    } else if (gesture.mode === "actuate") {
      const full = Math.max(SLIDER_SPAN.world, SLIDER_SPAN.px / view.k);
      const [x, y] = gesture.from;
      props.onActuate(gesture.id, { drag: [(world[0] - x) / full, (world[1] - y) / full] });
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
      releasePart();
    } else if (gesture.mode === "drag") {
      if (!wasTap) props.onEdit({ type: "move", selection: gesture.selection, delta: gesture.delta });
    } else if (gesture.mode === "reshape") {
      const { run, handle, delta, result } = gesture;
      if (result && !wasTap && !samePoint(delta, [0, 0])) {
        props.onEdit({ type: "reshapeWire", id: run.ids[0], handle, delta });
        props.onSelect({ parts: [], wires: runAt(result.schematic, result.at)?.ids ?? [] });
      }
    } else if (gesture.mode === "note") {
      const note = createNote(props.doc.notes, gesture.kind, gesture.from, snapPt(world));
      if (!isDegenerate(note)) {
        props.onEdit({ type: "addNote", note });
        props.onSelect(onlyNote(note.id));
        props.onPlaced();
      }
    } else if (gesture.mode === "resize") {
      const note = resizeNote(gesture.note, gesture.handle, snapPt(world));
      if (!wasTap && !isDegenerate(note)) props.onEdit({ type: "setNote", note });
    } else if (gesture.mode === "box") {
      if (wasTap) {
        if (!gesture.add) props.onSelect(NOTHING);
      } else {
        const boxed = inBox(gesture.from, world);
        props.onSelect(
          gesture.add
            ? {
                parts: [...new Set([...props.selection.parts, ...boxed.parts])],
                wires: [...new Set([...props.selection.wires, ...boxed.wires])],
                notes: [...new Set([...(props.selection.notes ?? []), ...(boxed.notes ?? [])])],
              }
            : boxed,
        );
      }
    } else if (gesture.mode === "pan" && wasTap) {
      if (gesture.button === 2) cancel();
      else if (gesture.button === 0 && props.placing) {
        const { kind } = props.placing;
        const at = snapCursor(world);
        // A double click must not stack two of them on one spot.
        if (!props.doc.parts.some((part) => part.kind === kind && samePoint(part.at, at))) {
          props.onEdit({ type: "addPart", ...props.placing, at });
          props.onPlaced();
        }
      } else if (gesture.button === 0 && props.tool === "text") {
        setEditing({ at: snapPt(world), text: "" });
      } else if (gesture.button === 0 && props.tool === "wire") {
        placeWire(snapCursor(world));
      } else if (gesture.button === 0 && isProbe(props.tool)) {
        const target = probeAt(props.tool, e.clientX, e.clientY, world);
        if (target) props.onProbe(target, props.tool);
      } else if (gesture.button === 0 && !props.running) {
        props.onSelect(itemUnder(e.clientX, e.clientY, world));
      }
    }
    if (pointers.current.size === 0) setGesture({ mode: "none" });
  };

  const onDrop = (e: React.DragEvent) => {
    const data = e.dataTransfer.getData(PART_MIME);
    if (!data || props.running) return;
    e.preventDefault();
    const placing = JSON.parse(data) as Placing;
    props.onEdit({ type: "addPart", ...placing, at: snapPt(toWorld(...local(e))) });
  };

  // While dragging, show the circuit as dropping it here would leave it.
  const sel = props.selection;
  const drag = gesture.mode === "drag" ? gesture : null;
  const [dx, dy] = drag?.delta ?? [0, 0];
  const dragged = drag?.selection;
  const reshaped = gesture.mode === "reshape" ? gesture.result : null;
  const shown = useMemo(
    () =>
      reshaped?.schematic ??
      (dragged ? apply(props.doc, { type: "move", selection: dragged, delta: [dx, dy] }) : props.doc),
    [props.doc, reshaped, dragged, dx, dy],
  );
  const shownRun = reshaped ? runAt(reshaped.schematic, reshaped.at) : run;
  // Wires keep the net (and so the tint) they had before the drag.
  const wireNet = useMemo(
    () => new Map(props.doc.wires.map((wire) => [wire.id, props.conn.netAt.get(pointKey(wire.a))])),
    [props.doc.wires, props.conn],
  );

  const resizing = gesture.mode === "resize" ? gesture : null;
  const notes = (shown.notes ?? [])
    .filter((note) => note.id !== editing?.id)
    .map((note) => (resizing?.note.id === note.id ? resizeNote(note, resizing.handle, resizing.to) : note));
  const draft = gesture.mode === "note" ? createNote(notes, gesture.kind, gesture.from, gesture.to) : null;

  const hoverNet = cursor ? props.conn.netAt.get(pointKey(cursor)) : undefined;
  const voltageOf = (net: string) => (net === "gnd" ? 0 : props.voltages?.[net]);

  // Live overlays: wire tint by voltage (relative to the largest), dots for current.
  // Shared with the Simulation panel's Animate toggles, and remembered.
  const [overlays, setOverlay] = useOverlays();
  const [showVolts, showFlow] = [overlays.volts, overlays.flow];
  const setShowVolts = (on: boolean) => setOverlay("volts", on);
  const setShowFlow = (on: boolean) => setOverlay("flow", on);
  const vmax = props.voltages ? Math.max(...Object.values(props.voltages).map(Math.abs), 1e-3) : 1;
  const voltTint = (v: number | undefined) => {
    if (v === undefined || !Number.isFinite(v)) return null;
    const pct = Math.round(Math.min(1, Math.abs(v) / vmax) * 85);
    return `color-mix(in oklab, var(${v >= 0 ? "--volt-pos" : "--volt-neg"}) ${pct}%, var(--wire))`;
  };
  const flows = useMemo(
    () => (showFlow && props.currents && !drag && !reshaped ? wireFlows(props.doc, props.currents) : null),
    [showFlow, props.currents, props.doc, drag, reshaped],
  );
  const hoverV = hoverNet !== undefined ? voltageOf(hoverNet) : undefined;
  const ghost: Part | null =
    props.placing && cursor
      ? {
          id: "",
          kind: props.placing.kind,
          at: cursor,
          rot: props.placing.rot ?? 0,
          flip: props.placing.flip,
          params: defaultParams(props.placing.kind),
          text: "net",
          model: props.placing.model ?? PARTS[props.placing.kind].types?.[0].name,
        }
      : null;
  const box = gesture.mode === "box" && moving ? gesture : null;
  const hovered = hoverShows({
    running: props.running,
    tool: props.tool,
    placing: !!props.placing,
    gesture: gesture.mode,
    spaceHeld,
  })
    ? hover
    : null;
  const hoveredRun = hovered?.startsWith("w:") ? wireRun(props.doc, hovered.slice(2)) : undefined;
  const markedWires = [...(reshaped ? (shownRun?.ids ?? []) : sel.wires), ...(hoveredRun?.ids ?? [])];
  const markedNotes = [...(sel.notes ?? []), ...(hovered?.startsWith("n:") ? [hovered.slice(2)] : [])];

  return (
    <div className="relative h-full w-full overflow-hidden">
      <svg
        ref={svg}
        role="application"
        aria-label="Schematic editor"
        data-testid="canvas"
        data-zoom={Math.round(view.k * 100)}
        // Focusable from script only (not in the Tab order): an opened document lands here.
        tabIndex={-1}
        className={`h-full w-full touch-none select-none outline-none ${props.tool !== "select" || props.placing ? "cursor-crosshair" : ""} ${gesture.mode === "pan" && moving ? "cursor-grabbing" : ""} ${spaceHeld ? (gesture.mode === "pan" ? "cursor-grabbing! **:cursor-grabbing!" : "cursor-grab! **:cursor-grab!") : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => {
          setCursor(null);
          setHover(null);
        }}
        onContextMenu={(e) => e.preventDefault()}
        onDragOver={(e) => !props.running && e.dataTransfer.types.includes(PART_MIME) && e.preventDefault()}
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
          {shown.wires.map((wire) => {
            const selected = markedWires.includes(wire.id);
            const tint = showVolts && !selected ? voltTint(voltageOf(wireNet.get(wire.id) ?? "")) : null;
            return (
              <WireLine key={wire.id} id={wire.id} a={wire.a} b={wire.b} marked={selected} tint={tint} />
            );
          })}
          {flows && <CurrentFlow flows={flows} moving={!props.paused} />}
          {!drag &&
            !reshaped &&
            props.conn.junctions.map(([x, y]) => (
              <circle key={`${x},${y}`} cx={x} cy={y} r={3.5} fill="var(--wire)" />
            ))}
          {shown.parts.map((part) => (
            <PartView
              key={part.id}
              part={part}
              state={{
                currents: props.currents?.[part.id],
                screen: props.screens?.[part.id],
                reading: props.readings ? (props.readings[part.id] ?? null) : undefined,
                paused: props.paused,
              }}
              loose={props.conn.loose[part.id]}
              // Selected or hovered: the whole part (net labels too) in --selected.
              selected={sel.parts.includes(part.id) || hovered === `p:${part.id}`}
              className={`text-[var(--part)] ${props.running && !PARTS[part.kind].interactive ? "" : "cursor-pointer"}`}
            />
          ))}
          {props.markers && <ProbeMarkers markers={props.markers} />}
          <NoteSelection notes={notes.filter((note) => sel.notes?.includes(note.id))} k={view.k} />
          {shownRun && <WireHandles run={shownRun} k={view.k} />}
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
          {props.tool === "wire" && cursor && (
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

      {(hoverNet || props.placing || props.tool !== "select") && (
        <div className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-line bg-panel/90 px-2 py-1 font-mono text-xs text-muted shadow-sm backdrop-blur">
          {props.placing
            ? "Click to place · Esc to finish"
            : props.tool === "text"
              ? "Click where the text goes"
              : isShape(props.tool)
                ? "Drag to draw · Esc to cancel"
                : isProbe(props.tool) && !hoverNet
                  ? PROBE_HINT[props.tool]
                  : props.tool === "wire" && !hoverNet
                    ? wireStart
                      ? "Click to add a corner · Esc to finish"
                      : "Click a pin or grid point to start a wire"
                    : `${hoverNet}${hoverV !== undefined ? ` · ${formatSI(hoverV, "V")}` : ""}`}
        </div>
      )}

      <div
        data-canvas-chrome
        // Zoom sits in the toolbar where that has room; only the live overlays stay here then.
        className={`${props.voltages ? "" : "roomy:hidden"} absolute right-3 bottom-3 flex items-center gap-0.5 rounded-lg border border-line bg-panel/90 p-0.5 shadow-sm backdrop-blur`}
      >
        {props.voltages && (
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
            <span className="mx-0.5 h-5 w-px bg-line roomy:hidden" />
          </>
        )}
        <div className="flex items-center gap-0.5 roomy:hidden">
          <IconButton label="Zoom out" {...keyTip("zoomOut", "Zoom out", mac)} onClick={() => zoom("out")}>
            <ZoomOut size={16} />
          </IconButton>
          <span className="w-12 text-center font-mono text-xs text-muted tabular-nums">
            {Math.round(view.k * 100)}%
          </span>
          <IconButton label="Zoom in" {...keyTip("zoomIn", "Zoom in", mac)} onClick={() => zoom("in")}>
            <ZoomIn size={16} />
          </IconButton>
          <IconButton label="Fit to view" {...keyTip("fit", "Fit to view", mac)} onClick={fit}>
            <Maximize size={16} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
