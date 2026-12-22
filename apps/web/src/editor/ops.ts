/**
 * Document edits as a pure reducer. Every user action becomes one `Edit`, so
 * undo/redo (history.ts) and autosave work on whole snapshots.
 */
import { defaultParams, ownParams, PARTS, type PartKind } from "@/parts/registry";
import {
  addPoints,
  samePoint,
  pointKey,
  onSegmentInterior,
  rotate,
  snapPt,
  type Pt,
  type Rot,
} from "./geometry";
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
  /** Replace the scope's or the logic analyzer's probes. */
  | { type: "setProbes"; probes: ProbeSet }
  | { type: "renamePart"; id: string; newId: string }
  | { type: "setName"; name: string }
  | { type: "addNote"; note: Note }
  /** Replace the note with the same id (text, colour, size, a resize). */
  | { type: "setNote"; note: Note }
  | { type: "load"; schematic: Schematic };

/** True if `newId` is a valid, unused part id. */
export function canRename(schematic: Schematic, id: string, newId: string): boolean {
  return (
    /^[A-Za-z][A-Za-z0-9_]*$/.test(newId) &&
    !schematic.parts.some((part) => part.id === newId && part.id !== id)
  );
}

const mapPart = (schematic: Schematic, id: string, f: (part: Part) => Part): Schematic => ({
  ...schematic,
  parts: schematic.parts.map((part) => (part.id === id ? f(part) : part)),
});

const allPins = (parts: Part[]) => parts.flatMap(pinPositions);
/** Single-pin parts (ground, net label) ride along when their pin point moves. */
const isTag = (part: Part) => PARTS[part.kind].ground === true || PARTS[part.kind].netLabel === true;

/** The box around a part's pins, as a list: empty for a part with fewer than two. */
function pinBox(part: Part): Seg[] {
  const pins = pinPositions(part);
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
function splitWire(wire: Wire, points: Pt[], newId: () => string): Wire[] {
  const along = ([x, y]: Pt) => Math.abs(x - wire.a[0]) + Math.abs(y - wire.a[1]);
  const cuts = points.filter((p) => onSegmentInterior(p, wire.a, wire.b)).sort((p, q) => along(p) - along(q));
  const stops = [wire.a, ...cuts.filter((p, i) => i === 0 || !samePoint(p, cuts[i - 1])), wire.b];
  return stops.slice(1).map((b, i) => ({ id: i === 0 ? wire.id : newId(), a: stops[i], b }));
}

/** Hands out fresh wire ids. */
const wireIds = (wires: Wire[]) => {
  const taken = wires.map((wire) => wire.id);
  return () => {
    const id = nextId("w", taken);
    taken.push(id);
    return id;
  };
};

/** The selected parts and wires as a clipboard. */
export function copy(schematic: Schematic, sel: Selection): Clip {
  return {
    parts: schematic.parts.filter((part) => sel.parts.includes(part.id)),
    wires: schematic.wires.filter((wire) => sel.wires.includes(wire.id)),
    ...(sel.notes?.length
      ? { notes: (schematic.notes ?? []).filter((note) => sel.notes!.includes(note.id)) }
      : {}),
  };
}

/** Paste `clip` shifted by `delta` with fresh ids; also returns what to select. */
export function paste(
  schematic: Schematic,
  clip: Clip,
  delta: Pt,
): { schematic: Schematic; selection: Selection } {
  const partIds = schematic.parts.map((part) => part.id);
  const parts = clip.parts.map((part) => {
    const id = nextId(PARTS[part.kind].prefix, partIds);
    partIds.push(id);
    return { ...part, id, at: addPoints(part.at, delta) };
  });
  const newWireId = wireIds(schematic.wires);
  const added = clip.wires.map((wire) => ({
    id: newWireId(),
    a: addPoints(wire.a, delta),
    b: addPoints(wire.b, delta),
  }));
  const next = [...schematic.parts, ...parts];
  const wires = cleanWires([...schematic.wires, ...added], allPins(next));
  const old = new Set(schematic.wires.map((wire) => wire.id));
  const notes = [...(schematic.notes ?? [])];
  for (const note of clip.notes ?? []) notes.push({ ...moveNote(note, delta), id: nextNoteId(notes) });
  const pastedNotes = notes.slice(schematic.notes?.length ?? 0).map((note) => note.id);
  return {
    schematic: { ...schematic, parts: next, wires, ...(notes.length ? { notes } : {}) },
    selection: {
      parts: parts.map((p) => p.id),
      wires: wires.filter((wire) => !old.has(wire.id)).map((wire) => wire.id),
      ...(pastedNotes.length ? { notes: pastedNotes } : {}),
    },
  };
}

/** `s` with the selected notes moved by `delta`. */
function moveNotes(schematic: Schematic, sel: Selection, delta: Pt): Schematic {
  if (!sel.notes?.length || !schematic.notes) return schematic;
  return {
    ...schematic,
    notes: schematic.notes.map((note) => (sel.notes!.includes(note.id) ? moveNote(note, delta) : note)),
  };
}

/** `s` with its notes replaced by `notes` (the field is left out when there are none). */
function withNotes(schematic: Schematic, notes: Note[]): Schematic {
  const next: Schematic = { ...schematic, notes };
  if (notes.length === 0) delete next.notes;
  return next;
}

/** `wires` without a joint at `at`: the wires that met there run between their other ends instead. */
function dissolve(wires: Wire[], at: Pt, meets: (wire: Wire) => boolean): Wire[] {
  const met = wires.filter((wire) => meets(wire) && (samePoint(wire.a, at) || samePoint(wire.b, at)));
  if (met.length < 2) return wires;
  const [hub, ...ends] = met.map((wire) => (samePoint(wire.a, at) ? wire.b : wire.a));
  return [
    ...wires.filter((wire) => !met.includes(wire)),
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
function transform(
  schematic: Schematic,
  sel: Selection,
  f: (p: Pt) => Pt,
  face = (part: Part) => part,
): Schematic {
  const selParts = new Set(sel.parts.filter((id) => schematic.parts.some((part) => part.id === id)));
  const selWires = new Set(sel.wires.filter((id) => schematic.wires.some((wire) => wire.id === id)));
  if (selParts.size === 0 && selWires.size === 0) return schematic;

  const movedPins = allPins(schematic.parts.filter((part) => selParts.has(part.id)));
  const stays = new Set(
    allPins(schematic.parts.filter((part) => !selParts.has(part.id) && !isTag(part))).map(pointKey),
  );
  // Pins and selected wire ends leaving another part's pin: the wires there stay with that part, a new one bridges the gap.
  const shared = new Map<string, Pt>();
  const moved = new Map<string, Pt>();
  const wireEnds = schematic.wires
    .filter((wire) => selWires.has(wire.id))
    .flatMap((wire) => [wire.a, wire.b]);
  for (const q of [...movedPins, ...wireEnds]) {
    if (stays.has(pointKey(q))) shared.set(pointKey(q), q);
    else moved.set(pointKey(q), f(q));
  }
  for (const part of schematic.parts) if (isTag(part) && moved.has(pointKey(part.at))) selParts.add(part.id);

  const parts = schematic.parts.map((part) =>
    selParts.has(part.id) ? { ...face(part), at: f(part.at) } : part,
  );
  // Which net everything was on, so that no route connects to a different net.
  const netAt = connectivity(schematic).netAt;
  const netOf = (p: Pt) => netAt.get(pointKey(p));

  const landed = movedPins.map((q) => ({ at: f(q), net: netOf(q) }));
  const ownNets = new Set(landed.map((p) => p.net));
  /** A wire of the moved parts' own nets with another net's pin now on it: it has to step aside. */
  const isHit = (wire: Wire) =>
    ownNets.has(netOf(wire.a)) &&
    landed.some(
      (p) =>
        p.net !== netOf(wire.a) &&
        (samePoint(p.at, wire.a) || samePoint(p.at, wire.b) || onSegmentInterior(p.at, wire.a, wire.b)),
    );
  const follows = (wire: Wire) =>
    moved.has(pointKey(wire.a)) ||
    moved.has(pointKey(wire.b)) ||
    movedPins.some((q) => onSegmentInterior(q, wire.a, wire.b));

  // A wire that changes is cut where others join it, so that only the piece concerned moves.
  const newWireId = wireIds(schematic.wires);
  const joints = [...allPins(schematic.parts), ...schematic.wires.flatMap((wire) => [wire.a, wire.b])];
  let cut = schematic.wires.flatMap((wire) =>
    !selWires.has(wire.id) && (follows(wire) || isHit(wire)) ? splitWire(wire, joints, newWireId) : [wire],
  );
  const pinned = new Set(allPins(schematic.parts).map(pointKey));
  for (const { at, net } of landed)
    if (!pinned.has(pointKey(at)))
      cut = dissolve(cut, at, (wire) => !selWires.has(wire.id) && isHit(wire) && netOf(wire.a) !== net);

  const place = (p: Pt) => moved.get(pointKey(p)) ?? p;
  const pins = schematic.parts.flatMap((part) =>
    pinPositions(part).map((q) => ({ at: selParts.has(part.id) ? f(q) : q, net: netOf(q) })),
  );
  const centres = parts.filter((part) => selParts.has(part.id) && !isTag(part)).map((part) => part.at);
  const bodies = parts.flatMap(pinBox);
  const done: { wire: Wire; net?: string }[] = [];
  const todo: { id: string; a: Pt; b: Pt; net?: string; old?: Wire }[] = [];
  for (const wire of cut) {
    const net = netOf(wire.a);
    const [a, b] = selWires.has(wire.id) ? [f(wire.a), f(wire.b)] : [place(wire.a), place(wire.b)];
    const straight = a[0] === b[0] || a[1] === b[1];
    if (selWires.has(wire.id) || (a === wire.a && b === wire.b && straight && !isHit(wire)))
      done.push({ wire: { ...wire, a, b }, net });
    else todo.push({ id: wire.id, a, b, net, old: wire });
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
      touched.add(pointKey(x)).add(pointKey(y));
      done.push({ wire: { id: k === 0 ? id : newWireId(), a: x, b: y }, net });
    });
  });
  return {
    ...schematic,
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

const selected = (schematic: Schematic, sel: Selection) => ({
  parts: schematic.parts.filter((part) => sel.parts.includes(part.id)),
  wires: schematic.wires.filter((wire) => sel.wires.includes(wire.id)),
});

/** Centre to turn a selection about: a lone part's origin, else its snapped bounding-box centre. */
function pivot(schematic: Schematic, sel: Selection): Pt {
  const { parts, wires } = selected(schematic, sel);
  if (parts.length === 1 && wires.length === 0) return parts[0].at;
  return snapPt(
    middle([
      ...parts.flatMap((part) => [part.at, ...pinPositions(part)]),
      ...wires.flatMap((wire) => [wire.a, wire.b]),
    ]),
  );
}

/**
 * Centre to flip a selection about: the middle of its pins and wires, so that it flips in place. Half
 * a grid step is fine (the mirror image is on the grid all the same), and flipping twice undoes it.
 */
function flipCentre(schematic: Schematic, sel: Selection): Pt {
  const { parts, wires } = selected(schematic, sel);
  return middle([...parts.flatMap(pinPositions), ...wires.flatMap((wire) => [wire.a, wire.b])]);
}

export function apply(schematic: Schematic, edit: Edit): Schematic {
  const next = change(schematic, edit);
  if (next === schematic) return schematic;
  // Edits that take away what a probe names.
  if (edit.type === "renamePart") return renameInProbes(next, edit.id, edit.newId);
  const label =
    edit.type === "setText" &&
    schematic.parts.some((part) => part.id === edit.id && PARTS[part.kind].netLabel);
  return label || edit.type === "delete" ? followProbes(schematic, next) : next;
}

function change(schematic: Schematic, edit: Edit): Schematic {
  switch (edit.type) {
    case "addPart": {
      const def = PARTS[edit.kind];
      const part: Part = {
        id: nextId(
          def.prefix,
          schematic.parts.map((part) => part.id),
        ),
        kind: edit.kind,
        at: edit.at,
        rot: edit.rot ?? 0,
        ...(edit.flip && !def.netLabel ? { flip: true } : {}),
        params: defaultParams(edit.kind),
        ...(def.netLabel
          ? {
              text: nextId(
                "net",
                schematic.parts.map((part) => part.text ?? ""),
              ),
            }
          : {}),
        ...(def.text ? { text: def.text.default } : {}),
        ...(edit.model ? { model: edit.model } : def.types ? { model: def.types[0].name } : {}),
      };
      return { ...schematic, parts: [...schematic.parts, part] };
    }
    case "move":
      if (edit.delta[0] === 0 && edit.delta[1] === 0) return schematic;
      return moveNotes(
        transform(schematic, edit.selection, (p) => addPoints(p, edit.delta)),
        edit.selection,
        edit.delta,
      );
    case "rotate": {
      const c = pivot(schematic, edit.selection);
      const by = edit.by ?? 1;
      const turn = (p: Pt) => addPoints(c, rotate([p[0] - c[0], p[1] - c[1]], by === 1 ? 1 : 3));
      return transform(schematic, edit.selection, turn, (part) => turned(part, by));
    }
    case "flip": {
      const c = flipCentre(schematic, edit.selection);
      const mirror = (p: Pt) => addPoints(c, mirrored(edit.axis, [p[0] - c[0], p[1] - c[1]]));
      return transform(schematic, edit.selection, mirror, (part) => flipped(part, edit.axis));
    }
    case "reshapeWire": {
      const run = wireRun(schematic, edit.id);
      return (run && reshapeRun(schematic, run, edit.handle, edit.delta)?.schematic) ?? schematic;
    }
    case "addWires": {
      const newWireId = wireIds(schematic.wires);
      const added = edit.segments
        .filter(([a, b]) => !samePoint(a, b))
        .map(([a, b]) => ({ id: newWireId(), a, b }));
      if (added.length === 0) return schematic;
      return { ...schematic, wires: cleanWires([...schematic.wires, ...added], allPins(schematic.parts)) };
    }
    case "delete": {
      const rest = {
        ...schematic,
        parts: schematic.parts.filter((part) => !edit.selection.parts.includes(part.id)),
        wires: schematic.wires.filter((wire) => !edit.selection.wires.includes(wire.id)),
      };
      const notes = schematic.notes?.filter((note) => !edit.selection.notes?.includes(note.id));
      return notes ? withNotes(rest, notes) : rest;
    }
    case "paste":
      return paste(schematic, edit.clip, edit.delta).schematic;
    case "setParam":
      return mapPart(schematic, edit.id, (part) => ({
        ...part,
        params: { ...part.params, [edit.key]: edit.value },
      }));
    case "setText":
      return mapPart(schematic, edit.id, (part) => ({ ...part, text: edit.text }));
    case "setModel":
      return mapPart(schematic, edit.id, (part) => ({
        ...part,
        model: edit.model,
        params: PARTS[part.kind].family ? ownParams(part) : part.params,
        ...(edit.ports ? { ports: edit.ports } : {}),
      }));
    case "setKind":
      return mapPart(schematic, edit.id, (part) => {
        const text = part.text ?? PARTS[edit.kind].text?.default;
        return {
          ...part,
          kind: edit.kind,
          params: { ...defaultParams(edit.kind), ...part.params },
          ...(text !== undefined ? { text } : {}),
        };
      });
    case "clearParam":
      return mapPart(schematic, edit.id, (part) => {
        const params = { ...part.params };
        delete params[edit.key];
        return { ...part, params };
      });
    case "setLibrary": {
      const next: Schematic = { ...schematic, spice: edit.spice };
      if (!edit.spice.trim()) delete next.spice;
      return next;
    }
    case "setSim": {
      const next: Schematic = { ...schematic, sim: edit.sim };
      if (Object.keys(edit.sim).length === 0) delete next.sim;
      return next;
    }
    case "setScopeSettings":
    case "setLogicSettings": {
      const key = edit.type === "setScopeSettings" ? "scopeSettings" : "logicSettings";
      const next: Schematic = { ...schematic, [key]: edit.settings };
      if (Object.keys(edit.settings).length === 0) delete next[key];
      return next;
    }
    case "setProbes":
      return withProbes(schematic, edit.probes);
    case "renamePart": {
      if (!canRename(schematic, edit.id, edit.newId)) return schematic;
      const renamed = mapPart(schematic, edit.id, (part) => ({ ...part, id: edit.newId }));
      const layout = schematic.panels?.[edit.id];
      if (!layout) return renamed;
      const panels = { ...schematic.panels, [edit.newId]: layout };
      delete panels[edit.id];
      return { ...renamed, panels };
    }
    case "setName":
      return { ...schematic, name: edit.name };
    case "addNote":
      if (schematic.notes?.some((note) => note.id === edit.note.id)) return schematic;
      return withNotes(schematic, [...(schematic.notes ?? []), edit.note]);
    case "setNote":
      if (!schematic.notes?.some((note) => note.id === edit.note.id)) return schematic;
      return withNotes(
        schematic,
        schematic.notes.map((note) => (note.id === edit.note.id ? edit.note : note)),
      );
    case "load":
      return edit.schematic;
  }
}
