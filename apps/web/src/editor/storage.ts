/**
 * Persistence: autosave in IndexedDB and `.mcusim` files (JSON inside).
 * Files are validated on load; anything malformed is rejected with a message.
 */
import { saveName } from "@/lib/fileName";
import { PARTS, type PartKind } from "@/parts/registry";
import type { Pt } from "./geometry";
import {
  NAME_SIDES,
  DECODERS,
  SCOPE_CHANNELS,
  type ChannelSettings,
  type DecoderName,
  type LogicSettings,
  type PanelLayout,
  type Part,
  type Schematic,
  type ScopeChannel,
  type ScopeSettings,
  type SerialProbe,
  type SimSettings,
  type Wire,
} from "./model";
import { dropInstruments, isLegacyKind, legacyInstrument, type LegacyInstrument } from "./legacyInstruments";
import { parseNote } from "./notes";
import { fixPinouts } from "./pinoutFix";

const DB = "mcusim";
const STORE = "documents";
const AUTOSAVE = "autosave";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPt = (v: unknown): v is Pt => Array.isArray(v) && v.length === 2 && v.every(isNum);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A non-empty id not seen before; it is added to `seen`. */
const freshId = (v: unknown, seen: Set<string>): v is string =>
  typeof v === "string" && v !== "" && !seen.has(v) && !!seen.add(v);

/**
 * Pin-layout revision written into every saved document. 2: microcontrollers
 * drawn as their package. A document without it keeps its microcontrollers on
 * the old port-only layout (`Part.pinout`), so every wire stays on its pin.
 * 3: the dsPIC30F2010 and PIC16F887 packages corrected to their datasheets;
 * a revision-2 document is carried over pin by name (see pinoutFix.ts).
 * 4: the Blue Pill and Black Pill B12…3.3 row un-mirrored and the DS1307
 * Tiny RTC given its 7-pin header; older documents are carried over the same way.
 * 5: the MAX7219 "Module wiring" setting, FC-16 for new parts; a part of an
 * older document lacks it and keeps the generic layout (`ParamDef.before`).
 * 6: the ESP-01 and ESP-01S became one row of six terminals (GPIO0 GPIO1 TX
 * RX GPIO2 GPIO3); IO0, IO2, TX and RX carry over by name, wires on the
 * removed EN, RST, VCC and GND are cut back with a note (see pinoutFix.ts).
 * 7: microcontroller boards' header pins moved to the end of a lead out of
 * the board edge; carried over by name the same way.
 * 8: microcontroller packages (ATmega328P, PIC, dsPIC) widened so their pin
 * names fit at full size; pins moved outward on their rows, carried over by
 * name the same way.
 * 9: the MAX7219 "Module wiring" default became generic (DIN on the left); a
 * part of a revision 5–8 document without the setting stays FC-16, written
 * out explicitly on load (`ParamDef.before`); no pins move.
 * 10: the relay redrawn with its coil above its contacts, the 555 with RESET
 * on the left; pins carried over by name the same way.
 * 11: the tri-state buffer redrawn with its enable pin above; one of an older
 * document is loaded flipped, which keeps the pin below, so no pins move.
 */
export const GEOMETRY = 11;

/** `s` as it is written to a file, the autosave or a share link. */
export const withGeometry = (s: Schematic): Schematic => ({ ...s, geometry: GEOMETRY });

/** Parse and validate a schematic from JSON text (or an already parsed value). */
export function parseSchematic(input: string | unknown): Schematic {
  const v = (typeof input === "string" ? JSON.parse(input) : input) as Partial<Schematic>;
  if (!isObj(v) || v.version !== 1) throw new Error("not an mcusim file (version 1)");
  if (typeof v.name !== "string" || !Array.isArray(v.parts) || !Array.isArray(v.wires)) {
    throw new Error("file is missing name, parts or wires");
  }
  if (v.geometry !== undefined && !isNum(v.geometry)) throw new Error("bad geometry revision");
  const geometry = v.geometry ?? 1;
  const oldLayout = geometry < 2;
  const ids = new Set<string>();
  // Oscilloscope and logic analyser parts were removed: they become stored probes.
  const instruments: LegacyInstrument[] = [];
  const parts = v.parts.flatMap((p: Partial<Part>, i): Part[] => {
    const where = `part ${i + 1}`;
    if (!isObj(p)) throw new Error(`${where}: not an object`);
    if (!freshId(p.id, ids)) throw new Error(`${where}: missing or duplicate id`);
    if (typeof p.kind !== "string" || !(Object.hasOwn(PARTS, p.kind) || isLegacyKind(p.kind))) {
      throw new Error(`${where}: unknown kind ${String(p.kind)}`);
    }
    if (!isPt(p.at) || ![0, 1, 2, 3].includes(p.rot as number)) throw new Error(`${where}: bad position`);
    if (isLegacyKind(p.kind)) {
      ids.delete(p.id as string);
      instruments.push(legacyInstrument(p.kind, p.at, p.rot!, p.params));
      return [];
    }
    if (p.params != null && !isObj(p.params)) throw new Error(`${where}: bad parameters`);
    const params = { ...(p.params ?? {}) };
    // A parameter added after the file was saved takes its default, or the
    // old behaviour's value where the default would change the part.
    for (const d of PARTS[p.kind as PartKind].params)
      params[d.key] ??= d.before?.find((b) => geometry < b.revision)?.value ?? d.default;
    for (const [k, value] of Object.entries(params)) {
      if (!isNum(value)) throw new Error(`${where}: parameter ${k} must be a number`);
    }
    if (p.model !== undefined && typeof p.model !== "string") throw new Error(`${where}: bad model name`);
    const ports = p.ports;
    if (ports !== undefined && !(Array.isArray(ports) && ports.every((x) => typeof x === "string"))) {
      throw new Error(`${where}: bad subcircuit ports`);
    }
    // Before model presets, a diode carried only IS and N: keep that behaviour.
    const model = p.kind === "diode" && p.model === undefined && "is" in params ? "Ideal-ish" : p.model;
    if (p.text !== undefined && typeof p.text !== "string")
      throw new Error(`${where}: text must be a string`);
    const textError = PARTS[p.kind as PartKind].text?.validate(p.text ?? "");
    if (textError) throw new Error(`${where}: ${textError}`);
    if (p.pinout !== undefined && p.pinout !== "ports") throw new Error(`${where}: bad pinout`);
    // A flag has no other face; an old tri-state buffer had its enable pin below.
    const flip = p.kind !== "label" && (p.flip === true || (p.kind === "tristate" && geometry < 11));
    const portsLayout = p.pinout === "ports" || (oldLayout && PARTS[p.kind as PartKind].portsLayout);
    return [
      {
        id: p.id,
        kind: p.kind,
        at: p.at,
        rot: p.rot!,
        ...(flip ? { flip } : {}),
        params,
        ...(p.text ? { text: p.text } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(ports ? { ports } : {}),
        ...(portsLayout ? { pinout: "ports" as const } : {}),
        // Only a view: an unknown side is dropped.
        ...(NAME_SIDES.includes(p.nameSide!) ? { nameSide: p.nameSide } : {}),
      },
    ];
  });
  const wireIds = new Set<string>();
  const wires = v.wires.map((w: Partial<Wire>, i): Wire => {
    if (!isObj(w) || !isPt(w.a) || !isPt(w.b)) throw new Error(`wire ${i + 1}: bad wire`);
    if (!freshId(w.id, wireIds)) throw new Error(`wire ${i + 1}: missing or duplicate id`);
    return { id: w.id, a: w.a, b: w.b };
  });
  if (v.spice !== undefined && typeof v.spice !== "string") throw new Error("bad SPICE library text");
  const panels = parsePanels(v.panels, ids);
  const sim = parseSim(v.sim);
  const probes = parseChannels(v.probes);
  const logic = parseRefs(v.logic);
  const serial = parseSerial(v.serial);
  const scopeSettings = parseScopeSettings(v.scopeSettings);
  const logicSettings = parseLogicSettings(v.logicSettings);
  if (v.notes !== undefined && !Array.isArray(v.notes)) throw new Error("bad notes");
  const noteIds = new Set<string>();
  const notes = (v.notes ?? []).map((n, i) => {
    const note = parseNote(n, `note ${i + 1}`);
    if (!freshId(note.id, noteIds)) throw new Error(`note ${i + 1}: duplicate id`);
    return note;
  });
  const fixed = geometry < GEOMETRY ? fixPinouts(parts, wires, notes, geometry) : { parts, wires, notes };
  return dropInstruments(
    {
      version: 1,
      name: v.name,
      parts: fixed.parts,
      wires: fixed.wires,
      ...(v.spice ? { spice: v.spice } : {}),
      ...(panels ? { panels } : {}),
      ...(fixed.notes.length ? { notes: fixed.notes } : {}),
      ...(sim ? { sim } : {}),
      ...(probes ? { probes } : {}),
      ...(logic ? { logic } : {}),
      ...(serial ? { serial } : {}),
      ...(scopeSettings ? { scopeSettings } : {}),
      ...(logicSettings ? { logicSettings } : {}),
    },
    instruments,
  );
}

const isRef = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Scope probes: as `parseRefs`, with null for a free channel. */
function parseChannels(v: unknown): Schematic["probes"] {
  if (!Array.isArray(v)) return undefined;
  const refs = v
    .filter((r) => r === null || isRef(r))
    .filter((r, k, all) => r === null || all.indexOf(r) === k);
  return refs.some(isRef) ? refs : undefined;
}

/** Serial probes; malformed ones are dropped (only a view). */
function parseSerial(v: unknown): SerialProbe[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.flatMap((l): SerialProbe[] =>
    isObj(l) && isRef(l.at) && isNum(l.baud) && l.baud > 0
      ? [{ at: l.at, baud: l.baud, ...(isRef(l.sendTo) ? { sendTo: l.sendTo } : {}) }]
      : [],
  );
  return out.length ? out : undefined;
}

/** Probe references (pins, net names, "i:<id>"); malformed entries are dropped (only a view). */
function parseRefs(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = [...new Set(v.filter(isRef))];
  return out.length ? out : undefined;
}

/** Dock scope settings; malformed entries are dropped (only a view). */
function parseScopeSettings(v: unknown): ScopeSettings | undefined {
  if (!isObj(v)) return undefined;
  const out: ScopeSettings = {};
  if (isObj(v.channels)) {
    const channels: NonNullable<ScopeSettings["channels"]> = {};
    for (const c of SCOPE_CHANNELS) {
      const ch = v.channels[c];
      if (!isObj(ch)) continue;
      const s: ChannelSettings = {};
      if (isNum(ch.div) && ch.div > 0) s.div = ch.div;
      if (isNum(ch.offset) && ch.offset !== 0) s.offset = ch.offset;
      if (ch.ac === true) s.ac = true;
      if (Object.keys(s).length) channels[c] = s;
    }
    if (Object.keys(channels).length) out.channels = channels;
  }
  const t = v.trigger;
  if (isObj(t) && SCOPE_CHANNELS.includes(t.channel as ScopeChannel) && isNum(t.level)) {
    out.trigger = { channel: t.channel as ScopeChannel, rising: t.rising !== false, level: t.level };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Dock logic analyzer settings; malformed entries are dropped (only a view). */
function parseLogicSettings(v: unknown): LogicSettings | undefined {
  if (!isObj(v)) return undefined;
  const out: LogicSettings = {};
  const th = v.thresholds;
  if (isObj(th) && isNum(th.low) && isNum(th.high) && th.low <= th.high) {
    out.thresholds = { low: th.low, high: th.high };
  }
  const d = v.decoder;
  if (isObj(d) && typeof d.name === "string" && Object.hasOwn(DECODERS, d.name) && Array.isArray(d.inputs)) {
    const name = d.name as DecoderName;
    const inputs = DECODERS[name].map((_, k) => {
      const n = (d.inputs as unknown[])[k];
      return isNum(n) && Number.isInteger(n) && n >= 0 ? n : -1;
    });
    out.decoder = {
      name,
      inputs,
      ...(isNum(d.baud) && d.baud > 0 ? { baud: d.baud } : {}),
      ...([0, 1, 2, 3].includes(d.spiMode as number) ? { spiMode: d.spiMode as number } : {}),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Simulation settings; a malformed one is dropped (the run then picks it from the circuit). */
function parseSim(v: unknown): SimSettings | undefined {
  if (!isObj(v)) return undefined;
  const out: SimSettings = {};
  if (isNum(v.window) && v.window > 0) out.window = v.window;
  if (isNum(v.maxStep) && v.maxStep > 0) out.maxStep = v.maxStep;
  if (v.start === "op" || v.start === "zero") out.start = v.start;
  if ((isNum(v.speed) && v.speed > 0) || v.speed === "max") out.speed = v.speed;
  return Object.keys(out).length ? out : undefined;
}

/** Panel layouts; ones for parts that are gone, or malformed, are dropped (they are only a view). */
function parsePanels(v: unknown, ids: Set<string>): Schematic["panels"] {
  if (!v || typeof v !== "object") return undefined;
  const out: NonNullable<Schematic["panels"]> = {};
  for (const [id, l] of Object.entries(v as Record<string, Partial<PanelLayout>>)) {
    if (!ids.has(id) || !l || ![l.x, l.y, l.w, l.h].every(isNum)) continue;
    out[id] = {
      float: l.float === true,
      x: l.x!,
      y: l.y!,
      w: l.w!,
      h: l.h!,
      ...(l.openOnRun ? { openOnRun: true } : {}),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Start a browser download of `s` as a `.mcusim` file. Typed as plain bytes, not JSON, so that no
 * browser adds `.json` to the name.
 */
export function downloadSchematic(s: Schematic) {
  const blob = new Blob([JSON.stringify(withGeometry(s), null, 2)], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), {
    href: url,
    download: saveName(s.name),
  });
  a.click();
  URL.revokeObjectURL(url);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** Where an autosave that failed validation is kept, so it is never overwritten. */
export const AUTOSAVE_BACKUP = "autosave-rejected";

/** A key-value store; the default is the IndexedDB object store. */
export interface KeyStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

const idb: KeyStore = {
  get: (key) => tx("readonly", (s) => s.get(key)),
  put: async (key, value) => void (await tx("readwrite", (s) => s.put(value, key))),
};

export interface LoadedAutosave {
  /** The autosaved document, if there is a valid one. */
  doc: Schematic | null;
  /** Whether autosaving may overwrite the stored document. */
  canSave: boolean;
  /** Why the autosave was not opened, for the user. */
  error?: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Read the autosave. One that fails validation is copied to `AUTOSAVE_BACKUP` first; if that
 * copy, or the read itself, fails, autosave is turned off so the stored document is not lost.
 */
export async function loadAutosave(store: KeyStore = idb): Promise<LoadedAutosave> {
  let raw: unknown;
  try {
    raw = await store.get(AUTOSAVE);
  } catch (e) {
    return { doc: null, canSave: false, error: `Autosave is off: could not read saved data (${message(e)})` };
  }
  if (!raw) return { doc: null, canSave: true };
  try {
    return { doc: parseSchematic(raw), canSave: true };
  } catch (e) {
    const why = `The autosaved circuit could not be opened (${message(e)})`;
    try {
      await store.put(AUTOSAVE_BACKUP, raw);
      return {
        doc: null,
        canSave: true,
        error: `${why}; it is kept in browser storage as "${AUTOSAVE_BACKUP}"`,
      };
    } catch {
      return { doc: null, canSave: false, error: `${why}. Autosave is off so it is not overwritten` };
    }
  }
}

export function saveAutosave(s: Schematic, store: KeyStore = idb): Promise<void> {
  return store.put(AUTOSAVE, withGeometry(s));
}
