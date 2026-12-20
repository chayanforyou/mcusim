/**
 * Document edits as a pure reducer. Every user action becomes one `Edit`, so
 * undo/redo (history.ts) and autosave work on whole snapshots.
 */
import { defaultParams, ownParams, PARTS, type PartKind } from "@/parts/registry";
import { add, eq, key, onSegmentInterior, rotate, route, snap, type Pt, type Rot } from "./geometry";
import { nextId } from "./ids";
import type {
  LogicSettings,
  Note,
  Part,
  Schematic,
  ScopeSettings,
  Selection,
  SimSettings,
  Wire,
} from "./model";
import { connectivity, pinPositions } from "./netlist";
import { moveNote, nextNoteId } from "./notes";
import { cleanWires } from "./wires";

export { nextId };

/** Parts, wires and notes copied to the clipboard. */
export interface Clip {
  parts: Part[];
  wires: Wire[];
  notes?: Note[];
}

export type Edit =
  | { type: "addPart"; kind: PartKind; at: Pt; model?: string; rot?: Rot }
  | { type: "move"; selection: Selection; delta: Pt }
  | { type: "rotate"; selection: Selection }
  | { type: "addWires"; segments: [Pt, Pt][] }
  | { type: "delete"; selection: Selection }
  | { type: "paste"; clip: Clip; delta: Pt }
  | { type: "setParam"; id: string; key: string; value: number }
  | { type: "setText"; id: string; text: string }
  /** Pick a model (or subcircuit, with its ports); clears model parameter overrides. */
  | { type: "setModel"; id: string; model: string; ports?: string[] }
  /** Drop a model parameter override. */
  | { type: "clearParam"; id: string; key: string }
  /** Replace the document's SPICE library text. */
  | { type: "setLibrary"; spice: string }
  /** Replace the simulation settings (an empty object returns them all to automatic). */
  | { type: "setSim"; sim: SimSettings }
  /** Replace the dock scope's or logic analyzer's settings (empty: back to automatic). */
  | { type: "setScopeSettings"; settings: ScopeSettings }
  | { type: "setLogicSettings"; settings: LogicSettings }
  | { type: "renamePart"; id: string; newId: string }
  | { type: "setName"; name: string }
  | { type: "addNote"; note: Note }
  /** Replace the note with the same id (text, colour, size, a resize). */
  | { type: "setNote"; note: Note }
  | { type: "load"; schematic: Schematic };

/** True if `newId` is a valid, unused part id. */
export function canRename(s: Schematic, id: string, newId: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(newId) && !s.parts.some((p) => p.id === newId && p.id !== id);
}

const mapPart = (s: Schematic, id: string, f: (p: Part) => Part): Schematic => ({
  ...s,
  parts: s.parts.map((p) => (p.id === id ? f(p) : p)),
});

const allPins = (parts: Part[]) => parts.flatMap(pinPositions);
const isOrthogonal = (a: Pt, b: Pt) => a[0] === b[0] || a[1] === b[1];
/** Single-pin parts (ground, net label) ride along when their pin point moves. */
const isTag = (p: Part) => PARTS[p.kind].ground === true || PARTS[p.kind].netLabel === true;

/** Positive-length collinear overlap between two orthogonal segments. */
function overlaps([a, b]: [Pt, Pt], [c, d]: [Pt, Pt]): boolean {
  const h = a[1] === b[1];
  if (h !== (c[1] === d[1]) || (h ? a[1] !== c[1] : a[0] !== c[0])) return false;
  const i = h ? 0 : 1;
  const lo = Math.max(Math.min(a[i], b[i]), Math.min(c[i], d[i]));
  const hi = Math.min(Math.max(a[i], b[i]), Math.max(c[i], d[i]));
  return hi > lo;
}

/**
 * Orthogonal path from `a` to `b` (straight if aligned, else an L with either
 * corner) that makes no new connection: it passes no `points` (other nets'
 * pins and wire ends, moved part bodies), its corner lands on none of the
 * `others` (other nets' wires), and it runs along none of them. Undefined if
 * every option would.
 */
function reroute(a: Pt, b: Pt, points: Pt[], others: [Pt, Pt][]): [Pt, Pt][] | undefined {
  const options = isOrthogonal(a, b) ? [route(a, b)] : [route(a, b), route(a, b, true)];
  const clear = (legs: [Pt, Pt][]) => {
    const corners = legs.slice(1).map(([x]) => x);
    return legs.every(
      (leg) =>
        points.every((p) => !onSegmentInterior(p, leg[0], leg[1]) && !corners.some((c) => eq(c, p))) &&
        others.every((o) => !overlaps(leg, o) && !corners.some((c) => onSegmentInterior(c, o[0], o[1]))),
    );
  };
  return options.find(clear);
}

/** Hands out fresh wire ids. */
const wireIds = (wires: Wire[]) => {
  const taken = wires.map((w) => w.id);
  return () => {
    const id = nextId("w", taken);
    taken.push(id);
    return id;
  };
};

/** The selected parts and wires as a clipboard. */
export function copy(s: Schematic, sel: Selection): Clip {
  return {
    parts: s.parts.filter((p) => sel.parts.includes(p.id)),
    wires: s.wires.filter((w) => sel.wires.includes(w.id)),
    ...(sel.notes?.length ? { notes: (s.notes ?? []).filter((n) => sel.notes!.includes(n.id)) } : {}),
  };
}

/** Paste `clip` shifted by `delta` with fresh ids; also returns what to select. */
export function paste(s: Schematic, clip: Clip, delta: Pt): { schematic: Schematic; selection: Selection } {
  const partIds = s.parts.map((p) => p.id);
  const parts = clip.parts.map((p) => {
    const id = nextId(PARTS[p.kind].prefix, partIds);
    partIds.push(id);
    return { ...p, id, at: add(p.at, delta) };
  });
  const newWireId = wireIds(s.wires);
  const added = clip.wires.map((w) => ({ id: newWireId(), a: add(w.a, delta), b: add(w.b, delta) }));
  const next = [...s.parts, ...parts];
  const wires = cleanWires([...s.wires, ...added], allPins(next));
  const old = new Set(s.wires.map((w) => w.id));
  const notes = [...(s.notes ?? [])];
  for (const n of clip.notes ?? []) notes.push({ ...moveNote(n, delta), id: nextNoteId(notes) });
  const pastedNotes = notes.slice(s.notes?.length ?? 0).map((n) => n.id);
  return {
    schematic: { ...s, parts: next, wires, ...(notes.length ? { notes } : {}) },
    selection: {
      parts: parts.map((p) => p.id),
      wires: wires.filter((w) => !old.has(w.id)).map((w) => w.id),
      ...(pastedNotes.length ? { notes: pastedNotes } : {}),
    },
  };
}

/** `s` with the selected notes moved by `delta`. */
function moveNotes(s: Schematic, sel: Selection, delta: Pt): Schematic {
  if (!sel.notes?.length || !s.notes) return s;
  return { ...s, notes: s.notes.map((n) => (sel.notes!.includes(n.id) ? moveNote(n, delta) : n)) };
}

/** `s` with its notes replaced by `notes` (the field is left out when there are none). */
function withNotes(s: Schematic, notes: Note[]): Schematic {
  const next: Schematic = { ...s, notes };
  if (notes.length === 0) delete next.notes;
  return next;
}

/**
 * Apply a point map `f` (a translation or a quarter turn) to the selection.
 * Wires attached to moved points follow, re-routed as an L where needed, and
 * grounds / labels sitting on moved points come along.
 */
function transform(s: Schematic, sel: Selection, f: (p: Pt) => Pt, turns: 0 | 1): Schematic {
  const selParts = new Set(sel.parts.filter((id) => s.parts.some((p) => p.id === id)));
  const selWires = new Set(sel.wires.filter((id) => s.wires.some((w) => w.id === id)));
  const moved = new Map<string, Pt>();
  for (const p of s.parts) if (selParts.has(p.id)) pinPositions(p).forEach((q) => moved.set(key(q), f(q)));
  for (const w of s.wires) if (selWires.has(w.id)) [w.a, w.b].forEach((q) => moved.set(key(q), f(q)));
  for (const p of s.parts) if (isTag(p) && moved.has(key(p.at))) selParts.add(p.id);
  if (selParts.size === 0 && selWires.size === 0) return s;

  const parts = s.parts.map((p) =>
    selParts.has(p.id) ? { ...p, at: f(p.at), rot: ((p.rot + turns) % 4) as Rot } : p,
  );
  // Where things will be, and on which net they were, so a re-route can
  // avoid making a connection to a different net.
  const netAt = connectivity(s).netAt;
  const netOf = (p: Pt) => netAt.get(key(p));
  const place = (p: Pt) => moved.get(key(p)) ?? p;
  const placed = s.wires.map((w): [Pt, Pt] =>
    selWires.has(w.id) ? [f(w.a), f(w.b)] : [place(w.a), place(w.b)],
  );
  const pins = s.parts.flatMap((p) =>
    pinPositions(p).map((q) => ({ at: selParts.has(p.id) ? f(q) : q, net: netOf(q) })),
  );
  const bodies = parts.filter((p) => selParts.has(p.id) && !isTag(p)).map((p) => p.at);
  const newWireId = wireIds(s.wires);
  const touched = new Set<string>();
  const wires = s.wires.flatMap((w, i): Wire[] => {
    if (selWires.has(w.id)) return [{ ...w, a: f(w.a), b: f(w.b) }];
    const [a, b] = placed[i];
    if (a === w.a && b === w.b) return [w];
    const net = netOf(w.a);
    const foreign = placed.filter((_, j) => j !== i && netOf(s.wires[j].a) !== net);
    const points = [
      ...bodies,
      ...pins.filter((p) => p.net !== net).map((p) => p.at),
      ...foreign.flat().filter((p) => !eq(p, a) && !eq(p, b)),
    ];
    // A moved end must not land on another net's wire.
    const lands = (n: Pt) => foreign.every(([x, y]) => !eq(x, n) && !eq(y, n) && !onSegmentInterior(n, x, y));
    const movedEnds = [a !== w.a ? a : null, b !== w.b ? b : null].filter((p): p is Pt => p !== null);
    const legs = movedEnds.every(lands) ? reroute(a, b, points, foreign) : undefined;
    // No clean path: leave this wire where it was (the pin shows as open).
    if (!legs) return [w];
    return legs.map(([x, y], k) => {
      touched.add(key(x)).add(key(y));
      return { id: k === 0 ? w.id : newWireId(), a: x, b: y };
    });
  });
  return { ...s, parts, wires: cleanWires(wires, allPins(parts), touched) };
}

/** Centre to rotate a selection about: a lone part's origin, else its snapped bounding-box centre. */
function pivot(s: Schematic, sel: Selection): Pt {
  const parts = s.parts.filter((p) => sel.parts.includes(p.id));
  const wires = s.wires.filter((w) => sel.wires.includes(w.id));
  if (parts.length === 1 && wires.length === 0) return parts[0].at;
  const pts = [...parts.flatMap((p) => [p.at, ...pinPositions(p)]), ...wires.flatMap((w) => [w.a, w.b])];
  if (pts.length === 0) return [0, 0];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [snap((Math.min(...xs) + Math.max(...xs)) / 2), snap((Math.min(...ys) + Math.max(...ys)) / 2)];
}

export function apply(s: Schematic, e: Edit): Schematic {
  switch (e.type) {
    case "addPart": {
      const def = PARTS[e.kind];
      const part: Part = {
        id: nextId(
          def.prefix,
          s.parts.map((p) => p.id),
        ),
        kind: e.kind,
        at: e.at,
        rot: e.rot ?? 0,
        params: defaultParams(e.kind),
        ...(def.netLabel
          ? {
              text: nextId(
                "net",
                s.parts.map((p) => p.text ?? ""),
              ),
            }
          : {}),
        ...(def.text ? { text: def.text.default } : {}),
        ...(e.model ? { model: e.model } : def.types ? { model: def.types[0].name } : {}),
      };
      return { ...s, parts: [...s.parts, part] };
    }
    case "move":
      if (e.delta[0] === 0 && e.delta[1] === 0) return s;
      return moveNotes(
        transform(s, e.selection, (p) => add(p, e.delta), 0),
        e.selection,
        e.delta,
      );
    case "rotate": {
      const c = pivot(s, e.selection);
      return transform(s, e.selection, (p) => add(c, rotate([p[0] - c[0], p[1] - c[1]], 1)), 1);
    }
    case "addWires": {
      const newWireId = wireIds(s.wires);
      const added = e.segments.filter(([a, b]) => !eq(a, b)).map(([a, b]) => ({ id: newWireId(), a, b }));
      if (added.length === 0) return s;
      return { ...s, wires: cleanWires([...s.wires, ...added], allPins(s.parts)) };
    }
    case "delete": {
      const rest = {
        ...s,
        parts: s.parts.filter((p) => !e.selection.parts.includes(p.id)),
        wires: s.wires.filter((w) => !e.selection.wires.includes(w.id)),
      };
      const notes = s.notes?.filter((n) => !e.selection.notes?.includes(n.id));
      return notes ? withNotes(rest, notes) : rest;
    }
    case "paste":
      return paste(s, e.clip, e.delta).schematic;
    case "setParam":
      return mapPart(s, e.id, (p) => ({ ...p, params: { ...p.params, [e.key]: e.value } }));
    case "setText":
      return mapPart(s, e.id, (p) => ({ ...p, text: e.text }));
    case "setModel":
      return mapPart(s, e.id, (p) => ({
        ...p,
        model: e.model,
        params: PARTS[p.kind].family ? ownParams(p) : p.params,
        ...(e.ports ? { ports: e.ports } : {}),
      }));
    case "clearParam":
      return mapPart(s, e.id, (p) => {
        const params = { ...p.params };
        delete params[e.key];
        return { ...p, params };
      });
    case "setLibrary": {
      const next: Schematic = { ...s, spice: e.spice };
      if (!e.spice.trim()) delete next.spice;
      return next;
    }
    case "setSim": {
      const next: Schematic = { ...s, sim: e.sim };
      if (Object.keys(e.sim).length === 0) delete next.sim;
      return next;
    }
    case "setScopeSettings":
    case "setLogicSettings": {
      const key = e.type === "setScopeSettings" ? "scopeSettings" : "logicSettings";
      const next: Schematic = { ...s, [key]: e.settings };
      if (Object.keys(e.settings).length === 0) delete next[key];
      return next;
    }
    case "renamePart": {
      if (!canRename(s, e.id, e.newId)) return s;
      const renamed = mapPart(s, e.id, (p) => ({ ...p, id: e.newId }));
      const layout = s.panels?.[e.id];
      if (!layout) return renamed;
      const panels = { ...s.panels, [e.newId]: layout };
      delete panels[e.id];
      return { ...renamed, panels };
    }
    case "setName":
      return { ...s, name: e.name };
    case "addNote":
      if (s.notes?.some((n) => n.id === e.note.id)) return s;
      return withNotes(s, [...(s.notes ?? []), e.note]);
    case "setNote":
      if (!s.notes?.some((n) => n.id === e.note.id)) return s;
      return withNotes(
        s,
        s.notes.map((n) => (n.id === e.note.id ? e.note : n)),
      );
    case "load":
      return e.schematic;
  }
}
