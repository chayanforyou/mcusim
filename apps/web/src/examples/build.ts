/**
 * Helpers for writing example circuits in code: parts on the grid, joined by
 * wires, ground symbols and net labels. Pins are named "id.pin", where `pin`
 * is the pin's name ("U1.out", "D1.anode") or its 1-based number ("R1.2").
 */
import { add, eq, route, rotate, type Pt, type Rot } from "@/editor/geometry";
import type { Note, NoteColor, Part, Schematic, SimSettings, Wire } from "@/editor/model";
import { defaultParams, pinNamesOf, pinOffsets, type PartKind } from "@/parts/registry";
import { bodyCorners } from "@/parts/symbols";

export interface PartOptions {
  rot?: Rot;
  params?: Record<string, number>;
  model?: string;
  text?: string;
}

/** A point on the grid, or a pin reference ("R1.2", "U1.out"). */
export type At = Pt | string;

export class Sketch {
  private parts: Part[] = [];
  private wires: Wire[] = [];
  private notes: Note[] = [];
  private sim?: SimSettings;
  private probeRefs: string[] = [];
  private logicRefs: string[] = [];
  private grounds = 0;
  private labels = 0;

  constructor(private readonly name: string) {}

  /** Place a part with its default parameters, overridden by `o.params`. */
  add(id: string, kind: PartKind, at: Pt, o: PartOptions = {}): this {
    this.parts.push({
      id,
      kind,
      at,
      rot: o.rot ?? 0,
      params: { ...defaultParams(kind), ...o.params },
      ...(o.text ? { text: o.text } : {}),
      ...(o.model ? { model: o.model } : {}),
    });
    return this;
  }

  /** Where a pin is on the grid. */
  pin(ref: string): Pt {
    return this.find(ref)[1];
  }

  /** The part a pin reference names, where the pin is, and its index. */
  private find(ref: string): [Part, Pt, number] {
    const dot = ref.indexOf(".");
    const part = this.parts.find((p) => p.id === ref.slice(0, dot));
    if (!part || dot < 0) throw new Error(`no part for pin ${ref}`);
    const name = ref.slice(dot + 1);
    const k = /^\d+$/.test(name) ? Number(name) - 1 : (pinNamesOf(part)?.indexOf(name) ?? -1);
    const off = pinOffsets(part)[k];
    if (!off) throw new Error(`${part.id} has no pin ${name}`);
    return [part, add(part.at, rotate(off, part.rot)), k];
  }

  private point = (at: At): Pt => (typeof at === "string" ? this.pin(at) : at);

  /** A wire through the given points; each step is straight or an L (horizontal first). */
  wire(...points: At[]): this {
    const pts = points.map(this.point);
    for (let k = 1; k < pts.length; k++) {
      for (const [a, b] of route(pts[k - 1], pts[k])) {
        if (!eq(a, b)) this.wires.push({ id: `w${this.wires.length + 1}`, a, b });
      }
    }
    return this;
  }

  ground(at: At): this {
    this.parts.push({ id: `GND${++this.grounds}`, kind: "ground", at: this.point(at), rot: 0, params: {} });
    return this;
  }

  /**
   * A net label; its flag points right, down, left or up for `rot` 0 to 3
   * (default: away from the part on a pin, else right).
   */
  label(at: At, text: string, rot?: Rot): this {
    const id = `NL${++this.labels}`;
    const r = rot ?? (typeof at === "string" ? outward(this.find(at)[0], this.find(at)[2]) : 0);
    this.parts.push({ id, kind: "label", at: this.point(at), rot: r, params: {}, text });
    return this;
  }

  /** A net label (or a ground for "0") on each pin of `id`; "" leaves the pin open. */
  nets(id: string, nets: string[]): this {
    const part = this.parts.find((p) => p.id === id)!;
    pinOffsets(part).forEach((off, k) => {
      const net = nets[k];
      if (!net) return;
      const at = add(part.at, rotate(off, part.rot));
      this.parts.push(
        net === "0"
          ? { id: `G_${id}_${k}`, kind: "ground", at, rot: 0, params: {} }
          : { id: `L_${id}_${k}`, kind: "label", at, rot: outward(part, k), params: {}, text: net },
      );
    });
    return this;
  }

  /** A net label on each of `pins` (pin references or points), named by `nets` in the same order. */
  bus(pins: At[], nets: string[], rot?: Rot): this {
    if (pins.length !== nets.length) throw new Error(`bus: ${pins.length} pins, ${nets.length} nets`);
    pins.forEach((at, k) => this.label(at, nets[k], rot));
    return this;
  }

  /**
   * A text note for the reader (a title, a caption, "drag the slider"). It is
   * drawn on the canvas but is not part of the circuit. `at` is its top left.
   */
  note(at: Pt, text: string, o: { size?: number; color?: NoteColor } = {}): this {
    this.notes.push({
      id: `n${this.notes.length + 1}`,
      kind: "text",
      at,
      text,
      size: o.size ?? 16,
      ...(o.color ? { color: o.color } : {}),
    });
    return this;
  }

  /** A box around a group of parts (a power stage, a sensor module), with `a` and `b` its corners. */
  box(a: Pt, b: Pt, color?: NoteColor): this {
    this.notes.push({ id: `n${this.notes.length + 1}`, kind: "box", a, b, ...(color ? { color } : {}) });
    return this;
  }

  /** Simulation settings the example opens with (scope window, largest step, start from zero). */
  settings(sim: SimSettings): this {
    this.sim = sim;
    return this;
  }

  /**
   * Signals the scope shows when the example opens: pins ("U1.out"), net-label names ("out") or
   * "i:<part id>" for a current (see `editor/probes.ts`).
   */
  probes(...refs: string[]): this {
    this.probeRefs.push(...refs);
    return this;
  }

  /** Nets the logic analyzer shows when the example opens (pins or net-label names). */
  logic(...refs: string[]): this {
    this.logicRefs.push(...refs);
    return this;
  }

  done(): Schematic {
    return {
      version: 1,
      name: this.name,
      parts: this.parts,
      wires: this.wires,
      ...(this.notes.length ? { notes: this.notes } : {}),
      ...(this.sim ? { sim: this.sim } : {}),
      ...(this.probeRefs.length ? { probes: this.probeRefs } : {}),
      ...(this.logicRefs.length ? { logic: this.logicRefs } : {}),
    };
  }
}

/**
 * The flag direction away from `part` for a label on its pin `k`: the side of the part the pin is
 * on. With a drawn body (boards, modules, chip boxes) that is the body edge nearest the pin; a
 * symbol's pins sit at its ends, so the outermost ones face sideways and the others up or down.
 */
function outward(part: Part, k: number): Rot {
  const pins = pinOffsets(part);
  const [x, y] = pins[k];
  const body = bodyCorners({ ...part, at: [0, 0], rot: 0 });
  let side: number;
  if (body.length) {
    const [x0, x1] = [Math.min(...body.map((c) => c[0])), Math.max(...body.map((c) => c[0]))];
    const [y0, y1] = [Math.min(...body.map((c) => c[1])), Math.max(...body.map((c) => c[1]))];
    // How far inside each edge (right, down, left, up) the pin is; negative beyond it.
    const inside = [x1 - x, y1 - y, x - x0, y - y0];
    side = inside.indexOf(Math.min(...inside));
  } else {
    const far = Math.max(...pins.map((q) => Math.abs(q[0])));
    side = far > 0 && Math.abs(x) === far ? (x < 0 ? 2 : 0) : y < 0 ? 3 : 1;
  }
  return ((side + part.rot) % 4) as Rot;
}

/** A part placed with a net on every pin ("0" = ground, "" = open): for large boards. */
export interface Place extends PartOptions {
  kind: PartKind;
  id: string;
  at: Pt;
  nets: string[];
}

/** A schematic where every pin gets a net label (or a ground symbol), so no wires are needed. */
export function build(name: string, places: Place[]): Schematic {
  const s = new Sketch(name);
  for (const { kind, id, at, nets, ...o } of places) s.add(id, kind, at, o).nets(id, nets);
  return s.done();
}
