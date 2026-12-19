/**
 * Building blocks several example categories share: a 5 V logic supply, switch inputs and LED
 * lamps (logic, sequential), ±12 V rails, op-amp power and a scope (op amps, timers), and
 * `exampleOf` for terse example lists. Category files import from here, never from each other.
 */
import type { Pt, Rot } from "@/editor/geometry";
import { Sketch, type At } from "./build";
import type { Category, Example, Level } from "./types";

/** 5 V supply `V1`: its top is the net "vcc". */
export function supply(s: Sketch, at: Pt): Sketch {
  return s
    .add("V1", "dcVoltage", at, { params: { volts: 5 } })
    .label("V1.1", "vcc")
    .ground("V1.2");
}

export interface InputOptions {
  /** A push button (high only while held) instead of a toggle switch. */
  button?: boolean;
  /** Switch closed as saved. */
  closed?: number;
  /** Pull up and switch to ground: the net is low while closed. */
  pullUp?: boolean;
  /** Direction of the net's flag (default right). */
  flag?: Rot;
}

/**
 * A logic input: switch (or push button) `S<k>` from vcc and a 10 kΩ
 * pull-down `R<k>`, so net `net` is high while it is closed. The switch sits
 * at `[x, y]`, the net's label at `[x + 120, y]`; it takes 140 of height.
 */
export function input(s: Sketch, k: number, net: string, [x, y]: Pt, o: InputOptions = {}): Sketch {
  const [sw, r] = [`S${k}`, `R${k}`];
  s.add(sw, o.button ? "pushButton" : "switch", [x, y], o.button ? {} : { params: { closed: o.closed ?? 0 } })
    .add(r, "resistor", [x + 80, o.pullUp ? y - 60 : y + 60], { rot: 1, params: { ohms: 10e3 } })
    .label(`${sw}.1`, o.pullUp ? "GND" : "vcc")
    .wire(`${sw}.2`, [x + 120, y])
    .wire([x + 80, y], `${r}.${o.pullUp ? 2 : 1}`)
    .label([x + 120, y], net, o.flag ?? 0);
  return o.pullUp ? s.label(`${r}.1`, "vcc") : s.ground(`${r}.2`);
}

/** Logic inputs `S1`, `S2`, ... down a column at x = 160, from y = 120, one per net. */
export const inputs = (s: Sketch, nets: string[], o: InputOptions = {}) =>
  nets.forEach((net, k) => input(s, k + 1, net, [160, 120 + 140 * k], o));

/**
 * An indicator: LED `D<n>` through `ohms` (default 330 Ω, `R<10 + n>`) to
 * ground, wired from `from`. The resistor starts at `to` (default 40 right of
 * `from`); `net` names the wire with a label on `from`.
 */
export function lamp(
  s: Sketch,
  n: number,
  from: At,
  color = "Red",
  o: { to?: Pt; net?: string; ohms?: number } = {},
): Sketch {
  const p = typeof from === "string" ? s.pin(from) : from;
  const [x, y] = o.to ?? [p[0] + 40, p[1]];
  const [r, d] = [`R${10 + n}`, `D${n}`];
  s.add(r, "resistor", [x + 40, y], { params: { ohms: o.ohms ?? 330 } })
    .add(d, "led", [x + 160, y], { model: color })
    .wire(from, `${r}.1`)
    .wire(`${r}.2`, `${d}.anode`)
    .wire(`${d}.cathode`, [x + 240, y])
    .ground([x + 240, y]);
  return o.net ? s.label(from, o.net, 3) : s;
}

/** A lamp fed by net label `net` at `[x, y]`. */
export const lampOn = (s: Sketch, n: number, net: string, at: Pt, color?: string, ohms?: number) =>
  lamp(s.label(at, net, 2), n, at, color, { to: at, ohms });

/** Gate `id` with its inputs on nets `ins` and its output on net `out`, all by label ("" = none). */
export function gate(s: Sketch, id: string, type: string, at: Pt, ins: string[], out = ""): Sketch {
  s.add(id, "gate", at, { model: type, ...(ins.length > 2 ? { params: { inputs: ins.length } } : {}) });
  ins.forEach((net, k) => net && s.label(`${id}.${"ABCD"[k]}`, net));
  return out ? s.label(`${id}.Y`, out) : s;
}

/**
 * Wires joining points `a` (a column) to points `b` (a column further right) one to one, each
 * across, along and across. Where the rows spread out or close in, the turns step 20 apart so no
 * two wires cross: the wire that moves farthest turns nearest the narrower column.
 */
export function fan(s: Sketch, a: Pt[], b: Pt[]): Sketch {
  const d = a.map((p, k) => b[k][1] - p[1]);
  const steps = [...new Set(d.filter(Boolean).map(Math.abs))].sort((x, y) => y - x);
  const spread = (c: Pt[]) => c[c.length - 1][1] - c[0][1];
  const out = Math.abs(spread(b)) > Math.abs(spread(a));
  a.forEach((p, k) => {
    if (!d[k]) return void s.wire(p, b[k]);
    const step = 20 * (steps.indexOf(Math.abs(d[k])) + 1);
    const x = out ? p[0] + step : b[k][0] - step;
    s.wire(p, [x, p[1]], [x, b[k][1]], b[k]);
  });
  return s;
}

/**
 * Series resistors `ids` (`ohms` each) from `from` to pins `to`, centred at x = `x`. `to` (and
 * `from` when it lists pins) are rows 20 apart, `from[k]` level with `to[k]`; `from` may instead
 * be the x of a common bus, drawn down the resistors' left ends. The resistors stand 40 apart, so
 * each id and value has room, and the wires fan out to them and back in (`fan`).
 */
export function resistorRows(
  s: Sketch,
  ids: string[],
  ohms: number,
  from: At[] | number,
  to: At[],
  x: number,
) {
  const pin = (at: At) => (typeof at === "string" ? s.pin(at) : at);
  const b = to.map(pin);
  const m = Math.floor((ids.length - 1) / 2);
  ids.forEach((id, k) => s.add(id, "resistor", [x, b[k][1] + 20 * (k - m)], { params: { ohms } }));
  const ends = (n: number) => ids.map((id) => s.pin(`${id}.${n}`));
  if (typeof from !== "number") fan(s, from.map(pin), ends(1));
  else {
    s.wire(...ends(1).map(([, y]): Pt => [from, y]));
    ends(1).forEach(([, y], k) => s.wire([from, y], `${ids[k]}.1`));
  }
  return fan(s, ends(2), b);
}

/** An example of `category`, built on a fresh sketch named after its id. */
export const exampleOf =
  (category: Category) =>
  (
    id: string,
    title: string,
    level: Level,
    tags: string[],
    keywords: string,
    description: string,
    build: (s: Sketch) => Sketch,
    hint?: string,
  ): Example => ({
    id,
    title,
    description,
    category,
    keywords,
    level,
    tags,
    ...(hint ? { hint } : {}),
    build: () => build(new Sketch(`${id}.mcusim`)).done(),
  });

/** ±12 V from two stacked sources, the upper + pin at `top`; the nets are vcc and vee. */
export function rails(s: Sketch, [x, y]: Pt, volts = 12): Sketch {
  return s
    .add("VP", "dcVoltage", [x, y + 40], { params: { volts } })
    .add("VN", "dcVoltage", [x, y + 160], { params: { volts } })
    .label("VP.1", "vcc")
    .label("VN.2", "vee")
    .wire("VP.2", "VN.1")
    .wire([x, y + 100], [x + 60, y + 100])
    .ground([x + 60, y + 100]);
}

/** Op-amp `id` on the vcc / vee rails. */
export const powered = (s: Sketch, id: string) => s.label(`${id}.4`, "vcc").label(`${id}.5`, "vee");

/** A scope at `at` with net `b` on channel B; the caller wires channel A. */
export const scope = (s: Sketch, at: Pt, b: string) =>
  s.add("OSC1", "scope", at).label("OSC1.B", b).ground("OSC1.REF");
