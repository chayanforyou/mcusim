/**
 * Helpers for writing example circuits in code: parts on the grid, joined by
 * wires, ground symbols and net labels. Pins are named "id.pin", where `pin`
 * is the pin's name ("U1.out", "D1.anode") or its 1-based number ("R1.2").
 */
import { add, eq, GRID, onSegmentInterior, route, rotate, type Pt, type Rot } from "@/editor/geometry";
import { orient } from "@/editor/orient";
import { pinPositions } from "@/editor/netlist";
import { textBoxes } from "@/editor/probes";
import type { Box } from "@/parts/outline";
import type {
  NameSide,
  Note,
  NoteColor,
  Part,
  Schematic,
  SerialProbe,
  SimSettings,
  Wire,
} from "@/editor/model";
import { defaultParams, pinNamesOf, pinOffsets, type PartKind } from "@/parts/registry";
import { bodyCorners } from "@/parts/symbols";

export interface PartOptions {
  rot?: Rot;
  /** Mirrored top to bottom, before the turn. */
  flip?: boolean;
  params?: Record<string, number>;
  model?: string;
  text?: string;
  /** Moves the id and value to that side, when they stand in the way where they are. */
  nameSide?: NameSide;
}

/** The longest wire `levelGrounds` draws. */
const MAX_DROP = 18 * GRID;

const overlap = (a: Box, b: Box) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** The room a part takes: its body and pins, a symbol's drawing reaching a grid step beside them. */
function partBox(p: Part): Box {
  const pts = [...pinPositions(p), ...bodyCorners(p)];
  const [xs, ys] = [pts.map((q) => q[0]), pts.map((q) => q[1])];
  return [Math.min(...xs) - GRID, Math.min(...ys), Math.max(...xs) + GRID, Math.max(...ys) + GRID];
}

/** Whether `q` is on the wire from `a` to `b`, ends included. */
const onWire = (q: Pt, a: Pt, b: Pt) => eq(q, a) || eq(q, b) || onSegmentInterior(q, a, b);

/** A point on the grid, or a pin reference ("R1.2", "U1.out"). */
export type At = Pt | string;

export class Sketch {
  private parts: Part[] = [];
  private wires: Wire[] = [];
  private notes: Note[] = [];
  private sim?: SimSettings;
  private probeRefs: string[] = [];
  private logicRefs: string[] = [];
  private serialLines: SerialProbe[] = [];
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
      ...(o.flip ? { flip: true } : {}),
      params: { ...defaultParams(kind), ...o.params },
      ...(o.text ? { text: o.text } : {}),
      ...(o.model ? { model: o.model } : {}),
      ...(o.nameSide ? { nameSide: o.nameSide } : {}),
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
    return [part, add(part.at, orient(part, off)), k];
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
      const at = add(part.at, orient(part, off));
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

  /** A line the Serial tab reads when the example opens: net `at`, typed text going out on `sendTo`. */
  serial(at: string, baud: number, sendTo?: string): this {
    this.serialLines.push({ at, baud, ...(sendTo ? { sendTo } : {}) });
    return this;
  }

  /**
   * Labels put on a wire stand off it on a wire one grid step long, so the flag touches neither
   * the wire nor the parts on it; so do probed ones on a bare pin, whose marker needs the room.
   * One already at the free end of a wire stays, as does one with no room.
   */
  private standOff(): void {
    const probed = new Set([...this.probeRefs, ...this.logicRefs, ...this.serialLines.map((l) => l.at)]);
    for (const p of this.parts) {
      if (p.kind !== "label") continue;
      const step = rotate([GRID, 0], p.rot);
      const back: Pt = [p.at[0] - step[0], p.at[1] - step[1]];
      const to = add(p.at, step);
      const on = this.wires.filter((w) => onWire(p.at, w.a, w.b));
      const atEnd = on.length === 1 && onWire(back, on[0].a, on[0].b) && !onWire(to, on[0].a, on[0].b);
      const taken =
        this.wires.some((w) => onWire(to, w.a, w.b)) ||
        this.parts.some((q) => pinOffsets(q).some((o) => eq(add(q.at, orient(q, o)), to)));
      if (atEnd || taken || (!on.length && !probed.has(p.text ?? ""))) continue;
      this.wires.push({ id: `w${this.wires.length + 1}`, a: p.at, b: to });
      p.at = to;
    }
  }

  /**
   * Grounds hanging at different heights go down to the lowest one's level on a wire, so they
   * stand in one row, where nothing is in the way and the wire stays short (`MAX_DROP`).
   */
  private levelGrounds(): void {
    const grounds = this.parts.filter((p) => p.kind === "ground");
    const foot = Math.max(...grounds.map((g) => g.at[1]));
    const boxes = [
      ...textBoxes({ version: 1, name: "", parts: this.parts, wires: [], notes: this.notes }),
      ...this.parts.filter((p) => p.kind !== "label").map(partBox),
    ];
    for (const g of grounds) {
      const [x, y] = g.at;
      // One at the end of a wire from the side (an LED lamp's) ends that wire: it stays.
      const sideways = this.wires.some((w) => w.a[1] === w.b[1] && onWire(g.at, w.a, w.b));
      if (sideways || y === foot || foot - y > MAX_DROP) continue;
      const path: Box = [x - GRID / 2, y + 1, x + GRID / 2, foot + GRID];
      const blocked =
        boxes.some((b) => b[1] > y && overlap(b, path)) ||
        this.wires.some(({ a, b }) =>
          overlap(
            [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])],
            path,
          ),
        );
      if (blocked) continue;
      this.wire(g.at, [x, foot]);
      g.at = [x, foot];
      boxes.push(partBox(g));
    }
  }

  done(): Schematic {
    this.standOff();
    this.levelGrounds();
    return {
      version: 1,
      name: this.name,
      parts: this.parts,
      wires: this.wires,
      ...(this.notes.length ? { notes: this.notes } : {}),
      ...(this.sim ? { sim: this.sim } : {}),
      ...(this.probeRefs.length ? { probes: this.probeRefs } : {}),
      ...(this.logicRefs.length ? { logic: this.logicRefs } : {}),
      ...(this.serialLines.length ? { serial: this.serialLines } : {}),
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
  const body = bodyCorners({ ...part, at: [0, 0], rot: 0, flip: false });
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
  return (((part.flip ? 4 - side : side) + part.rot) % 4) as Rot;
}
