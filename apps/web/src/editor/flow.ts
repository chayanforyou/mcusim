/**
 * Current in each drawn wire, from the simulated terminal currents of parts.
 *
 * Wires are split where another wire or a pin meets them, giving a graph of
 * straight segments between points. Pins inject current (what leaves a part
 * through a pin enters the wires there); KCL on a spanning tree then fixes
 * every segment's current. Grounds and net labels join wire groups that are
 * not drawn together, so whatever a group does not balance flows through
 * them. Segments that close a loop of wire carry no current here: a drawing
 * does not say how current splits between parallel wires of zero resistance.
 */
import { PARTS } from "@/parts/registry";
import { pointKey, onSegmentInterior, type Pt } from "./geometry";
import type { Schematic } from "./model";
import { connectivity, isGroundName, pinPositions } from "./netlist";

/** A straight piece of wire with the current flowing from `a` to `b`. */
export interface WireFlow {
  wire: string;
  a: Pt;
  b: Pt;
  current: number;
}

/**
 * Current into each pin of each part (`[partId][pin]`), from the engine's
 * terminal currents by device id. Parts whose currents are unknown are left out.
 *
 * The engine finds an element's terminal currents from its KCL residual per
 * node (`Newton::terminal_currents`), so terminals on one node each report
 * that node's total. For a part read straight from its element, pins sharing
 * a net (an op-amp follower's in − and out) keep that total once, on the
 * part's `drivePins` (else the first of them); the others read zero. Ground
 * terminals are balanced by the engine already. `nets` are the pins' nets
 * (`connectivity(s).nets`), computed when not given.
 */
export function partCurrents(
  schematic: Schematic,
  devices: Record<string, number[]>,
  nets: Record<string, string[]> = connectivity(schematic).nets,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const part of schematic.parts) {
    const def = PARTS[part.kind];
    const i = def.pinCurrents
      ? def.pinCurrents(part, devices)
      : devices[part.id] && oncePerNet(devices[part.id], nets[part.id], def.drivePins);
    if (i) out[part.id] = i;
  }
  return out;
}

/** `i` with the current of pins that share a (non-ground) net kept on one of them. */
function oncePerNet(i: number[], nets: string[] | undefined, drive: number[] = []): number[] {
  if (!nets) return i;
  const out = [...i];
  const groups = new Map<string, number[]>();
  nets.forEach((n, k) => {
    if (n && !isGroundName(n) && k < i.length) groups.set(n, [...(groups.get(n) ?? []), k]);
  });
  for (const pins of groups.values()) {
    if (pins.length < 2) continue;
    const keep = drive.find((k) => pins.includes(k)) ?? pins[0];
    for (const k of pins) if (k !== keep) out[k] = 0;
  }
  return out;
}

/** `currents[partId][pin]` is the current into the part through that pin. */
export function wireFlows(schematic: Schematic, currents: Record<string, number[]>): WireFlow[] {
  // Points where something connects: wire ends and pins.
  const points = new Map<string, Pt>();
  for (const wire of schematic.wires) [wire.a, wire.b].forEach((p) => points.set(pointKey(p), p));
  const inject = new Map<string, number>();
  const joins = new Set<string>(); // ground and label pins
  for (const part of schematic.parts) {
    const pins = pinPositions(part);
    const def = PARTS[part.kind];
    pins.forEach((p, i) => {
      const k = pointKey(p);
      points.set(k, p);
      if (def.ground || def.netLabel) joins.add(k);
      const into = currents[part.id]?.[i];
      if (into !== undefined && Number.isFinite(into)) inject.set(k, (inject.get(k) ?? 0) - into);
    });
  }

  // Split every wire at the points on its interior, ordered along it.
  const segs: WireFlow[] = [];
  for (const wire of schematic.wires) {
    const along = (p: Pt) => Math.abs(p[0] - wire.a[0]) + Math.abs(p[1] - wire.a[1]);
    const cuts = [...points.values()]
      .filter((p) => onSegmentInterior(p, wire.a, wire.b))
      .sort((p, q) => along(p) - along(q));
    const stops = [wire.a, ...cuts, wire.b];
    for (let i = 1; i < stops.length; i++)
      segs.push({ wire: wire.id, a: stops[i - 1], b: stops[i], current: 0 });
  }

  const edges = new Map<string, { seg: number; to: string }[]>();
  segs.forEach((sg, i) => {
    const [a, b] = [pointKey(sg.a), pointKey(sg.b)];
    if (a === b) return;
    edges.set(a, [...(edges.get(a) ?? []), { seg: i, to: b }]);
    edges.set(b, [...(edges.get(b) ?? []), { seg: i, to: a }]);
  });

  // Breadth-first spanning tree per group, rooted at a ground/label pin if any.
  const seen = new Set<string>();
  const roots = [...[...edges.keys()].filter((k) => joins.has(k)), ...edges.keys()];
  for (const root of roots) {
    if (seen.has(root)) continue;
    const order: string[] = [root];
    const parent = new Map<string, { seg: number; from: string }>();
    seen.add(root);
    for (let i = 0; i < order.length; i++) {
      for (const e of edges.get(order[i]) ?? []) {
        if (seen.has(e.to)) continue;
        seen.add(e.to);
        parent.set(e.to, { seg: e.seg, from: order[i] });
        order.push(e.to);
      }
    }
    // Leaves first: what a subtree injects flows out of it towards the root.
    const subtotal = new Map(order.map((k) => [k, inject.get(k) ?? 0]));
    for (let i = order.length - 1; i > 0; i--) {
      const k = order[i];
      const { seg, from } = parent.get(k)!;
      const out = subtotal.get(k)!;
      segs[seg].current = pointKey(segs[seg].a) === k ? out : -out;
      subtotal.set(from, subtotal.get(from)! + out);
    }
  }
  return segs;
}
