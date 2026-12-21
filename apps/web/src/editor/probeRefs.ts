/**
 * The probes of a document (`Schematic.probes`, `logic`, `serial`) name pins, net labels and
 * parts rather than nets, so they stay on their wire when an edit renumbers the automatic net
 * names. Here they are resolved to nets, made from nets, and carried through edits.
 */
import { PARTS, pinNamesOf } from "@/parts/registry";
import type { Part, ProbeSet, Schematic, SerialProbes } from "./model";
import { connectivity, isGroundName } from "./netlist";
import { pinOf } from "./pinRef";

/** Nets on each part's pins (`Connectivity.nets`). */
type Nets = Record<string, string[]>;

const isCurrent = (ref: string) => ref.startsWith("i:");
/** The part that `ref` names a pin or the current of, if it is in `parts`. */
const partOf = (parts: Part[], ref: string): Part | undefined => {
  const id = isCurrent(ref) ? ref.slice(2) : ref.slice(0, Math.max(0, ref.indexOf(".")));
  return parts.find((p) => p.id === id);
};
const isMark = (p: Part) => PARTS[p.kind].netLabel || PARTS[p.kind].ground;

/**
 * Scope keys for `refs` on the document `s` whose pins are on `nets`: "U1.out" or "R1.2" is the
 * net on that pin, a bare name is that net, "i:R1" is R1's current. References to missing parts,
 * pins or nets, and to ground, are dropped; duplicates once.
 */
export function probeKeys(s: Schematic, nets: Nets, refs: (string | null)[] = []): string[] {
  const known = new Set(Object.values(nets).flat());
  return [...new Set(refs.flatMap((ref) => (ref && keyOf(s, nets, known, ref)) || []))];
}

function keyOf(s: Schematic, nets: Nets, known: Set<string>, ref: string): string | null {
  const part = partOf(s.parts, ref);
  if (isCurrent(ref)) return part ? ref : null;
  let net: string | undefined = ref;
  if (ref.indexOf(".") > 0) {
    const at = pinOf(s.parts, ref);
    net = at ? nets[at.part.id]?.[at.pin] : undefined;
  }
  return net && known.has(net) && !isGroundName(net) ? `v:${net}` : null;
}

/** The scope's traces for `refs`: each on the channel of its place in the list (null: a free one). */
export function probeSlots(s: Schematic, nets: Nets, refs: (string | null)[] = []) {
  const keys = refs.map((ref) => probeKeys(s, nets, [ref])[0]);
  return keys.flatMap((key, slot) => (key && keys.indexOf(key) === slot ? [{ key, slot }] : []));
}

/** A pin on `net`, as a reference; for a net with labels only, its name. */
function refTo(s: Schematic, nets: Nets, net: string): string | null {
  for (const p of s.parts) {
    if (isMark(p)) continue;
    const k = nets[p.id]?.indexOf(net) ?? -1;
    if (k < 0) continue;
    const names = pinNamesOf(p);
    const name = names?.[k];
    // A name that reads as a pin number, or that another pin has too, does not tell which pin.
    return `${p.id}.${name && !/^\d+$/.test(name) && names.indexOf(name) === k ? name : k + 1}`;
  }
  return s.parts.some((p) => nets[p.id]?.includes(net)) ? net : null;
}

/** The reference for scope key `key`: the one in `old` that already stands for it, else a new one. */
export function refFor(s: Schematic, nets: Nets, key: string, old: (string | null)[] = []): string | null {
  const kept = old.find((ref) => ref && probeKeys(s, nets, [ref])[0] === key);
  return kept ?? (isCurrent(key) ? key : refTo(s, nets, key.slice(2)));
}

/** `s` with the given probe lists replaced; empty ones are left out of the document. */
export function withProbes(s: Schematic, set: ProbeSet): Schematic {
  const next: Schematic = { ...s, ...set };
  for (const k of ["probes", "logic"] as const) if (!next[k]?.some(Boolean)) delete next[k];
  if (!next.serial?.rx && !next.serial?.tx) delete next.serial;
  return next;
}

function mapSerial({ baud, ...pins }: SerialProbes, f: (ref: string) => string | null): SerialProbes {
  const [rx, tx] = [pins.rx && f(pins.rx), pins.tx && f(pins.tx)];
  return { baud, ...(rx ? { rx } : {}), ...(tx ? { tx } : {}) };
}

/** `s` with every probe's reference passed through `f` (null: the probe goes, others keep their channel). */
function mapRefs(s: Schematic, f: (ref: string) => string | null): Schematic {
  if (!s.probes && !s.logic && !s.serial) return s;
  return withProbes(s, {
    probes: s.probes?.map((r) => r && f(r)),
    logic: s.logic?.flatMap((r) => f(r) ?? []),
    serial: s.serial && mapSerial(s.serial, f),
  });
}

/** `after`, in which part `id` was renamed `newId`, with its probes naming it so. */
export const renameInProbes = (after: Schematic, id: string, newId: string): Schematic =>
  mapRefs(after, (ref) =>
    ref === `i:${id}` ? `i:${newId}` : ref.startsWith(`${id}.`) ? `${newId}${ref.slice(id.length)}` : ref,
  );

/**
 * `after`, which `before` became by deleting parts or changing a net label, with each probe still
 * on its wire: one that named what is gone names another pin there. A probe goes when no pin or
 * label is left on its net, or the part whose current it showed was deleted.
 */
export function followProbes(before: Schematic, after: Schematic): Schematic {
  if (!before.probes && !before.logic && !before.serial) return after;
  const [was, now] = [connectivity(before).nets, connectivity(after).nets];
  const left = { ...before, parts: before.parts.filter((p) => after.parts.some((q) => q.id === p.id)) };
  return mapRefs(after, (ref) => {
    if (isCurrent(ref) || probeKeys(after, now, [ref]).length)
      return partOf(after.parts, ref) || !isCurrent(ref) ? ref : null;
    const key = probeKeys(before, was, [ref])[0];
    return key ? refTo(left, was, key.slice(2)) : ref;
  });
}
