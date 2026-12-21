/**
 * Document edits as a pure reducer. Every user action becomes one `Edit`, so
 * undo/redo (history.ts) and autosave work on whole snapshots.
 */
import { defaultParams, ownParams, PARTS, type PartKind } from "@/parts/registry";
import { add, eq, key, onSegmentInterior, rotate, snapPt, type Pt, type Rot } from "./geometry";
import { flipped, mirrored, turned, type FlipAxis, type Quarters } from "./orient";
import { nextId } from "./ids";
import type {
  ProbeSet,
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
import { followProbes, renameInProbes, withProbes } from "./probeRefs";
import { routeClear, type Seg } from "./router";
import { reshapeRun, wireRun, type RunHandle } from "./wireRun";
import { cleanWires } from "./wires";

export { nextId };

/** Parts, wires and notes copied to the clipboard. */
export interface Clip {
  parts: Part[];
  wires: Wire[];
  notes?: Note[];
}

export type Edit =
  | { type: "addPart"; kind: PartKind; at: Pt; model?: string; rot?: Rot; flip?: boolean }
  | { type: "move"; selection: Selection; delta: Pt }
  /** A quarter turn, clockwise unless `by` is −1. */
  | { type: "rotate"; selection: Selection; by?: Quarters }
  | { type: "flip"; selection: Selection; axis: FlipAxis }
  /** Move a handle of the wire run that wire `id` belongs to (wireRun.ts). */
  | { type: "reshapeWire"; id: string; handle: RunHandle; delta: Pt }
  | { type: "addWires"; segments: [Pt, Pt][] }
  | { type: "delete"; selection: Selection }
  | { type: "paste"; clip: Clip; delta: Pt }
  | { type: "setParam"; id: string; key: string; value: number }
  | { type: "setText"; id: string; text: string }
  /** Pick a model (or subcircuit, with its ports); clears model parameter overrides. */
  | { type: "setModel"; id: string; model: string; ports?: string[] }
  /** Turn a part into another of its `variants`; the settings of the old kind are kept for a way back. */
  | { type: "setKind"; id: string; kind: PartKind }
  /** Drop a model parameter override. */
  | { type: "clearParam"; id: string; key: string }
  /** Replace the document's SPICE library text. */
  | { type: "setLibrary"; spice: string }
  /** Replace the simulation settings (an empty object returns them all to automatic). */
  | { type: "setSim"; sim: SimSettings }
  /** Replace the dock scope's or logic analyzer's settings (empty: back to automatic). */
  | { type: "setScopeSettings"; settings: ScopeSettings }
  | { type: "setLogicSettings"; settings: LogicSettings }
  /** Replace the scope's, the logic analyzer's or the Serial tab's probes. */
  | { type: "setProbes"; probes: ProbeSet }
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
/** Single-pin parts (ground, net label) ride along when their pin point moves. */
const isTag = (p: Part) => PARTS[p.kind].ground === true || PARTS[p.kind].netLabel === true;

/** The box around a part's pins, as a list: empty for a part with fewer than two. */
function pinBox(p: Part): Seg[] {
  const pins = pinPositions(p);
  if (pins.length < 2) return [];
  const [xs, ys] = [pins.map((q) => q[0]), pins.map((q) => q[1])];
  return [
    [
      [Math.min(...xs), Math.min(...ys)],
      [Math.max(...xs), Math.max(...ys)],
    ],
  ];
}

/** `w` cut at each of the `points` on its interior; the first piece keeps the id. */
function splitWire(w: Wire, points: Pt[], newId: () => string): Wire[] {
  const along = ([x, y]: Pt) => Math.abs(x - w.a[0]) + Math.abs(y - w.a[1]);
  const cuts = points.filter((p) => onSegmentInterior(p, w.a, w.b)).sort((p, q) => along(p) - along(q));
  const stops = [w.a, ...cuts.filter((p, i) => i === 0 || !eq(p, cuts[i - 1])), w.b];
  return stops.slice(1).map((b, i) => ({ id: i === 0 ? w.id : newId(), a: stops[i], b }));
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

/** `wires` without a joint at `at`: the wires that met there run between their other ends instead. */
function dissolve(wires: Wire[], at: Pt, meets: (w: Wire) => boolean): Wire[] {
  const met = wires.filter((w) => meets(w) && (eq(w.a, at) || eq(w.b, at)));
  if (met.length < 2) return wires;
  const [hub, ...ends] = met.map((w) => (eq(w.a, at) ? w.b : w.a));
  return [
    ...wires.filter((w) => !met.includes(w)),
    ...ends.map((b, i) => ({ id: met[i + 1].id, a: hub, b })),
  ];
}

/**
 * Apply a point map `f` (a translation, a quarter turn or a flip) to the selection,
 * and `face` to the way its parts face.
 * Whatever the moved parts were connected to stays connected: attached wires
 * follow (re-routed around other nets), grounds / labels on moved points come
 * along, and a pin or wire that leaves another part's pin gets a wire back to it. A
 * wire of the part's own nets steps aside for its other pins, so that a move
 * never shorts the part.
 */
function transform(s: Schematic, sel: Selection, f: (p: Pt) => Pt, face = (p: Part) => p): Schematic {
  const selParts = new Set(sel.parts.filter((id) => s.parts.some((p) => p.id === id)));
  const selWires = new Set(sel.wires.filter((id) => s.wires.some((w) => w.id === id)));
  if (selParts.size === 0 && selWires.size === 0) return s;

  const movedPins = allPins(s.parts.filter((p) => selParts.has(p.id)));
  const stays = new Set(allPins(s.parts.filter((p) => !selParts.has(p.id) && !isTag(p))).map(key));
  // Pins and selected wire ends leaving another part's pin: the wires there stay with that part, a new one bridges the gap.
  const shared = new Map<string, Pt>();
  const moved = new Map<string, Pt>();
  const wireEnds = s.wires.filter((w) => selWires.has(w.id)).flatMap((w) => [w.a, w.b]);
  for (const q of [...movedPins, ...wireEnds]) {
    if (stays.has(key(q))) shared.set(key(q), q);
    else moved.set(key(q), f(q));
  }
  for (const p of s.parts) if (isTag(p) && moved.has(key(p.at))) selParts.add(p.id);

  const parts = s.parts.map((p) => (selParts.has(p.id) ? { ...face(p), at: f(p.at) } : p));
  // Which net everything was on, so that no route connects to a different net.
  const netAt = connectivity(s).netAt;
  const netOf = (p: Pt) => netAt.get(key(p));

  const landed = movedPins.map((q) => ({ at: f(q), net: netOf(q) }));
  const ownNets = new Set(landed.map((p) => p.net));
  /** A wire of the moved parts' own nets with another net's pin now on it: it has to step aside. */
  const isHit = (w: Wire) =>
    ownNets.has(netOf(w.a)) &&
    landed.some(
      (p) => p.net !== netOf(w.a) && (eq(p.at, w.a) || eq(p.at, w.b) || onSegmentInterior(p.at, w.a, w.b)),
    );
  const follows = (w: Wire) =>
    moved.has(key(w.a)) || moved.has(key(w.b)) || movedPins.some((q) => onSegmentInterior(q, w.a, w.b));

  // A wire that changes is cut where others join it, so that only the piece concerned moves.
  const newWireId = wireIds(s.wires);
  const joints = [...allPins(s.parts), ...s.wires.flatMap((w) => [w.a, w.b])];
  let cut = s.wires.flatMap((w) =>
    !selWires.has(w.id) && (follows(w) || isHit(w)) ? splitWire(w, joints, newWireId) : [w],
  );
  const pinned = new Set(allPins(s.parts).map(key));
  for (const { at, net } of landed)
    if (!pinned.has(key(at)))
      cut = dissolve(cut, at, (w) => !selWires.has(w.id) && isHit(w) && netOf(w.a) !== net);

  const place = (p: Pt) => moved.get(key(p)) ?? p;
  const pins = s.parts.flatMap((p) =>
    pinPositions(p).map((q) => ({ at: selParts.has(p.id) ? f(q) : q, net: netOf(q) })),
  );
  const centres = parts.filter((p) => selParts.has(p.id) && !isTag(p)).map((p) => p.at);
  const bodies = parts.flatMap(pinBox);
  const done: { wire: Wire; net?: string }[] = [];
  const todo: { id: string; a: Pt; b: Pt; net?: string; old?: Wire }[] = [];
  for (const w of cut) {
    const net = netOf(w.a);
    const [a, b] = selWires.has(w.id) ? [f(w.a), f(w.b)] : [place(w.a), place(w.b)];
    const straight = a[0] === b[0] || a[1] === b[1];
    if (selWires.has(w.id) || (a === w.a && b === w.b && straight && !isHit(w)))
      done.push({ wire: { ...w, a, b }, net });
    else todo.push({ id: w.id, a, b, net, old: w });
  }
  for (const q of shared.values()) todo.push({ id: newWireId(), a: q, b: f(q), net: netOf(q) });

  const touched = new Set<string>();
  todo.forEach(({ id, a, b, net, old }, i) => {
    const wires = done.filter((o) => o.net !== net).map((o): Seg => [o.wire.a, o.wire.b]);
    const ends = todo.slice(i + 1).flatMap((o) => (o.net === net ? [] : [o.a, o.b]));
    const points = [
      ...centres,
      ...pins.filter((p) => p.net !== net).map((p) => p.at),
      ...wires.flat(),
      ...ends,
    ];
    const legs = routeClear(a, b, { points, wires, bodies });
    // Walled in on every side: leave the wire where it was (the pin shows as open).
    if (!legs) return old && done.push({ wire: old, net });
    legs.forEach(([x, y], k) => {
      touched.add(key(x)).add(key(y));
      done.push({ wire: { id: k === 0 ? id : newWireId(), a: x, b: y }, net });
    });
  });
  return {
    ...s,
    parts,
    wires: cleanWires(
      done.map((d) => d.wire),
      allPins(parts),
      touched,
    ),
  };
}

/** Middle of the box around `pts`. */
function middle(pts: Pt[]): Pt {
  if (pts.length === 0) return [0, 0];
  const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

const selected = (s: Schematic, sel: Selection) => ({
  parts: s.parts.filter((p) => sel.parts.includes(p.id)),
  wires: s.wires.filter((w) => sel.wires.includes(w.id)),
});

/** Centre to turn a selection about: a lone part's origin, else its snapped bounding-box centre. */
function pivot(s: Schematic, sel: Selection): Pt {
  const { parts, wires } = selected(s, sel);
  if (parts.length === 1 && wires.length === 0) return parts[0].at;
  return snapPt(
    middle([...parts.flatMap((p) => [p.at, ...pinPositions(p)]), ...wires.flatMap((w) => [w.a, w.b])]),
  );
}

/**
 * Centre to flip a selection about: the middle of its pins and wires, so that it flips in place. Half
 * a grid step is fine (the mirror image is on the grid all the same), and flipping twice undoes it.
 */
function flipCentre(s: Schematic, sel: Selection): Pt {
  const { parts, wires } = selected(s, sel);
  return middle([...parts.flatMap(pinPositions), ...wires.flatMap((w) => [w.a, w.b])]);
}

export function apply(s: Schematic, e: Edit): Schematic {
  const next = change(s, e);
  if (next === s) return s;
  // Edits that take away what a probe names.
  if (e.type === "renamePart") return renameInProbes(next, e.id, e.newId);
  const label = e.type === "setText" && s.parts.some((p) => p.id === e.id && PARTS[p.kind].netLabel);
  return label || e.type === "delete" ? followProbes(s, next) : next;
}

function change(s: Schematic, e: Edit): Schematic {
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
        ...(e.flip && !def.netLabel ? { flip: true } : {}),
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
        transform(s, e.selection, (p) => add(p, e.delta)),
        e.selection,
        e.delta,
      );
    case "rotate": {
      const c = pivot(s, e.selection);
      const by = e.by ?? 1;
      const turn = (p: Pt) => add(c, rotate([p[0] - c[0], p[1] - c[1]], by === 1 ? 1 : 3));
      return transform(s, e.selection, turn, (p) => turned(p, by));
    }
    case "flip": {
      const c = flipCentre(s, e.selection);
      const mirror = (p: Pt) => add(c, mirrored(e.axis, [p[0] - c[0], p[1] - c[1]]));
      return transform(s, e.selection, mirror, (p) => flipped(p, e.axis));
    }
    case "reshapeWire": {
      const run = wireRun(s, e.id);
      return (run && reshapeRun(s, run, e.handle, e.delta)?.schematic) ?? s;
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
    case "setKind":
      return mapPart(s, e.id, (p) => {
        const text = p.text ?? PARTS[e.kind].text?.default;
        return {
          ...p,
          kind: e.kind,
          params: { ...defaultParams(e.kind), ...p.params },
          ...(text !== undefined ? { text } : {}),
        };
      });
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
    case "setProbes":
      return withProbes(s, e.probes);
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
