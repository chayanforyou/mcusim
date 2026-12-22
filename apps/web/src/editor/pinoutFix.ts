/**
 * Loading files saved before pin layouts were corrected against their
 * makers' documents. Revision 3:
 *
 * - dsPIC30F2010: pins 17 and 18 were swapped (now 17 RF3, 18 RF2; DS70118J).
 * - PIC16F887: the package list started at pin 26 (now pin 1 is RE3/MCLR; DS41291D).
 *
 * Revision 4:
 *
 * - Blue Pill and Black Pill: the B12…3.3 header row was drawn mirrored (now
 *   3.3 at the SWD end; stm32-base.org, WeAct STM32F4x1 pinout).
 * - DS1307 "Tiny RTC": the 5-pin list SQ SCL SDA VCC GND became the board's
 *   7-pin header SQ DS SCL SDA VCC GND BAT (de-facto, see rtc.tsx).
 *
 * Revision 6:
 *
 * - ESP-01 and ESP-01S: the 2×4 header (TX EN RST VCC / GND IO2 IO0 RX)
 *   became the owner's six-terminal row GPIO0 GPIO1 TX RX GPIO2 GPIO3 along
 *   the bottom edge (see boards.ts). IO0, IO2, TX and RX carry over by name
 *   (GPIO0, GPIO2, TX, RX); EN, RST, VCC and GND are gone.
 * - MAX7219: DOUT, a single pin beside the board, moved into the new output
 *   header (VCC GND DOUT CS CLK) opposite the input header; the other four
 *   output pins are new.
 *
 * Revision 7:
 *
 * - Microcontroller boards (Uno, Nano, Pro Mini, Blue and Black Pill,
 *   NodeMCU, D1 mini, ESP32 DevKit): each header pin moved from its pad to
 *   the end of a lead out of the board's nearest edge (boards.ts,
 *   `leadsOut`). Every pin keeps its name; the Pro Mini's A4–A7 stay on their pads.
 *
 * Revision 8:
 *
 * - Microcontroller packages (ATmega328P, PIC, dsPIC drawn as their DIP):
 *   the box widened until every pin name fits at full size (chips.ts,
 *   `dipX`), so each pin moved straight out from x ±`BOX_X` to the new
 *   width, same row. Packages that already fitted did not move.
 *
 * Revision 10:
 *
 * - Relay: redrawn with the coil above its contacts, so every pin moved
 *   (coil pins on top, NC, common and NO below). Names are unchanged.
 * - 555 timer: RESET moved from the top to the left side, VCC to the middle
 *   of the top. Names are unchanged.
 *
 * A file gets every correction made after the revision it was saved at, the
 * latest undone first (a revision-3 Blue Pill gets revisions 4 and 7).
 * The user wired those parts by the pin names drawn, and the simulation
 * mapped them by name, so every connection stays on the pin of the same name,
 * now at its corrected place:
 *
 * - A net label or ground on a moved pin moves with it (turned outward).
 * - A wire ending on a moved pin is cut back one grid step and gets a net
 *   label on its new end; the same label goes on the pin at its new place.
 *   The label takes the net's name where the user's labels named it (a
 *   ground symbol for ground), else `<part>.<pin>`. A wire one step long is dropped and the label goes on its far
 *   end. Rerouting wires instead would cross pins of other names (the
 *   PIC16F887 moves every pin), so labels carry the connection.
 * - A wire running through a moved pin is cut there: one grid step on each
 *   side goes, and both cut ends get the label. A wire from one moved pin to
 *   another goes, and both pins get the same label.
 * - Another part's pin touching a moved pin cannot be pulled away. It stays,
 *   and a red note next to it asks the user to check that connection, so
 *   nothing is rewired to a pin of another name without a visible warning.
 * - A removed pin takes nothing along: a wire ending on it is cut back one
 *   grid step, and a red note at its old place says the pin no longer exists
 *   (as does anything else left touching that place).
 * - A new pin whose place a wire or another part's pin already touches would
 *   join that net unseen: a red note there asks the user to check it.
 */
import { addPoints, samePoint, GRID, pointKey, onSegmentInterior, type Pt, type Rot } from "./geometry";
import { orient } from "./orient";
import type { Note, Part, Wire } from "./model";
import { connectivity, GROUND_NET, pinPositions } from "./netlist";
import { pinNamesOf, pinOffsets } from "@/parts/registry";
import { legacyDout } from "@/parts/max7219";
import {
  BLACK_PILL,
  BLUE_PILL,
  D1_MINI,
  ESP32_DEVKIT,
  NANO,
  NODEMCU,
  PRO_MINI,
  UNO,
  type Board,
} from "@/parts/boards";
import { rtcType } from "@/parts/rtc";
import { BOX_X } from "@/parts/chips";

/**
 * A corrected pin layout, made at revision `since`: for each current pin
 * index `k`, given every pin's current offset and the part, the offset (part coordinates)
 * it had before (null for a pin that did not exist); the pins it removed, by
 * name and old offset; and the direction a pin at `offset` leaves the body.
 */
interface Correction {
  since: number;
  applies: (part: Part) => boolean;
  oldOffset: (k: number, offsets: (Pt | null)[], part: Part) => Pt | null;
  removed?: [name: string, offset: Pt][];
  out: (offset: Pt, part: Part) => Pt;
}

/** `oldOffset` of a layout whose pins changed places among themselves: current pin `k` sat at pin `index(k, n)`. */
const byIndex =
  (index: (k: number, n: number) => number | null) =>
  (k: number, offsets: (Pt | null)[]): Pt | null => {
    const j = index(k, offsets.length);
    return j === null ? null : offsets[j];
  };

/** Package pins leave the body sideways. */
const sideways = ([x]: Pt): Pt => [Math.sign(x), 0];
/** The 20-pin top row of the STM32 pill boards, mirrored at revision 4. */
const PILL_ROW = 20;
/** Tiny RTC: current pin (SQ DS SCL SDA VCC GND BAT) → its revision-3 pin (SQ SCL SDA VCC GND). */
const DS1307_OLD = [0, null, 1, 2, 3, 4, null];
/** ESP-01 / ESP-01S revision-5 header places: two columns of four, 0.1" apart (boards.ts, before revision 6). */
const ESP01_OLD: Record<string, Pt> = Object.fromEntries(
  ["TX", "EN", "RST", "VCC", "GND", "IO2", "IO0", "RX"].map((n, k) => [
    n,
    [k < 4 ? -80 : -60, 40 + 20 * (k % 4)],
  ]),
);
/** Current ESP-01 pins (GPIO0 GPIO1 TX RX GPIO2 GPIO3) → their revision-5 names. */
const ESP01_WAS = ["IO0", null, "TX", "RX", "IO2", null];
/** Boards whose header pins left the board at revision 7. */
const LEADS_OUT: Partial<Record<string, Board>> = {
  arduinoUno: UNO,
  arduinoNano: NANO,
  arduinoProMini: PRO_MINI,
  bluePill: BLUE_PILL,
  blackPill: BLACK_PILL,
  nodemcu: NODEMCU,
  d1mini: D1_MINI,
  esp32devkit: ESP32_DEVKIT,
};

/** Microcontrollers drawn as their DIP package, whose boxes widened at revision 8. */
const PACKAGED_MCUS = new Set(["atmega328p", "picmid", "dspic30f2010", "dspic30f4013"]);

/** Relay pins before revision 10: coil on the left, contacts on the right (coil 1, coil 2, common, NC, NO). */
const RELAY_OLD: Pt[] = [
  [-40, -40],
  [-40, 40],
  [60, 40],
  [40, -40],
  [80, -40],
];

/** 555 pins that moved at revision 10, by index: RESET and VCC were side by side on top. */
const TIMER_OLD: Partial<Record<number, Pt>> = { 3: [-20, -80], 7: [20, -80] };

const CORRECTIONS: Correction[] = [
  {
    since: 3,
    applies: (part) => part.kind === "dspic30f2010",
    oldOffset: byIndex((k) => (k === 16 ? 17 : k === 17 ? 16 : k)),
    out: sideways,
  },
  {
    since: 3,
    applies: (part) => part.kind === "picmid" && part.model === "PIC16F887",
    oldOffset: byIndex((k, n) => (k + 15) % n),
    out: sideways,
  },
  {
    since: 4,
    applies: (part) => part.kind === "bluePill" || part.kind === "blackPill",
    oldOffset: byIndex((k) => (k < PILL_ROW ? PILL_ROW - 1 - k : k)),
    out: ([, y]) => [0, Math.sign(y)],
  },
  {
    since: 4,
    applies: (part) => part.kind === "rtc" && rtcType(part).name === "ds1307",
    oldOffset: byIndex((k) => DS1307_OLD[k] ?? null),
    out: () => [-1, 0],
  },
  {
    since: 6,
    applies: (part) => part.kind === "esp01" || part.kind === "esp01s",
    oldOffset: (k) => {
      const was = ESP01_WAS[k];
      return was ? ESP01_OLD[was] : null;
    },
    removed: ["EN", "RST", "VCC", "GND"].map((n) => [n, ESP01_OLD[n]]),
    out: () => [0, 1],
  },
  {
    since: 6,
    applies: (part) => part.kind === "max7219",
    oldOffset: (k, offsets, part) => {
      if (k < 5) return offsets[k];
      if (k > 5) return null;
      return legacyDout(part);
    },
    out: sideways,
  },
  {
    since: 7,
    applies: (part) => part.kind in LEADS_OUT,
    oldOffset: (k, _, part) => {
      const q = LEADS_OUT[part.kind]!.pins[k];
      return q.pad ?? q.at;
    },
    // Along the lead, away from the pad.
    out: (o, part) => {
      const q = LEADS_OUT[part.kind]!.pins.find((q) => samePoint(q.at, o));
      return q?.pad ? [Math.sign(o[0] - q.pad[0]), Math.sign(o[1] - q.pad[1])] : [0, Math.sign(o[1])];
    },
  },
  {
    since: 8,
    applies: (part) => PACKAGED_MCUS.has(part.kind) && pinOffsets(part).some(([x]) => Math.abs(x) > BOX_X),
    oldOffset: (k, offsets) => {
      const o = offsets[k];
      return o && [Math.sign(o[0]) * BOX_X, o[1]];
    },
    out: sideways,
  },
  {
    since: 10,
    applies: (part) => part.kind === "relay",
    oldOffset: (k) => RELAY_OLD[k],
    out: ([, y]) => [0, Math.sign(y)],
  },
  {
    since: 10,
    applies: (part) => part.kind === "timer555",
    oldOffset: (k, offsets) => TIMER_OLD[k] ?? offsets[k],
    out: ([x, y]) => (x ? [Math.sign(x), 0] : [0, Math.sign(y)]),
  },
];

/** Every correction of `p` made after `revision`, as one (the latest undone first). */
function correctionOf(p: Part, revision: number): Correction | undefined {
  const fixes = p.pinout ? [] : CORRECTIONS.filter((c) => revision < c.since && c.applies(p));
  if (fixes.length < 2) return fixes[0];
  return {
    since: fixes[0].since,
    applies: () => true,
    oldOffset: (k, offsets, part) =>
      fixes.reduceRight((o, c) => o.map((_, j) => c.oldOffset(j, o, part)), offsets)[k],
    removed: fixes.flatMap((c) => c.removed ?? []),
    out: fixes[fixes.length - 1].out,
  };
}

interface Move {
  part: Part;
  name: string;
  /** The label text carrying the connection. */
  net: string;
  from: Pt;
  to: Pt;
  /** Rotation of a label on the pin, pointing away from the package. */
  rot: Rot;
}

/** Net-label rotation whose flag points along `d` (right, down, left, up). */
const rotToward = ([dx, dy]: Pt): Rot => (dx > 0 ? 0 : dy > 0 ? 1 : dx < 0 ? 2 : 3);
/** One grid step from `a` toward `b` (on a horizontal or vertical line). */
const stepToward = (a: Pt, b: Pt): Pt =>
  addPoints(a, [Math.sign(b[0] - a[0]) * GRID, Math.sign(b[1] - a[1]) * GRID]);
const dist = (a: Pt, b: Pt) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
const isFlag = (part: Part) => part.kind === "label" || part.kind === "ground";

/**
 * Where each pin of `p` sat in a file saved at `revision` (default 2), by
 * current pin index (null for a pin added since); null if `p` is unaffected.
 */
export function oldPinPlaces(part: Part, revision = 2): (Pt | null)[] | null {
  const fix = correctionOf(part, revision);
  if (!fix) return null;
  const offsets = pinOffsets(part);
  return offsets.map((_, k) => {
    const o = fix.oldOffset(k, offsets, part);
    return o && place(part, o);
  });
}

/** Canvas point of offset `o` of part `p`. */
const place = (part: Part, o: Pt): Pt => addPoints(part.at, orient(part, o));

/** Pins of `p` added by a correction after `revision`: name and canvas place. */
function addedOf(part: Part, revision: number) {
  const old = oldPinPlaces(part, revision);
  if (!old) return [];
  const names = pinNamesOf(part) ?? [];
  return pinPositions(part).flatMap((at, k) => (old[k] ? [] : [{ part, name: names[k], at }]));
}

/** Pins of `p` removed by a correction after `revision`: name and old canvas place. */
const removedOf = (part: Part, revision: number) =>
  (correctionOf(part, revision)?.removed ?? []).map(([name, o]) => ({ part, name, at: place(part, o) }));

function movesOf(part: Part, revision: number): Move[] {
  const old = oldPinPlaces(part, revision);
  if (!old) return [];
  const fix = correctionOf(part, revision)!;
  // Pins by their first function ("RB0/AN12" -> RB0), numbered where one repeats (VDD).
  const names = (pinNamesOf(part) ?? []).map((n) => n.split("/")[0]);
  const offsets = pinOffsets(part);
  return pinPositions(part).flatMap((to, k) => {
    const from = old[k];
    if (!from || samePoint(from, to)) return [];
    const repeated = names.filter((n) => n === names[k]).length > 1;
    const net = `${part.id}.${names[k]}${repeated ? `.${k + 1}` : ""}`;
    const rot = rotToward(orient(part, fix.out(offsets[k], part)));
    return [{ part, name: names[k], net, from, to, rot }];
  });
}

/** Parts, wires and notes of a document saved at `revision` with the later pinout corrections applied. */
export function fixPinouts(parts: Part[], wires: Wire[], notes: Note[], revision = 2) {
  const moves = parts.flatMap((part) => movesOf(part, revision));
  const removed = parts.flatMap((part) => removedOf(part, revision));
  const added = parts.flatMap((part) => addedOf(part, revision));
  if (!moves.length && !removed.length && !added.length) return { parts, wires, notes };
  const moveAt = new Map(moves.map((m) => [pointKey(m.from), m]));
  const removedAt = new Set(removed.map((r) => pointKey(r.at)));

  const taken = new Set([
    ...parts.map((part) => part.id),
    ...wires.map((wire) => wire.id),
    ...notes.map((note) => note.id),
  ]);
  const fresh = (prefix: string) => {
    let k = 1;
    while (taken.has(`${prefix}${k}`)) k++;
    taken.add(`${prefix}${k}`);
    return `${prefix}${k}`;
  };

  // Wires split at every moved pin, so each piece touches moved pins at its ends only.
  const pieces = wires.flatMap((wire): Wire[] => {
    const cuts = [...moves.map((m) => m.from), ...removed.map((r) => r.at)]
      .filter((q) => onSegmentInterior(q, wire.a, wire.b))
      .sort((p, q) => dist(wire.a, p) - dist(wire.a, q));
    const points = [wire.a, ...cuts, wire.b];
    return points.slice(1).map((b, i) => ({ id: i ? fresh(`${wire.id}.`) : wire.id, a: points[i], b }));
  });

  // Pins joined by a piece between them (a jumper) share one label name.
  const joined = new Map<Move, Move>();
  const root = (m: Move): Move => (joined.has(m) ? root(joined.get(m)!) : m);
  const labelled = new Set<Move>();
  const kept: Wire[] = [];
  const cutBack: { m: Move; pin: Pt; far: Pt; id: string }[] = [];
  for (const wire of pieces) {
    const [ma, mb] = [moveAt.get(pointKey(wire.a)), moveAt.get(pointKey(wire.b))];
    if (ma && mb) {
      if (root(ma) !== root(mb)) joined.set(root(ma), root(mb));
      labelled.add(ma).add(mb);
    } else if (ma || mb) {
      const m = (ma ?? mb)!;
      labelled.add(m);
      // A wire from a moved pin to a removed one has nothing left to carry.
      if (!removedAt.has(pointKey(ma ? wire.b : wire.a)))
        cutBack.push(
          ma ? { m, pin: wire.a, far: wire.b, id: wire.id } : { m, pin: wire.b, far: wire.a, id: wire.id },
        );
    } else if (removedAt.has(pointKey(wire.a)) !== removedAt.has(pointKey(wire.b))) {
      const [pin, far] = removedAt.has(pointKey(wire.a)) ? [wire.a, wire.b] : [wire.b, wire.a];
      const end = stepToward(pin, far);
      if (!samePoint(end, far)) kept.push({ id: wire.id, a: far, b: end });
    } else if (!removedAt.has(pointKey(wire.a))) kept.push(wire);
  }

  // The net each moved pin was on, with the moved parts left out: a net named
  // by the user's labels (or ground) keeps that name; else a new name that no
  // label of the file uses, so no other net is joined.
  const moved = new Set(moves.map((m) => m.part));
  const before = connectivity({
    version: 1,
    name: "",
    parts: parts.filter((part) => !moved.has(part)),
    wires: pieces,
  });
  const used = new Set(parts.filter((part) => part.kind === "label").map((part) => part.text));
  const names = new Map<Move, string>();
  const nameOf = (m: Move) => {
    const n = before.netAt.get(pointKey(m.from));
    if (n === GROUND_NET || (n && used.has(n))) return n;
    const r = root(m);
    if (!names.has(r)) {
      let name = r.net;
      while (used.has(name)) name += "'";
      used.add(name);
      names.set(r, name);
    }
    return names.get(r)!;
  };
  const label = (at: Pt, text: string, rot: Rot): Part =>
    text === GROUND_NET
      ? { id: fresh("GND"), kind: "ground", at, rot: 0, params: {} }
      : { id: fresh("NL"), kind: "label", at, rot, params: {}, text };

  // Each wire leaves the old pin place one grid step short, labelled; further
  // where that step lands on another pin of a moved part (a package widened
  // by one step puts its pins there). A one-step wire whose far end is such a
  // pin goes, and the labels or grounds on that end follow the pin instead.
  const movedPins = new Set([...moved].flatMap((part) => pinPositions(part).map(pointKey)));
  const follow = new Map(moves.map((m) => [pointKey(m.from), m]));
  const ends: Part[] = [];
  const carried = new Set<Move>();
  for (const { m, pin, far, id } of cutBack) {
    let end = stepToward(pin, far);
    while (!samePoint(end, far) && !samePoint(end, m.to) && movedPins.has(pointKey(end)))
      end = stepToward(end, far);
    if (samePoint(end, far) && !samePoint(far, m.to) && movedPins.has(pointKey(far))) {
      follow.set(pointKey(far), m);
      carried.add(m);
      continue;
    }
    if (!samePoint(end, far)) kept.push({ id, a: far, b: end });
    ends.push(label(end, nameOf(m), rotToward([far[0] - pin[0], far[1] - pin[1]])));
  }
  const outParts = parts.map((part) => {
    const m = isFlag(part) && follow.get(pointKey(part.at));
    return m ? { ...part, at: m.to, ...(part.kind === "label" ? { rot: m.rot } : {}) } : part;
  });
  outParts.push(...ends);
  for (const m of moves) if (labelled.has(m) && !carried.has(m)) outParts.push(label(m.to, nameOf(m), m.rot));

  const outNotes = [...notes];
  for (const m of moves) {
    const touching = parts.filter(
      (part) => part !== m.part && !isFlag(part) && pinPositions(part).some((q) => samePoint(q, m.from)),
    );
    if (!touching.length) continue;
    outNotes.push({
      id: fresh("n"),
      kind: "text",
      at: addPoints(m.from, [GRID / 2, GRID / 2]),
      text: `${m.part.id} pin ${m.name} moved to its datasheet place: check ${touching.map((part) => part.id).join(", ")} here`,
      size: 12,
      color: "red",
    });
  }
  const wired = new Set(pieces.flatMap((wire) => [pointKey(wire.a), pointKey(wire.b)]));
  for (const r of removed) {
    const touching = parts.filter(
      (part) => part !== r.part && pinPositions(part).some((q) => samePoint(q, r.at)),
    );
    if (!touching.length && !wired.has(pointKey(r.at))) continue;
    const what = touching.length ? touching.map((part) => part.id).join(", ") : "the wire";
    outNotes.push({
      id: fresh("n"),
      kind: "text",
      at: addPoints(r.at, [GRID / 2, GRID / 2]),
      text: `${r.part.id} pin ${r.name} no longer exists: check ${what} here`,
      size: 12,
      color: "red",
    });
  }
  for (const a of added) {
    const touching = parts.filter(
      (part) => part !== a.part && pinPositions(part).some((q) => samePoint(q, a.at)),
    );
    const wired = kept.some(
      (wire) => samePoint(wire.a, a.at) || samePoint(wire.b, a.at) || onSegmentInterior(a.at, wire.a, wire.b),
    );
    if (!touching.length && !wired) continue;
    outNotes.push({
      id: fresh("n"),
      kind: "text",
      at: addPoints(a.at, [GRID / 2, GRID / 2]),
      text: `${a.part.id} pin ${a.name} is new here: check ${touching.length ? touching.map((part) => part.id).join(", ") : "the wire"}`,
      size: 12,
      color: "red",
    });
  }
  return { parts: outParts, wires: kept, notes: outNotes };
}
