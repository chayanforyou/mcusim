/**
 * Documents saved before the oscilloscope, logic analyser and virtual terminal parts were removed
 * (the dock's Scope, Logic and Serial tabs replaced them). On load each such part is dropped, each connected
 * channel becomes a stored probe (`Schematic.probes` for scope channels A to D, in order;
 * `Schematic.logic` for analyser inputs D0 to D7), and the wires, net labels and ground
 * symbols that only led to the part go with it. A virtual terminal leaves nothing behind: a serial
 * probe reads and sends on the same nets.
 *
 * The first scope's channel scales, offsets, couplings and trigger move to
 * `Schematic.scopeSettings` on the dock channel each probe lands on; the first analyser's
 * thresholds and decoder to `Schematic.logicSettings`. A scope's REF input (a differential
 * reference) and the parts' floating windows have no place in the dock and are dropped.
 */
import { pinNamesOf } from "@/parts/registry";
import { addPoints, distToSegment, samePoint, pointKey, rotate, type Pt, type Rot } from "./geometry";
import {
  DECODERS,
  SCOPE_CHANNELS,
  type ChannelSettings,
  type DecoderName,
  type LogicSettings,
  type Part,
  type Schematic,
  type ScopeSettings,
  type Wire,
} from "./model";
import { connectivity, isGroundName, pinPositions } from "./netlist";

/** The removed kinds and their pin offsets (as last drawn); the scope's REF (pin 5) is no channel. */
const LEGACY: Record<string, { pins: Pt[]; channels: number; into: "probes" | "logic" }> = {
  scope: {
    pins: [
      [-80, -60],
      [-80, -20],
      [-80, 20],
      [-80, 60],
      [0, 100],
    ],
    channels: 4,
    into: "probes",
  },
  logicAnalyzer: {
    pins: [...Array(8).keys()].map((k): Pt => [-60, -70 + 20 * k]),
    channels: 8,
    into: "logic",
  },
  // RX, TX, RTS, CTS: no stored channels.
  terminal: { pins: [0, 1, 2, 3].map((k): Pt => [-60, -30 + 20 * k]), channels: 0, into: "logic" },
};

/** A removed instrument as it was in the file: where its pins were, its settings. */
export interface LegacyInstrument {
  kind: keyof typeof LEGACY;
  pins: Pt[];
  params: Record<string, number>;
}

export const isLegacyKind = (kind: unknown): kind is LegacyInstrument["kind"] =>
  typeof kind === "string" && Object.hasOwn(LEGACY, kind);

/** A raw part of a removed kind (its position and rotation already checked). */
export const legacyInstrument = (
  kind: LegacyInstrument["kind"],
  at: Pt,
  rot: Rot,
  params: unknown,
): LegacyInstrument => ({
  kind,
  pins: LEGACY[kind].pins.map((o) => addPoints(at, rotate(o, rot))),
  params: Object.fromEntries(
    Object.entries(params && typeof params === "object" ? params : {}).filter(
      (e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]),
    ),
  ),
});

/** The parts' decoders by their old setting (0: none). */
const OLD_DECODERS: (DecoderName | null)[] = [null, "UART", "SPI", "I2C"];

const isMark = (part: Part) => part.kind === "label" || part.kind === "ground";

/**
 * `s` (already without the instruments) with the channels of `old` as stored probes, and
 * without the wires, labels and grounds that only led to an instrument pin.
 */
export function dropInstruments(schematic: Schematic, old: LegacyInstrument[]): Schematic {
  if (old.length === 0) return schematic;
  const before = connectivity(schematic);
  // The net at a point: on a pin, a wire end or inside a wire.
  const netAt = (pt: Pt) =>
    before.netAt.get(pointKey(pt)) ??
    before.netAt.get(
      pointKey(schematic.wires.find((wire) => distToSegment(pt, wire.a, wire.b) < 1e-9)?.a ?? [NaN, NaN]),
    );
  // Per channel, the names that could stand for its net once the instrument is gone: its
  // labels' text, then the pins of the parts on it.
  const refsOf = (net: string): string[] => [
    ...schematic.parts
      .filter((part) => part.kind === "label" && before.nets[part.id]?.[0] === net)
      .map((part) => part.text ?? ""),
    ...schematic.parts
      .filter((part) => !isMark(part))
      .flatMap((part) =>
        (before.nets[part.id] ?? []).flatMap((n, k) =>
          n === net ? [`${part.id}.${pinNamesOf(part)?.[k] ?? k + 1}`] : [],
        ),
      ),
  ];
  // Each connected channel: what can name it, its instrument and pin.
  type Channel = { refs: string[]; inst: LegacyInstrument; pin: number };
  const wanted = { probes: [] as Channel[], logic: [] as Channel[] };
  for (const inst of old) {
    const def = LEGACY[inst.kind];
    inst.pins.slice(0, def.channels).forEach((pt, pin) => {
      const net = netAt(pt);
      if (net && !isGroundName(net)) wanted[def.into].push({ refs: refsOf(net), inst, pin });
    });
  }

  // Prune from each instrument pin: a dead end (no other wire there, no part but labels and
  // grounds) loses its labels, grounds and wire, and the wire's far end is looked at next.
  let wires: Wire[] = schematic.wires;
  let parts: Part[] = schematic.parts;
  const todo = old.flatMap((i) => i.pins);
  while (todo.length) {
    const pt = todo.pop()!;
    const touching = wires.filter((wire) => distToSegment(pt, wire.a, wire.b) < 1e-9);
    const there = parts.filter((part) => pinPositions(part).some((q) => samePoint(q, pt)));
    if (touching.length > 1 || there.some((part) => !isMark(part))) continue;
    const w = touching[0];
    if (w && !samePoint(w.a, pt) && !samePoint(w.b, pt)) continue;
    parts = parts.filter((part) => !there.includes(part));
    if (!w) continue;
    const far = samePoint(w.a, pt) ? w.b : w.a;
    // Something joining the wire part way (a wire's end, a part's pin) keeps the wire from
    // there on; only the stretch out to the instrument goes.
    const inside = (q: Pt) => !samePoint(q, w.a) && !samePoint(q, w.b) && distToSegment(q, w.a, w.b) < 1e-9;
    const joints = [
      ...wires.filter((x) => x !== w).flatMap((x) => [x.a, x.b]),
      ...parts.filter((part) => !isMark(part)).flatMap(pinPositions),
    ].filter(inside);
    const dist = (q: Pt) => Math.hypot(q[0] - pt[0], q[1] - pt[1]);
    const cut = joints.sort((a, b) => dist(a) - dist(b))[0];
    const onCut = (q: Pt) => distToSegment(q, pt, cut ?? far) < 1e-9 && !samePoint(q, cut ?? far);
    parts = parts.filter((part) => !(isMark(part) && pinPositions(part).some(onCut)));
    wires = wires.flatMap((x) => (x !== w ? [x] : cut ? [{ ...w, a: cut, b: far }] : []));
    if (!cut) todo.push(far);
  }
  const out: Schematic = { ...schematic, parts, wires };

  // Keep the first name of each channel that still names its net.
  const after = connectivity(out);
  const names = new Set(Object.values(after.nets).flat());
  const resolve = (refs: string[]): string | undefined =>
    refs.find((r) => {
      const dot = r.indexOf(".");
      return dot < 0 ? names.has(r) : parts.some((part) => part.id === r.slice(0, dot));
    });
  // Where each channel lands: its index in the stored list (the dock channel), or -1.
  const landed = { probes: new Map<Channel, number>(), logic: new Map<Channel, number>() };
  for (const into of ["probes", "logic"] as const) {
    const named = wanted[into].map((c) => [c, resolve(c.refs)] as const);
    const refs = [
      ...new Set([...named.flatMap(([, r]) => r ?? []), ...(schematic[into] ?? []).flatMap((r) => r ?? [])]),
    ];
    for (const [c, r] of named) landed[into].set(c, r ? refs.indexOf(r) : -1);
    if (refs.length) out[into] = refs;
  }
  const scope = scopeSettings(
    old.find((i) => i.kind === "scope"),
    landed.probes,
  );
  if (scope) out.scopeSettings = scope;
  const logic = logicSettings(
    old.find((i) => i.kind === "logicAnalyzer"),
    landed.logic,
  );
  if (logic) out.logicSettings = logic;
  return out;
}

/** A scope part's settings on the dock channels its channels landed on (`at`: pin to index). */
function scopeSettings(
  inst: LegacyInstrument | undefined,
  at: Map<{ inst: LegacyInstrument; pin: number }, number>,
): ScopeSettings | undefined {
  if (!inst) return undefined;
  const p = inst.params;
  const dock = new Map([...at].filter(([c]) => c.inst === inst).map(([c, k]) => [c.pin, SCOPE_CHANNELS[k]]));
  const out: ScopeSettings = {};
  const channels: NonNullable<ScopeSettings["channels"]> = {};
  SCOPE_CHANNELS.forEach((c, pin) => {
    const to = dock.get(pin);
    if (!to) return;
    const ch: ChannelSettings = {};
    if (p[`div${c}`] > 0) ch.div = p[`div${c}`];
    if (p[`offset${c}`]) ch.offset = p[`offset${c}`];
    if (p[`ac${c}`] >= 0.5) ch.ac = true;
    if (Object.keys(ch).length) channels[to] = ch;
  });
  if (Object.keys(channels).length) out.channels = channels;
  // The part triggered on A, rising through 0 V, unless set otherwise.
  const source = dock.get((p.trigSource ?? 1) - 1);
  if (source) out.trigger = { channel: source, rising: (p.trigEdge ?? 0) < 0.5, level: p.trigLevel ?? 0 };
  return Object.keys(out).length ? out : undefined;
}

/** A logic analyser part's thresholds and decoder, its inputs as dock channels. */
function logicSettings(
  inst: LegacyInstrument | undefined,
  at: Map<{ inst: LegacyInstrument; pin: number }, number>,
): LogicSettings | undefined {
  if (!inst) return undefined;
  const p = inst.params;
  const dock = new Map([...at].filter(([c]) => c.inst === inst).map(([c, k]) => [c.pin, k]));
  // The part's own defaults were 1.5 V and 3.5 V.
  const out: LogicSettings = { thresholds: { low: p.low ?? 1.5, high: p.high ?? 3.5 } };
  const name = OLD_DECODERS[p.decoder ?? 0];
  if (name) {
    out.decoder = {
      name,
      inputs: DECODERS[name].map((_, k) => dock.get(p[`role${k}`] ?? k) ?? -1),
      ...(name === "UART" ? { baud: p.baud ?? 9600 } : {}),
      ...(name === "SPI" ? { spiMode: p.spiMode ?? 0 } : {}),
    };
  }
  return out;
}
